use crate::{
    database::{self, fingerprint},
    error::AppError,
    model::*,
    storage::Storage,
    task::{timestamp, validate_id, validate_title},
};

pub(crate) fn mutate<T: serde::Serialize>(
    store: &mut Storage,
    kind: &str,
    epoch: &str,
    id: &str,
    request: &T,
    operation: impl FnOnce(&mut Dataset, i64, i64) -> Result<Effect, AppError>,
) -> Result<MutationAck, AppError> {
    validate_id(epoch)?;
    validate_id(id)?;
    let hash = fingerprint(kind, request)?;
    let frozen = store.unresolved_intent.is_some();
    if !frozen {
        store.unresolved_intent = Some((epoch.into(), id.into()));
    }
    let result: Result<_, AppError> = (|| {
        let cached = store.cache.as_ref().map(|c| {
            (
                c.epoch.clone(),
                c.generation,
                c.data_version,
                c.data.clone(),
            )
        });
        let conn = store.ensure_open()?;
        let (ack, data) = database::transaction(conn, || {
            if let Some((saved, mut ack)) = database::receipt(conn, epoch, id)? {
                if hash != saved {
                    return Err(AppError::new("OPERATION_ID_CONFLICT"));
                }
                ack.replayed = true;
                return Ok((ack, None));
            }
            if frozen {
                return Err(AppError::new("CHANGE_UNCONFIRMED"));
            }
            let (current, generation) = database::meta(conn)?;
            if current != epoch {
                return Err(AppError::new("STALE_DATASET"));
            }
            // The write lock is held, so an unchanged epoch/generation/data_version proves the cached graph is current.
            let version = database::data_version(conn)?;
            let before = match cached {
                Some((e, g, v, data)) if e == current && g == generation && v == version => data,
                _ => std::sync::Arc::new(database::read_dataset(conn)?),
            };
            let mut after = (*before).clone();
            let effect = operation(&mut after, generation, database::capture_high_water(conn)?)?;
            after
                .validate_against(&before)
                .map_err(|_| AppError::new("REFERENCE_MISSING"))?;
            let changed = *before != after;
            let generation = if changed {
                checked_next(generation, "GENERATION_EXHAUSTED")?
            } else {
                generation
            };
            if changed {
                database::write_diff(conn, &before, &after)?;
                conn.execute(
                    "UPDATE dataset_meta SET generation=?1 WHERE singleton=1",
                    [generation],
                )
                .map_err(AppError::sql)?;
            }
            #[cfg(test)]
            crate::m3_tests::crash_at("after_domain");
            let ack = MutationAck {
                operation_id: id.into(),
                request_epoch: epoch.into(),
                result_epoch: current,
                committed_generation: generation,
                replayed: false,
                effect,
                recovery_copy_id: None,
            };
            database::insert_receipt(conn, kind, epoch, id, &hash, &ack)?;
            #[cfg(test)]
            crate::m3_tests::crash_at("before_receipt_commit");
            Ok((
                ack,
                Some(if changed {
                    std::sync::Arc::new(after)
                } else {
                    before
                }),
            ))
        })?;
        let version = database::data_version(conn).ok();
        Ok((ack, data, version))
    })();
    let result = result.map(|(ack, data, version)| {
        // A replay changes nothing, so the existing cache stays valid.
        if let Some(data) = data {
            store.cache = version.map(|data_version| crate::storage::DatasetCache {
                epoch: ack.result_epoch.clone(),
                generation: ack.committed_generation,
                data_version,
                data,
            });
            #[cfg(test)]
            crate::storage::verify_cache(store);
        }
        ack
    });
    #[cfg(test)]
    if result.is_ok() {
        crate::m3_tests::crash_at("after_mutation_commit");
    }
    if result.is_err() {
        store.invalidate();
    }
    if (!frozen
        && !result
            .as_ref()
            .is_err_and(|e| e.write_outcome == crate::error::WriteOutcome::Unknown))
        || (result.is_ok()
            && store
                .unresolved_intent
                .as_ref()
                .is_some_and(|(e, i)| e == epoch && i == id))
    {
        store.unresolved_intent = None;
    }
    result
}
pub(crate) fn task_mut<'a>(
    data: &'a mut Dataset,
    id: &str,
    revision: i64,
    restore: bool,
) -> Result<&'a mut TaskDetail, AppError> {
    validate_id(id)?;
    let t = data
        .tasks
        .iter_mut()
        .find(|t| t.id == id)
        .ok_or_else(|| AppError::new("TASK_NOT_FOUND"))?;
    if t.revision != revision {
        return Err(AppError::new("REVISION_CONFLICT"));
    }
    if t.trashed_at.is_some() && !restore {
        return Err(AppError::new("TASK_TRASHED"));
    }
    Ok(t)
}
pub(crate) fn finish_task(t: &mut TaskDetail, before: TaskDetail) -> Result<Effect, AppError> {
    if (t.status != before.status
        && (t.status == Status::InProgress
            || t.status == Status::Done
            || before.status == Status::Done))
        || t.subtasks
            .iter()
            .any(|s| s.completed && before.subtasks.iter().any(|b| b.id == s.id && !b.completed))
    {
        t.last_progress_at = timestamp();
    }
    let changed = *t != before;
    if changed {
        t.revision = checked_next(t.revision, "REVISION_EXHAUSTED")?;
        t.updated_at = timestamp();
    }
    Ok(Effect::Task {
        task_id: t.id.clone(),
        revision: t.revision,
        changed,
    })
}
pub(crate) fn completion(
    e: &mut EditableTask,
    old: &TaskDetail,
    complete: bool,
    reopen: bool,
) -> Result<(), AppError> {
    if old.status == Status::Done && e.subtasks.iter().any(|s| !s.completed) && !reopen {
        return Err(AppError::field("INCOMPLETE_SUBTASKS", "subtasks"));
    }
    if e.status == Status::Done && e.subtasks.iter().any(|s| !s.completed) {
        if old.status == Status::Done && reopen {
            e.status = Status::Todo;
        } else if complete && old.status != Status::Done {
            for s in &mut e.subtasks {
                s.completed = true;
            }
        } else {
            return Err(AppError::field("INCOMPLETE_SUBTASKS", "subtasks"));
        }
    }
    Ok(())
}
pub(crate) fn apply_update(data: &mut Dataset, r: &UpdateRequest) -> Result<Effect, AppError> {
    if r.task
        .project_id
        .as_ref()
        .is_some_and(|id| !data.projects.iter().any(|e| &e.id == id))
        || r.task
            .tag_ids
            .iter()
            .any(|id| !data.tags.iter().any(|e| &e.id == id))
    {
        return Err(AppError::new("REFERENCE_MISSING"));
    }
    task_mut(data, &r.id, r.expected_revision, false)?;
    let plans = crate::planning::mode_consequences(
        data,
        &r.id,
        &r.task.work_mode,
        r.confirm_stop_work,
        r.confirm_unplan,
        r.plan_guard.as_ref(),
    )?;
    let t = task_mut(data, &r.id, r.expected_revision, false)?;
    let before = t.clone();
    let mut edit = r.task.clone();
    edit.normalize()?;
    if edit.work_mode == WorkMode::Someday
        && before.work_mode != WorkMode::Someday
        && before.status == Status::InProgress
        && edit.status == Status::InProgress
    {
        edit.status = Status::Todo;
    }
    if edit.work_mode == WorkMode::Someday && edit.status == Status::InProgress {
        return Err(AppError::new("WORK_MODE_CONFIRMATION_REQUIRED"));
    }
    completion(
        &mut edit,
        t,
        r.complete_remaining_subtasks,
        r.reopen_for_checklist,
    )?;
    t.set_editable(edit);
    if t.status != before.status {
        t.completed_at = if t.status == Status::Done {
            Some(timestamp())
        } else {
            None
        };
    }
    let effect = finish_task(t, before)?;
    if plans.is_empty() {
        return Ok(effect);
    }
    Ok(Effect::TaskPlan {
        task_id: t.id.clone(),
        revision: t.revision,
        changed: true,
        plans,
    })
}
impl Storage {
    pub fn catalog(&mut self) -> Result<CatalogResponse, AppError> {
        let (data, epoch, generation) = self.snapshot_shared()?;
        let c = catalog(&data);
        Ok(CatalogResponse {
            epoch,
            generation,
            projects: c.projects,
            tags: c.tags,
        })
    }
    pub fn detail(&mut self, id: String) -> Result<DetailResponse, AppError> {
        validate_id(&id)?;
        let (data, epoch, generation) = self.snapshot_shared()?;
        let task = data
            .tasks
            .iter()
            .find(|t| t.id == id)
            .cloned()
            .ok_or_else(|| AppError::new("TASK_NOT_FOUND"))?;
        Ok(DetailResponse {
            task: TaskView::of(&task, &data),
            epoch,
            generation,
            catalog: catalog(&data),
        })
    }
    pub fn create_v2(&mut self, mut r: CreateRequest) -> Result<MutationAck, AppError> {
        r.title = validate_title(&r.title)?;
        mutate(
            self,
            "create_task",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, _, max| {
                if data.tasks.iter().any(|t| t.id == r.operation_id) {
                    return Err(AppError::new("TASK_ID_EXISTS"));
                }
                let order = if max == 0 {
                    1
                } else {
                    checked_next(max, "ORDER_EXHAUSTED")?
                };
                let t = TaskDetail::capture(r.operation_id.clone(), r.title.clone(), order);
                let effect = Effect::Task {
                    task_id: t.id.clone(),
                    revision: 1,
                    changed: true,
                };
                data.tasks.push(t);
                Ok(effect)
            },
        )
    }
    pub fn update(&mut self, mut r: UpdateRequest) -> Result<MutationAck, AppError> {
        r.task.normalize()?;
        mutate(
            self,
            "update_task",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                if generation != r.expected_catalog_generation {
                    return Err(AppError::new("CATALOG_CHANGED"));
                }
                apply_update(data, &r)
            },
        )
    }
    pub fn set_status(&mut self, r: StatusRequest) -> Result<MutationAck, AppError> {
        mutate(
            self,
            "set_task_status",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, _, _| {
                let t = task_mut(data, &r.id, r.expected_revision, false)?;
                let before = t.clone();
                if t.work_mode == WorkMode::Someday && r.status == Status::InProgress {
                    return Err(AppError::new("WORK_MODE_CONFIRMATION_REQUIRED"));
                }
                let mut edit = t.editable();
                edit.status = r.status.clone();
                completion(&mut edit, t, r.complete_remaining_subtasks, false)?;
                t.set_editable(edit);
                if t.status != before.status {
                    t.completed_at = if t.status == Status::Done {
                        Some(timestamp())
                    } else {
                        None
                    };
                }

                finish_task(t, before)
            },
        )
    }
    pub fn lifecycle(&mut self, r: LifecycleRequest) -> Result<MutationAck, AppError> {
        mutate(
            self,
            "set_task_lifecycle",
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, _, _| {
                let t = task_mut(
                    data,
                    &r.id,
                    r.expected_revision,
                    matches!(r.action, Lifecycle::Restore),
                )?;
                let before = t.clone();
                match r.action {
                    Lifecycle::Archive => {
                        if t.archived_at.is_none() {
                            t.archived_at = Some(timestamp());
                        }
                    }
                    Lifecycle::Unarchive => t.archived_at = None,
                    Lifecycle::Trash => {
                        if t.trashed_at.is_none() {
                            t.trashed_at = Some(timestamp());
                        }
                    }
                    Lifecycle::Restore => t.trashed_at = None,
                }
                finish_task(t, before)
            },
        )
    }
    pub fn save_entity(
        &mut self,
        mut r: SaveEntityRequest,
        tag: bool,
    ) -> Result<MutationAck, AppError> {
        validate_id(&r.id)?;
        r.name = entity_name(&r.name, tag)?;
        let kind = if tag { "save_tag" } else { "save_project" };
        mutate(
            self,
            kind,
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, _, _| {
                let entities = if tag {
                    &mut data.tags
                } else {
                    &mut data.projects
                };
                if entities
                    .iter()
                    .any(|e| e.id != r.id && name_key(&e.name) == name_key(&r.name))
                {
                    return Err(AppError::field("NAME_CONFLICT", "name"));
                }
                match entities.iter_mut().find(|e| e.id == r.id) {
                    Some(e) => {
                        if r.expected_revision != Some(e.revision) {
                            return Err(AppError::new("REVISION_CONFLICT"));
                        }
                        if e.name != r.name {
                            e.name = r.name.clone();
                            e.revision = checked_next(e.revision, "REVISION_EXHAUSTED")?;
                            e.updated_at = timestamp();
                        }
                    }
                    None => {
                        if r.expected_revision.is_some() {
                            return Err(AppError::new("ENTITY_NOT_FOUND"));
                        }
                        let now = timestamp();
                        entities.push(Entity {
                            id: r.id.clone(),
                            name: r.name.clone(),
                            created_at: now.clone(),
                            updated_at: now,
                            revision: 1,
                        });
                    }
                }
                let count = data
                    .tasks
                    .iter()
                    .filter(|t| {
                        if tag {
                            t.tag_ids.contains(&r.id)
                        } else {
                            t.project_id.as_ref() == Some(&r.id)
                        }
                    })
                    .count();
                Ok(if tag {
                    Effect::Tag {
                        id: r.id.clone(),
                        affected_tasks: count,
                    }
                } else {
                    Effect::Project {
                        id: r.id.clone(),
                        affected_tasks: count,
                    }
                })
            },
        )
    }
    pub fn remove_entity(
        &mut self,
        r: RemoveEntityRequest,
        tag: bool,
    ) -> Result<MutationAck, AppError> {
        validate_id(&r.id)?;
        mutate(
            self,
            if tag { "remove_tag" } else { "remove_project" },
            &r.request_epoch,
            &r.operation_id,
            &r,
            |data, generation, _| {
                if generation != r.expected_generation {
                    return Err(AppError::new("CATALOG_CHANGED"));
                }
                let entities = if tag {
                    &mut data.tags
                } else {
                    &mut data.projects
                };
                let e = entities
                    .iter()
                    .find(|e| e.id == r.id)
                    .ok_or_else(|| AppError::new("ENTITY_NOT_FOUND"))?;
                if e.revision != r.expected_revision {
                    return Err(AppError::new("REVISION_CONFLICT"));
                }
                entities.retain(|e| e.id != r.id);
                let mut count = 0;
                for t in &mut data.tasks {
                    if if tag {
                        t.tag_ids.contains(&r.id)
                    } else {
                        t.project_id.as_ref() == Some(&r.id)
                    } {
                        if tag {
                            t.tag_ids.retain(|id| id != &r.id);
                        } else {
                            t.project_id = None;
                        }
                        t.revision = checked_next(t.revision, "REVISION_EXHAUSTED")?;
                        t.updated_at = timestamp();
                        count += 1;
                    }
                }
                Ok(if tag {
                    Effect::Tag {
                        id: r.id.clone(),
                        affected_tasks: count,
                    }
                } else {
                    Effect::Project {
                        id: r.id.clone(),
                        affected_tasks: count,
                    }
                })
            },
        )
    }
    pub fn operation_status(&mut self, r: OperationRequest) -> Result<OperationStatus, AppError> {
        validate_id(&r.request_epoch)?;
        validate_id(&r.operation_id)?;
        let conn = self.ensure_open()?;
        let (current_epoch, _) = database::meta(conn)?;
        let result = match database::receipt(conn, &r.request_epoch, &r.operation_id)? {
            Some((_, ack)) => OperationStatus::Committed {
                current_epoch,
                ack: Box::new(ack),
            },
            None => OperationStatus::NotFound { current_epoch },
        };
        if self
            .unresolved_intent
            .as_ref()
            .is_some_and(|(e, i)| e == &r.request_epoch && i == &r.operation_id)
        {
            self.unresolved_intent = None;
        }
        Ok(result)
    }
    pub(crate) fn snapshot(&mut self) -> Result<(Dataset, String, i64), AppError> {
        let (data, epoch, generation) = self.snapshot_shared()?;
        Ok(((*data).clone(), epoch, generation))
    }
    /// A complete, validated, canonical dataset at one epoch/generation. The decoded dataset is reused while the
    /// epoch, generation and SQLite `data_version` are unchanged; any difference (including an external commit)
    /// or any earlier failure re-reads and re-validates the whole graph inside a read transaction.
    pub(crate) fn snapshot_shared(
        &mut self,
    ) -> Result<(std::sync::Arc<Dataset>, String, i64), AppError> {
        #[cfg(test)]
        {
            self.snapshot_reads += 1;
        }
        let (epoch, generation, version) = {
            let conn = self.ensure_open()?;
            let (epoch, generation) = database::meta(conn)?;
            (epoch, generation, database::data_version(conn)?)
        };
        if let Some(cache) = &self.cache
            && cache.epoch == epoch
            && cache.generation == generation
            && cache.data_version == version
        {
            return Ok((cache.data.clone(), epoch, generation));
        }
        self.cache = None;
        #[cfg(test)]
        {
            self.dataset_reads += 1;
        }
        let conn = self.ensure_open()?;
        conn.execute_batch("BEGIN").map_err(AppError::sql)?;
        let result = (|| {
            let (epoch, generation) = database::meta(conn)?;
            let version = database::data_version(conn)?;
            Ok((database::read_dataset(conn)?, epoch, generation, version))
        })();
        match result {
            Ok((data, epoch, generation, version)) => {
                conn.execute_batch("COMMIT").map_err(AppError::sql)?;
                let data = std::sync::Arc::new(data);
                self.cache = Some(crate::storage::DatasetCache {
                    epoch: epoch.clone(),
                    generation,
                    data_version: version,
                    data: data.clone(),
                });
                Ok((data, epoch, generation))
            }
            Err(e) => Err(database::rollback(conn, e, false)),
        }
    }
}
