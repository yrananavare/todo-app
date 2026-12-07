use crate::{
    database,
    error::AppError,
    model::*,
    storage::Storage,
    task::{timestamp, validate_id},
};
use serde::{
    Deserialize, Serialize,
    de::{DeserializeSeed, MapAccess, SeqAccess, Visitor},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fmt,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub const MAX_BYTES: usize = 26_214_400;
fn portable_equal(a: &Dataset, b: &Dataset) -> bool {
    let mut a = a.clone();
    let mut b = b.clone();
    a.canonicalize();
    b.canonicalize();
    a.reviews = Default::default();
    b.reviews = Default::default();
    a == b
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub app_version: String,
    pub schema_version: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Backup {
    pub format: String,
    pub format_version: i64,
    pub exported_at: String,
    pub source: Source,
    pub data: Dataset,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Counts {
    pub projects: usize,
    pub tags: usize,
    pub tasks: usize,
    pub archived: usize,
    pub trashed: usize,
    #[serde(default)]
    pub plans: usize,
    #[serde(default)]
    pub reservations: usize,
    #[serde(default)]
    pub unknown_estimates: usize,
}
impl Counts {
    pub fn of(d: &Dataset) -> Self {
        let unknown: HashSet<_> = d
            .tasks
            .iter()
            .filter(|t| t.estimate_minutes.is_none())
            .map(|t| t.id.as_str())
            .collect();
        Self {
            projects: d.projects.len(),
            tags: d.tags.len(),
            tasks: d.tasks.len(),
            archived: d.tasks.iter().filter(|t| t.archived_at.is_some()).count(),
            trashed: d.tasks.iter().filter(|t| t.trashed_at.is_some()).count(),
            plans: d.day_plans.len(),
            reservations: d.day_plans.iter().map(|p| p.entries.len()).sum(),
            unknown_estimates: d
                .day_plans
                .iter()
                .flat_map(|p| &p.entries)
                .filter(|e| unknown.contains(e.task_id.as_str()))
                .count(),
        }
    }
}
pub fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

struct StrictSeed {
    depth: usize,
}
impl<'de> DeserializeSeed<'de> for StrictSeed {
    type Value = Value;
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        if self.depth > 32 {
            return Err(serde::de::Error::custom("CUE_DEPTH"));
        }
        d.deserialize_any(StrictVisitor { depth: self.depth })
    }
}
struct StrictVisitor {
    depth: usize,
}
impl<'de> Visitor<'de> for StrictVisitor {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "strict JSON")
    }
    fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<Value, E> {
        Ok(Value::Bool(v))
    }
    fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_f64<E: serde::de::Error>(self, _v: f64) -> Result<Value, E> {
        Err(E::custom("CUE_NUMBER"))
    }
    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Value, E> {
        Ok(Value::String(v.into()))
    }
    fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Value, E> {
        Ok(Value::String(v))
    }
    fn visit_none<E: serde::de::Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_unit<E: serde::de::Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Value, A::Error> {
        let mut out = Vec::new();
        while let Some(v) = a.next_element_seed(StrictSeed {
            depth: self.depth + 1,
        })? {
            out.push(v);
        }
        Ok(Value::Array(out))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Value, A::Error> {
        let mut out = serde_json::Map::new();
        while let Some(key) = a.next_key::<String>()? {
            if out.contains_key(&key) {
                return Err(serde::de::Error::custom("CUE_DUPLICATE"));
            }
            out.insert(
                key,
                a.next_value_seed(StrictSeed {
                    depth: self.depth + 1,
                })?,
            );
        }
        Ok(Value::Object(out))
    }
}
fn shape(v: &Value, keys: &[&str]) -> Result<(), AppError> {
    let obj = v
        .as_object()
        .ok_or_else(|| AppError::new("BACKUP_INVALID"))?;
    if obj.len() != keys.len() || keys.iter().any(|k| !obj.contains_key(*k)) {
        return Err(AppError::new("BACKUP_INVALID"));
    }
    Ok(())
}
fn exact_integer(token: &[u8]) -> Option<i64> {
    let mut pos = usize::from(token.first() == Some(&b'-'));
    let negative = pos == 1;
    let integer_start = pos;
    match token.get(pos)? {
        b'0' => pos += 1,
        b'1'..=b'9' => {
            while token.get(pos).is_some_and(u8::is_ascii_digit) {
                pos += 1;
            }
        }
        _ => return None,
    }
    let integer_end = pos;
    let mut fraction_start = pos;
    let mut fraction_end = pos;
    if token.get(pos) == Some(&b'.') {
        pos += 1;
        fraction_start = pos;
        while token.get(pos).is_some_and(u8::is_ascii_digit) {
            pos += 1;
        }
        fraction_end = pos;
        if fraction_start == fraction_end {
            return None;
        }
    }
    let mut exponent = 0i64;
    if matches!(token.get(pos), Some(b'e' | b'E')) {
        pos += 1;
        let exponent_negative = token.get(pos) == Some(&b'-');
        if matches!(token.get(pos), Some(b'+' | b'-')) {
            pos += 1;
        }
        let start = pos;
        while let Some(digit) = token.get(pos).filter(|d| d.is_ascii_digit()) {
            // Larger exponents cannot cancel a mantissa bounded by the input limit.
            exponent = (exponent * 10 + i64::from(*digit - b'0')).min(MAX_BYTES as i64 + 32);
            pos += 1;
        }
        if start == pos {
            return None;
        }
        if exponent_negative {
            exponent = -exponent;
        }
    }
    if pos != token.len() {
        return None;
    }
    let digits = || {
        token[integer_start..integer_end]
            .iter()
            .chain(token[fraction_start..fraction_end].iter())
    };
    let mut first = None;
    let mut last = 0;
    for (i, digit) in digits().enumerate() {
        if *digit != b'0' {
            first.get_or_insert(i);
            last = i;
        }
    }
    let Some(first) = first else {
        return Some(0);
    };
    let digit_count = integer_end - integer_start + fraction_end - fraction_start;
    let trailing = digit_count - last - 1;
    let shift = exponent - (fraction_end - fraction_start) as i64 + trailing as i64;
    let significant = last - first + 1;
    if !(0..=16).contains(&shift) || significant > 16 || significant as i64 + shift > 16 {
        return None;
    }
    let mut value = 0i64;
    for digit in digits().skip(first).take(significant) {
        value = value * 10 + i64::from(*digit - b'0');
    }
    for _ in 0..shift {
        value *= 10;
    }
    if value > MAX_SAFE {
        return None;
    }
    Some(if negative { -value } else { value })
}
fn canonical_numbers(text: &str) -> Result<Vec<u8>, AppError> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut pos = 0;
    let mut copied = 0;
    while pos < bytes.len() {
        if bytes[pos] == b'"' {
            pos += 1;
            while pos < bytes.len() {
                match bytes[pos] {
                    b'\\' => pos = pos.saturating_add(2),
                    b'"' => {
                        pos += 1;
                        break;
                    }
                    _ => pos += 1,
                }
            }
        } else if bytes[pos] == b'-' || bytes[pos].is_ascii_digit() {
            let start = pos;
            while bytes.get(pos).is_some_and(|b| {
                b.is_ascii_digit() || matches!(b, b'-' | b'+' | b'.' | b'e' | b'E')
            }) {
                pos += 1;
            }
            let value =
                exact_integer(&bytes[start..pos]).ok_or_else(|| AppError::new("BACKUP_INVALID"))?;
            out.extend_from_slice(&bytes[copied..start]);
            out.extend_from_slice(value.to_string().as_bytes());
            copied = pos;
        } else {
            pos += 1;
        }
    }
    out.extend_from_slice(&bytes[copied..]);
    Ok(out)
}
pub fn parse(bytes: &[u8]) -> Result<Backup, AppError> {
    if bytes.len() > MAX_BYTES {
        return Err(AppError::new("BACKUP_TOO_LARGE"));
    }
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| AppError::new("BACKUP_INVALID"))?;
    let normalized = canonical_numbers(text)?;
    let mut d = serde_json::Deserializer::from_slice(&normalized);
    let mut v = StrictSeed { depth: 1 }.deserialize(&mut d).map_err(|e| {
        AppError::new(if e.to_string().contains("CUE_DUPLICATE") {
            "BACKUP_DUPLICATE_KEY"
        } else {
            "BACKUP_INVALID"
        })
    })?;
    d.end().map_err(|_| AppError::new("BACKUP_INVALID"))?;
    if v.get("formatVersion")
        .and_then(Value::as_i64)
        .is_some_and(|n| n > 2)
    {
        return Err(AppError::new("BACKUP_TOO_NEW"));
    }
    shape(
        &v,
        &["format", "formatVersion", "exportedAt", "source", "data"],
    )?;
    shape(&v["source"], &["appVersion", "schemaVersion"])?;
    let version = v["formatVersion"]
        .as_i64()
        .ok_or_else(|| AppError::new("BACKUP_INVALID"))?;
    if ![1, 2].contains(&version) {
        return Err(AppError::new("BACKUP_INVALID"));
    }
    shape(
        &v["data"],
        if version == 1 {
            &["projects", "tags", "tasks"]
        } else {
            &["projects", "tags", "tasks", "dayPlans", "planningSettings"]
        },
    )?;
    for kind in ["projects", "tags"] {
        for e in v["data"][kind]
            .as_array()
            .ok_or_else(|| AppError::new("BACKUP_INVALID"))?
        {
            shape(e, &["id", "name", "createdAt", "updatedAt", "revision"])?;
        }
    }
    for t in v["data"]["tasks"]
        .as_array()
        .ok_or_else(|| AppError::new("BACKUP_INVALID"))?
    {
        let mut keys = vec![
            "id",
            "captureOrder",
            "title",
            "notes",
            "status",
            "importance",
            "dueOn",
            "projectId",
            "tagIds",
            "subtasks",
            "createdAt",
            "updatedAt",
            "completedAt",
            "archivedAt",
            "trashedAt",
            "revision",
        ];
        if version == 2 {
            keys.extend([
                "workMode",
                "waitingReason",
                "followUpOn",
                "estimateMinutes",
                "lastProgressAt",
                "lastReviewedAt",
            ]);
        }
        shape(t, &keys)?;
        for s in t["subtasks"]
            .as_array()
            .ok_or_else(|| AppError::new("BACKUP_INVALID"))?
        {
            shape(s, &["id", "title", "completed"])?;
        }
    }
    if version == 1 {
        let time = v["exportedAt"].clone();
        for t in v["data"]["tasks"].as_array_mut().unwrap() {
            let progress = if t["completedAt"].is_null() {
                t["createdAt"].clone()
            } else {
                t["completedAt"].clone()
            };
            let t = t.as_object_mut().unwrap();
            t.insert("workMode".into(), "active".into());
            for key in [
                "waitingReason",
                "followUpOn",
                "estimateMinutes",
                "lastReviewedAt",
            ] {
                t.insert(key.into(), Value::Null);
            }
            t.insert("lastProgressAt".into(), progress);
        }
        v["data"]["dayPlans"] = serde_json::json!([]);
        v["data"]["planningSettings"] = serde_json::json!({"focusTarget":3,"wipLimit":3,"staleAfterDays":7,"revision":1,"updatedAt":time});
    }
    let mut b: Backup = serde_json::from_value(v).map_err(|_| AppError::new("BACKUP_INVALID"))?;
    if b.format != "cue.backup"
        || ![1, 2].contains(&b.format_version)
        || !valid_time(&b.exported_at)
        || !(1..=MAX_SAFE).contains(&b.source.schema_version)
        || b.source.app_version.is_empty()
        || b.source.app_version.chars().count() > 120
        || b.source
            .app_version
            .chars()
            .any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}')
    {
        return Err(AppError::new("BACKUP_INVALID"));
    }
    let mut first_issue = None;
    let mut issue_count = 0usize;
    let mut issue = |pointer: String| {
        if first_issue.is_none() {
            first_issue = Some(pointer);
        }
        issue_count += 1;
    };
    for (kind, entities, tag) in [
        ("projects", &b.data.projects, false),
        ("tags", &b.data.tags, true),
    ] {
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        for (i, e) in entities.iter().enumerate() {
            if e.validate(tag).is_err() {
                issue(format!("/data/{kind}/{i}"));
            }
            if !ids.insert(&e.id) || !keys.insert(name_key(&e.name)) {
                issue(format!("/data/{kind}/{i}"));
            }
        }
    }
    let mut ids = HashSet::new();
    let mut orders = HashSet::new();
    let projects: HashSet<_> = b.data.projects.iter().map(|e| &e.id).collect();
    let tags: HashSet<_> = b.data.tags.iter().map(|e| &e.id).collect();
    for (i, t) in b.data.tasks.iter().enumerate() {
        let prefix = format!("/data/tasks/{i}");
        if t.due_on.as_ref().is_some_and(|d| !valid_date(d)) {
            issue(format!("{prefix}/dueOn"));
        } else if t.validate().is_err() {
            issue(prefix.clone());
        }
        if !ids.insert(&t.id) {
            issue(format!("{prefix}/id"));
        }
        if !orders.insert(t.capture_order) {
            issue(format!("{prefix}/captureOrder"));
        }
        if t.project_id
            .as_ref()
            .is_some_and(|id| !projects.contains(id))
        {
            issue(format!("{prefix}/projectId"));
        }
        if t.tag_ids.iter().any(|id| !tags.contains(id)) {
            issue(format!("{prefix}/tagIds"));
        }
    }
    if b.data.planning_settings.validate().is_err() {
        issue("/data/planningSettings".into());
    }
    let task_map: HashMap<_, _> = b.data.tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let mut plan_dates = HashSet::new();
    let mut assigned = HashSet::new();
    for (i, p) in b.data.day_plans.iter().enumerate() {
        let prefix = format!("/data/dayPlans/{i}");
        if !valid_date(&p.date) || !plan_dates.insert(&p.date) {
            issue(format!("{prefix}/date"));
        }
        if !(1..=MAX_SAFE).contains(&p.revision)
            || !valid_time(&p.created_at)
            || !valid_time(&p.updated_at)
            || p.budget_minutes.is_some_and(|n| !(0..=1440).contains(&n))
        {
            issue(prefix.clone());
        }
        for (j, e) in p.entries.iter().enumerate() {
            if validate_id(&e.task_id).is_err()
                || !assigned.insert(e.task_id.as_str())
                || task_map
                    .get(e.task_id.as_str())
                    .is_none_or(|t| t.work_mode == WorkMode::Someday)
            {
                issue(format!("{prefix}/entries/{j}"));
            }
        }
    }
    if let Some(pointer) = first_issue {
        let mut error = AppError::pointer("BACKUP_GRAPH_INVALID", pointer);
        error.additional_issues = Some(issue_count - 1);
        return Err(error);
    }
    b.data
        .validate()
        .map_err(|_| AppError::pointer("BACKUP_GRAPH_INVALID", "/data".into()))?;
    b.data.canonicalize();
    Ok(b)
}
pub fn serialize(data: Dataset) -> Result<(Backup, Vec<u8>), AppError> {
    data.validate()?;
    let mut b = Backup {
        format: "cue.backup".into(),
        format_version: 2,
        exported_at: timestamp(),
        source: Source {
            app_version: env!("CARGO_PKG_VERSION").into(),
            schema_version: 3,
        },
        data,
    };
    b.data.canonicalize();
    b.data.reviews = Default::default();
    let mut output = BoundedOutput {
        bytes: Vec::new(),
        exceeded: false,
    };
    serde_json::to_writer_pretty(&mut output, &b).map_err(|_| {
        AppError::new(if output.exceeded {
            "BACKUP_TOO_LARGE"
        } else {
            "EXPORT_FAILED"
        })
    })?;
    let bytes = output.bytes;
    parse(&bytes)?;
    Ok((b, bytes))
}
struct BoundedOutput {
    bytes: Vec<u8>,
    exceeded: bool,
}
impl Write for BoundedOutput {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.bytes.len().saturating_add(bytes.len()) > MAX_BYTES {
            self.exceeded = true;
            return Err(std::io::Error::other("backup size boundary"));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
pub fn read_bounded(path: &Path) -> Result<Vec<u8>, AppError> {
    let file = File::open(path).map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?;
    let mut bytes = Vec::new();
    file.take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?;
    if bytes.len() > MAX_BYTES {
        return Err(AppError::new("BACKUP_TOO_LARGE"));
    }
    Ok(bytes)
}
#[cfg(windows)]
pub(crate) fn atomic_replace(temp: &Path, dest: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_WRITE_THROUGH, MoveFileExW, ReplaceFileW,
    };
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<u16>>()
    };
    let src = wide(temp);
    let dst = wide(dest);
    let exists = dest.try_exists()?;
    // ReplaceFileW preserves the existing destination until publication succeeds.
    let ok = unsafe {
        if exists {
            ReplaceFileW(
                dst.as_ptr(),
                src.as_ptr(),
                std::ptr::null(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        } else {
            MoveFileExW(src.as_ptr(), dst.as_ptr(), MOVEFILE_WRITE_THROUGH)
        }
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
pub(crate) fn atomic_replace(temp: &Path, dest: &Path) -> std::io::Result<()> {
    fs::rename(temp, dest)?;
    File::open(
        dest.parent()
            .ok_or_else(|| std::io::Error::other("parent"))?,
    )?
    .sync_all()
}
pub(crate) fn classify_io(err: &std::io::Error, fallback: &'static str) -> AppError {
    use std::io::ErrorKind;
    let code = match err.kind() {
        ErrorKind::PermissionDenied => "FILE_ACCESS_DENIED",
        ErrorKind::Unsupported => "FILESYSTEM_UNSUPPORTED",
        ErrorKind::StorageFull => "DISK_FULL",
        _ => match err.raw_os_error() {
            #[cfg(windows)]
            Some(1 | 50 | 120) => "FILESYSTEM_UNSUPPORTED",
            #[cfg(windows)]
            Some(39 | 112) => "DISK_FULL",
            #[cfg(windows)]
            Some(5) => "FILE_ACCESS_DENIED",
            _ => fallback,
        },
    };
    AppError::new(code)
}
fn replace_uncertain(err: &std::io::Error, temp: &Path) -> bool {
    #[cfg(windows)]
    if matches!(err.raw_os_error(), Some(1176 | 1177)) {
        return true;
    }
    !temp.exists()
}
pub(crate) fn publish(
    path: &Path,
    bytes: &[u8],
    validate: impl Fn(&[u8]) -> Result<(), AppError>,
) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("EXPORT_FAILED"))?;
    let temp = parent.join(format!(".cue-{}.partial", Uuid::new_v4()));
    let expected = digest(bytes);
    let result = (|| {
        let mut f = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|err| classify_io(&err, "EXPORT_FAILED"))?;
        f.write_all(bytes)
            .and_then(|_| f.sync_all())
            .map_err(|err| classify_io(&err, "EXPORT_FAILED"))?;
        drop(f);
        let saved = read_bounded(&temp)?;
        validate(&saved)?;
        if digest(&saved) != expected {
            return Err(AppError::new("EXPORT_FAILED"));
        }
        if let Err(err) = atomic_replace(&temp, path) {
            if !replace_uncertain(&err, &temp) {
                return Err(classify_io(&err, "EXPORT_FAILED"));
            }
            let final_bytes =
                read_bounded(path).map_err(|_| AppError::new("EXPORT_UNCONFIRMED"))?;
            validate(&final_bytes).map_err(|_| AppError::new("EXPORT_UNCONFIRMED"))?;
            if digest(&final_bytes) != expected {
                return Err(AppError::new("EXPORT_UNCONFIRMED"));
            }
            OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)
                .and_then(|f| f.sync_all())
                .map_err(|_| AppError::new("EXPORT_UNCONFIRMED"))?;
            return Ok(());
        }
        let final_bytes = read_bounded(path).map_err(|_| AppError::new("EXPORT_UNCONFIRMED"))?;
        validate(&final_bytes).map_err(|_| AppError::new("EXPORT_UNCONFIRMED"))?;
        if digest(&final_bytes) != expected {
            return Err(AppError::new("EXPORT_UNCONFIRMED"));
        }
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .and_then(|f| f.sync_all())
            .map_err(|_| AppError::new("EXPORT_UNCONFIRMED"))?;
        Ok(())
    })();
    if temp.exists() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[derive(Clone)]
pub(crate) struct Selection {
    pub backup: Backup,
    pub digest: String,
}
#[derive(Default)]
pub(crate) struct ImportState {
    pub selections: HashMap<String, Selection>,
    pub plans: HashMap<String, Plan>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Merge,
    Replace,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    KeepLocal,
    UseBackup,
    Reuse,
    Rename,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskResolution {
    pub id: String,
    pub choice: Choice,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupResolution {
    pub id: String,
    pub choice: Choice,
    #[serde(deserialize_with = "required_option")]
    pub target_id: Option<String>,
    #[serde(deserialize_with = "required_option")]
    pub name: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Resolutions {
    pub tasks: Vec<TaskResolution>,
    pub projects: Vec<GroupResolution>,
    pub tags: Vec<GroupResolution>,
    #[serde(default)]
    pub plans: Vec<crate::portability::PlanResolution>,
    #[serde(default)]
    pub assignments: Vec<crate::portability::AssignmentResolution>,
    #[serde(default)]
    pub settings: Option<Choice>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    pub token: String,
    pub mode: Mode,
    pub resolutions: Resolutions,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApplyRequest {
    pub operation_id: String,
    pub request_epoch: String,
    pub plan_id: String,
    #[serde(deserialize_with = "safe_counter")]
    pub expected_generation: i64,
    #[serde(deserialize_with = "required_option")]
    pub replace_confirmation: Option<String>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TokenRequest {
    pub token: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SelectionResult {
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Selected {
        token: String,
        digest: String,
        file_name: String,
        exported_at: String,
        format_version: i64,
        counts: Counts,
    },
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ExportResult {
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Saved {
        path: String,
        digest: String,
        exported_at: String,
        counts: Counts,
    },
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub kind: String,
    pub id: String,
    pub local_id: Option<String>,
    pub local_name: Option<String>,
    pub incoming_name: String,
    pub title: Option<String>,
    pub reason: String,
    pub restores_trashed: bool,
    pub local_task: Option<TaskDetail>,
    pub incoming_task: Option<TaskDetail>,
    pub local_group: Option<NamedEntity>,
    pub incoming_group: Option<NamedEntity>,
    pub planning: Option<crate::portability::PlanningConflict>,
}
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleEffects {
    pub archived: usize,
    pub trashed: usize,
    pub restored: usize,
    pub completed: usize,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub plan_id: String,
    pub token: String,
    pub mode: Mode,
    pub epoch: String,
    pub generation: i64,
    pub can_apply: bool,
    pub counts: Effect,
    pub conflicts: Vec<Conflict>,
    pub before: Counts,
    pub after: Counts,
    pub lifecycle: LifecycleEffects,
    pub format_version: i64,
    pub compatibility: Option<String>,
    pub planning: crate::portability::PlanningChanges,
}
#[derive(Clone)]
pub(crate) struct Plan {
    pub preview: ImportPreview,
    pub after: Dataset,
    pub digest: String,
}
fn semantic(a: &TaskDetail, b: &TaskDetail) -> bool {
    a.editable() == b.editable()
        && a.created_at == b.created_at
        && a.completed_at == b.completed_at
        && a.archived_at == b.archived_at
        && a.trashed_at == b.trashed_at
        && a.last_progress_at == b.last_progress_at
        && a.last_reviewed_at == b.last_reviewed_at
}
fn group_merge(
    local: &mut Vec<Entity>,
    incoming: &[Entity],
    resolutions: &[GroupResolution],
    tag: bool,
    conflicts: &mut Vec<Conflict>,
) -> Result<(HashMap<String, String>, GroupChanges), AppError> {
    let kind = if tag { "tag" } else { "project" };
    let original = local.clone();
    let mut used = HashSet::new();
    let mut by_id = HashMap::new();
    for r in resolutions {
        validate_id(&r.id)?;
        if let Some(id) = &r.target_id {
            validate_id(id)?;
        }
        if by_id.insert(r.id.clone(), r).is_some() || !incoming.iter().any(|e| e.id == r.id) {
            return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
        }
    }
    let mut map = HashMap::new();
    let mut effects = GroupChanges::default();
    for e in incoming {
        let existing = original.iter().find(|x| x.id == e.id).cloned();
        let collision = original
            .iter()
            .find(|x| x.id != e.id && name_key(&x.name) == name_key(&e.name))
            .cloned();
        let conflict = existing.as_ref().is_some_and(|x| x.name != e.name)
            || (existing.is_none() && collision.is_some());
        let r = by_id.get(&e.id).copied();
        if !conflict && r.is_some() {
            return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
        }
        if conflict && r.is_none() {
            let other = existing.as_ref().or(collision.as_ref());
            conflicts.push(Conflict {
                kind: kind.into(),
                id: e.id.clone(),
                local_id: other.map(|x| x.id.clone()),
                local_name: other.map(|x| x.name.clone()),
                incoming_name: e.name.clone(),
                title: None,
                reason: if existing.is_some() {
                    "identity_name"
                } else {
                    "name_collision"
                }
                .into(),
                restores_trashed: false,
                local_task: None,
                incoming_task: None,
                local_group: None,
                incoming_group: None,
                planning: None,
            });
            map.insert(
                e.id.clone(),
                existing
                    .as_ref()
                    .map(|x| x.id.clone())
                    .unwrap_or_else(|| e.id.clone()),
            );
            continue;
        }
        let mut chosen = e.clone();
        if let Some(r) = r {
            used.insert(e.id.clone());
            match r.choice {
                Choice::KeepLocal => {
                    let old = existing.ok_or_else(|| AppError::new("IMPORT_RESOLUTION_INVALID"))?;
                    if r.target_id.is_some() || r.name.is_some() {
                        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
                    }
                    map.insert(e.id.clone(), old.id);
                    continue;
                }
                Choice::Reuse => {
                    if r.name.is_some() {
                        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
                    }
                    let id = r
                        .target_id
                        .as_ref()
                        .ok_or_else(|| AppError::new("IMPORT_RESOLUTION_INVALID"))?;
                    if !original.iter().any(|x| &x.id == id) {
                        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
                    }
                    map.insert(e.id.clone(), id.clone());
                    continue;
                }
                Choice::Rename => {
                    if r.target_id.is_some() {
                        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
                    }
                    chosen.name = entity_name(
                        r.name
                            .as_deref()
                            .ok_or_else(|| AppError::new("IMPORT_RESOLUTION_INVALID"))?,
                        tag,
                    )?;
                }
                Choice::UseBackup => {
                    if r.target_id.is_some() || r.name.is_some() || existing.is_none() {
                        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
                    }
                }
            }
        }
        if let Some(old) = local.iter_mut().find(|x| x.id == chosen.id) {
            if old.name != chosen.name {
                old.name = chosen.name;
                old.updated_at = timestamp();
                old.revision = checked_next(old.revision, "REVISION_EXHAUSTED")?;
                effects.updated += 1;
            }
        } else {
            local.push(chosen);
            effects.added += 1;
        }
        map.insert(e.id.clone(), e.id.clone());
    }
    if used.len() != resolutions.len() {
        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
    }
    // Validate final chosen names together, permitting explicitly reviewed identity-name swaps.
    for e in incoming {
        if map.get(&e.id) != Some(&e.id) {
            continue;
        }
        let Some(chosen) = local.iter().find(|x| x.id == e.id) else {
            continue;
        };
        if let Some(other) = local
            .iter()
            .find(|x| x.id != e.id && name_key(&x.name) == name_key(&chosen.name))
        {
            let existing = original.iter().find(|x| x.id == e.id);
            conflicts.push(Conflict {
                kind: kind.into(),
                id: e.id.clone(),
                local_id: Some(
                    existing
                        .map(|x| x.id.clone())
                        .unwrap_or_else(|| other.id.clone()),
                ),
                local_name: Some(
                    existing
                        .map(|x| x.name.clone())
                        .unwrap_or_else(|| other.name.clone()),
                ),
                incoming_name: chosen.name.clone(),
                title: None,
                reason: if existing.is_some() {
                    "identity_name_collision"
                } else {
                    "name_collision"
                }
                .into(),
                restores_trashed: false,
                local_task: None,
                incoming_task: None,
                local_group: None,
                incoming_group: None,
                planning: None,
            });
        }
    }
    Ok((map, effects))
}
fn build_plan(
    before: &Dataset,
    incoming: &Dataset,
    r: &PreviewRequest,
    high_water: i64,
    format_version: i64,
) -> Result<(Dataset, Effect, Vec<Conflict>, LifecycleEffects), AppError> {
    let mut lifecycle = LifecycleEffects::default();
    if r.mode == Mode::Replace {
        if !r.resolutions.tasks.is_empty()
            || !r.resolutions.projects.is_empty()
            || !r.resolutions.tags.is_empty()
            || !r.resolutions.plans.is_empty()
            || !r.resolutions.assignments.is_empty()
            || r.resolutions.settings.is_some()
        {
            return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
        }
        let added = incoming
            .tasks
            .iter()
            .filter(|t| !before.tasks.iter().any(|b| b.id == t.id))
            .count();
        let removed = before
            .tasks
            .iter()
            .filter(|t| !incoming.tasks.iter().any(|b| b.id == t.id))
            .count();
        let unchanged = incoming
            .tasks
            .iter()
            .filter(|t| before.tasks.iter().any(|b| b.id == t.id && semantic(b, t)))
            .count();
        let group = |a: &Vec<Entity>, b: &Vec<Entity>| GroupChanges {
            added: b.iter().filter(|e| !a.iter().any(|x| x.id == e.id)).count(),
            removed: a.iter().filter(|e| !b.iter().any(|x| x.id == e.id)).count(),
            updated: b
                .iter()
                .filter(|e| a.iter().any(|x| x.id == e.id && x != *e))
                .count(),
        };
        let effects = Effect::Import {
            added,
            updated: incoming.tasks.len() - added - unchanged,
            unchanged,
            kept_local: 0,
            removed,
            group_changes: GroupEffects {
                projects: group(&before.projects, &incoming.projects),
                tags: group(&before.tags, &incoming.tags),
            },
        };
        for t in &incoming.tasks {
            let old = before.tasks.iter().find(|x| x.id == t.id);
            lifecycle.archived +=
                usize::from(t.archived_at.is_some() && old.is_none_or(|x| x.archived_at.is_none()));
            lifecycle.trashed +=
                usize::from(t.trashed_at.is_some() && old.is_none_or(|x| x.trashed_at.is_none()));
            lifecycle.restored +=
                usize::from(t.trashed_at.is_none() && old.is_some_and(|x| x.trashed_at.is_some()));
            lifecycle.completed += usize::from(
                t.status == Status::Done && old.is_none_or(|x| x.status != Status::Done),
            );
        }
        let mut after = incoming.clone();
        after.reviews = Default::default();
        return Ok((after, effects, vec![], lifecycle));
    }
    let mut after = before.clone();
    let mut conflicts = Vec::new();
    let (projects, pc) = group_merge(
        &mut after.projects,
        &incoming.projects,
        &r.resolutions.projects,
        false,
        &mut conflicts,
    )?;
    let (tags, tc) = group_merge(
        &mut after.tags,
        &incoming.tags,
        &r.resolutions.tags,
        true,
        &mut conflicts,
    )?;
    let mut choices = HashMap::new();
    for c in &r.resolutions.tasks {
        validate_id(&c.id)?;
        if !matches!(c.choice, Choice::KeepLocal | Choice::UseBackup)
            || choices.insert(&c.id, &c.choice).is_some()
            || !incoming.tasks.iter().any(|t| t.id == c.id)
        {
            return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
        }
    }
    let taxonomy_unresolved = !conflicts.is_empty();
    let mut used = HashSet::new();
    let mut order = high_water;
    let (mut added, mut updated, mut unchanged, mut kept) = (0, 0, 0, 0);
    let mut sorted: Vec<_> = incoming.tasks.iter().collect();
    sorted.sort_by_key(|t| t.capture_order);
    for t in sorted {
        let mut t = t.clone();
        t.project_id = t
            .project_id
            .map(|id| projects.get(&id).cloned().unwrap_or(id));
        t.tag_ids = t
            .tag_ids
            .into_iter()
            .map(|id| tags.get(&id).cloned().unwrap_or(id))
            .collect();
        t.tag_ids.sort();
        t.tag_ids.dedup();
        if let Some(old) = after.tasks.iter_mut().find(|b| b.id == t.id) {
            if format_version == 1 {
                t.work_mode = old.work_mode.clone();
                t.waiting_reason = old.waiting_reason.clone();
                t.follow_up_on = old.follow_up_on.clone();
                t.estimate_minutes = old.estimate_minutes;
                t.last_progress_at = old.last_progress_at.clone();
                t.last_reviewed_at = old.last_reviewed_at.clone();
            }
            let choice = choices.get(&t.id).copied();
            if semantic(old, &t) {
                if choice.is_some() && !taxonomy_unresolved {
                    return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
                }
                if choice.is_some() {
                    used.insert(t.id.clone());
                }
                unchanged += 1;
                continue;
            }
            match choice {
                Some(Choice::KeepLocal) => {
                    used.insert(t.id.clone());
                    kept += 1;
                }
                Some(Choice::UseBackup) => {
                    used.insert(t.id.clone());
                    lifecycle.archived +=
                        usize::from(t.archived_at.is_some() && old.archived_at.is_none());
                    lifecycle.trashed +=
                        usize::from(t.trashed_at.is_some() && old.trashed_at.is_none());
                    lifecycle.restored +=
                        usize::from(t.trashed_at.is_none() && old.trashed_at.is_some());
                    lifecycle.completed +=
                        usize::from(t.status == Status::Done && old.status != Status::Done);
                    t.capture_order = old.capture_order;
                    t.revision = checked_next(old.revision, "REVISION_EXHAUSTED")?;
                    t.updated_at = timestamp();
                    *old = t;
                    updated += 1;
                }
                _ => conflicts.push(Conflict {
                    kind: "task".into(),
                    id: t.id.clone(),
                    local_id: Some(old.id.clone()),
                    local_name: None,
                    incoming_name: t.title.clone(),
                    title: Some(t.title.clone()),
                    reason: "content".into(),
                    restores_trashed: old.trashed_at.is_some() && t.trashed_at.is_none(),
                    local_task: Some(old.clone()),
                    incoming_task: Some(t.clone()),
                    local_group: None,
                    incoming_group: None,
                    planning: None,
                }),
            }
        } else {
            if choices.contains_key(&t.id) {
                return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
            }
            order = if order == 0 {
                1
            } else {
                checked_next(order, "ORDER_EXHAUSTED")?
            };
            t.capture_order = order;
            lifecycle.archived += usize::from(t.archived_at.is_some());
            lifecycle.trashed += usize::from(t.trashed_at.is_some());
            lifecycle.completed += usize::from(t.status == Status::Done);
            after.tasks.push(t);
            added += 1;
        }
    }
    if !taxonomy_unresolved && used.len() != choices.len() {
        return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
    }
    if conflicts.is_empty() {
        crate::portability::merge_planning(
            before,
            incoming,
            &mut after,
            &r.resolutions,
            format_version,
            &mut conflicts,
        )?;
    }
    if conflicts.is_empty() {
        after.validate()?;
        (added, updated, unchanged, kept) = (0, 0, 0, 0);
        for incoming in &incoming.tasks {
            let final_task = after
                .tasks
                .iter()
                .find(|t| t.id == incoming.id)
                .ok_or_else(|| AppError::new("BACKUP_GRAPH_INVALID"))?;
            if let Some(old) = before.tasks.iter().find(|t| t.id == incoming.id) {
                if !semantic(old, final_task) {
                    updated += 1;
                } else if r
                    .resolutions
                    .tasks
                    .iter()
                    .any(|r| r.id == incoming.id && r.choice == Choice::KeepLocal)
                {
                    kept += 1;
                } else {
                    unchanged += 1;
                }
            } else {
                added += 1;
            }
        }
    } else {
        let local = catalog(before);
        let source = catalog(incoming);
        for conflict in &mut conflicts {
            let (locals, sources) = match conflict.kind.as_str() {
                "project" => (&local.projects, &source.projects),
                "tag" => (&local.tags, &source.tags),
                _ => continue,
            };
            conflict.local_group = locals
                .iter()
                .find(|e| Some(&e.id) == conflict.local_id.as_ref())
                .cloned();
            conflict.incoming_group = sources.iter().find(|e| e.id == conflict.id).cloned();
        }
    }
    let effect = Effect::Import {
        added,
        updated,
        unchanged,
        kept_local: kept,
        removed: 0,
        group_changes: GroupEffects {
            projects: pc,
            tags: tc,
        },
    };
    Ok((after, effect, conflicts, lifecycle))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub operation_id: String,
    pub request_epoch: String,
    pub source_generation: i64,
    pub created_at: String,
    pub digest: String,
    pub counts: Counts,
    pub request_hash: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryCopy {
    pub id: String,
    pub reason: String,
    pub operation_id: Option<String>,
    pub request_epoch: Option<String>,
    pub source_generation: Option<i64>,
    pub created_at: String,
    pub digest: String,
    pub counts: Counts,
    pub path: String,
    pub outcome: String,
    pub ack: Option<MutationAck>,
    pub format_version: Option<i64>,
    pub schema_version: i64,
}
#[derive(Debug, Serialize)]
pub struct RecoveryResponse {
    pub copies: Vec<RecoveryCopy>,
}
#[derive(Debug, Serialize)]
pub struct CancelResult {
    pub cancelled: bool,
}
fn manifest_valid(bytes: &[u8]) -> Result<(), AppError> {
    let m: Manifest =
        serde_json::from_slice(bytes).map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
    validate_id(&m.id)?;
    validate_id(&m.operation_id)?;
    validate_id(&m.request_epoch)?;
    if !valid_time(&m.created_at)
        || !(1..=MAX_SAFE).contains(&m.source_generation)
        || m.digest.len() != 64
        || m.request_hash.len() != 64
        || !m
            .digest
            .bytes()
            .chain(m.request_hash.bytes())
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(AppError::new("RECOVERY_COPY_FAILED"));
    }
    Ok(())
}
impl Storage {
    pub fn select_bytes(
        &mut self,
        bytes: Vec<u8>,
        file_name: String,
    ) -> Result<SelectionResult, AppError> {
        let backup = parse(&bytes)?;
        let digest = digest(&bytes);
        let token = Uuid::new_v4().to_string();
        // A new selection revokes all earlier handles and their plans.
        self.imports.selections.clear();
        self.imports.plans.clear();
        let result = SelectionResult::Selected {
            token: token.clone(),
            digest: digest.clone(),
            file_name: file_name.clone(),
            exported_at: backup.exported_at.clone(),
            format_version: backup.format_version,
            counts: Counts::of(&backup.data),
        };
        self.imports
            .selections
            .insert(token, Selection { backup, digest });
        Ok(result)
    }
    pub fn choose_file(&mut self) -> Result<SelectionResult, AppError> {
        let Some(path) = rfd::FileDialog::new()
            .add_filter("Cue backup", &["json"])
            .pick_file()
        else {
            return Ok(SelectionResult::Cancelled);
        };
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Cue backup".into());
        self.select_bytes(read_bounded(&path)?, name)
    }
    pub fn export_file(&mut self) -> Result<ExportResult, AppError> {
        let (data, _, _) = self.snapshot()?;
        let (b, bytes) = serialize(data)?;
        let Some(path) = rfd::FileDialog::new()
            .add_filter("Cue backup", &["json"])
            .set_file_name("Cue.cue.json")
            .save_file()
        else {
            return Ok(ExportResult::Cancelled);
        };
        publish(&path, &bytes, |x| parse(x).map(|_| ()))?;
        Ok(ExportResult::Saved {
            path: path.to_string_lossy().into_owned(),
            digest: digest(&bytes),
            exported_at: b.exported_at,
            counts: Counts::of(&b.data),
        })
    }
    pub fn preview(&mut self, r: PreviewRequest) -> Result<ImportPreview, AppError> {
        let selected = self
            .imports
            .selections
            .get(&r.token)
            .cloned()
            .ok_or_else(|| AppError::new("IMPORT_TOKEN_INVALID"))?;
        // A changed review supersedes prior plans, even if its new choices are invalid.
        self.imports.plans.retain(|_, p| p.preview.token != r.token);
        let (before, epoch, generation) = self.snapshot()?;
        let high_water = database::capture_high_water(self.ensure_open()?)?;
        let (after, counts, conflicts, lifecycle) = build_plan(
            &before,
            &selected.backup.data,
            &r,
            high_water,
            selected.backup.format_version,
        )?;
        let mut planning = crate::portability::changes(&before, &after);
        planning.plans.kept_local = r
            .resolutions
            .plans
            .iter()
            .filter(|p| {
                matches!(p.choice, crate::portability::PlanChoice::KeepLocal)
                    && before
                        .day_plans
                        .iter()
                        .find(|old| old.date == p.date)
                        .zip(after.day_plans.iter().find(|cur| cur.date == p.date))
                        .is_some_and(|(old, cur)| crate::portability::same_plan(old, cur))
            })
            .count();
        planning.plans.unchanged = planning
            .plans
            .unchanged
            .saturating_sub(planning.plans.kept_local);
        let plan_id = Uuid::new_v4().to_string();
        let preview = ImportPreview {
            plan_id: plan_id.clone(),
            token: r.token.clone(),
            mode: r.mode.clone(),
            epoch,
            generation,
            can_apply: conflicts.is_empty(),
            counts,
            conflicts,
            before: Counts::of(&before),
            after: Counts::of(&after),
            lifecycle,
            format_version: selected.backup.format_version,
            compatibility: if selected.backup.format_version == 1 {
                Some(if r.mode==Mode::Replace {
                "This v1 backup has no planning, Waiting or Someday metadata. Replace clears all plans, resets settings to 3/3/7, converts tasks to active and clears local review checkpoints."
            }else{"This v1 backup omits M3 fields. Merge preserves existing work modes, blockers, estimates, progress, plans and settings; new tasks use active defaults."}.into())
            } else {
                None
            },
            planning,
        };
        self.imports.plans.insert(
            plan_id,
            Plan {
                preview: preview.clone(),
                after,
                digest: selected.digest,
            },
        );
        Ok(preview)
    }
    pub fn cancel(&mut self, r: TokenRequest) -> CancelResult {
        let cancelled = self.imports.selections.remove(&r.token).is_some();
        self.imports.plans.retain(|_, p| p.preview.token != r.token);
        CancelResult { cancelled }
    }
    fn recovery_dir(&self) -> Result<PathBuf, AppError> {
        Ok(crate::storage::recovery_root(&self.path)?
            .join("backups")
            .join("pre-import"))
    }
    fn recovery(
        &mut self,
        data: Dataset,
        r: &ApplyRequest,
        hash: &[u8],
        generation: i64,
    ) -> Result<String, AppError> {
        let dir = self.recovery_dir()?;
        fs::create_dir_all(&dir).map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        let path = dir.join(format!("{}.cue.json", r.operation_id));
        let manifest_path = dir.join(format!("{}.manifest.json", r.operation_id));
        let intent_path = dir.join(format!("{}.intent.json", r.operation_id));
        let hash_string = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
        if manifest_path.exists() || intent_path.exists() {
            let saved_manifest = if manifest_path.exists() {
                &manifest_path
            } else {
                &intent_path
            };
            let bytes = read_bounded(saved_manifest)?;
            manifest_valid(&bytes)?;
            let m: Manifest = serde_json::from_slice(&bytes)
                .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            let copy = read_bounded(&path)?;
            let backup = parse(&copy)?;
            if m.operation_id != r.operation_id
                || m.request_epoch != r.request_epoch
                || m.source_generation != generation
                || m.request_hash != hash_string
                || m.digest != digest(&copy)
                || !portable_equal(&backup.data, &data)
                || m.counts != Counts::of(&data)
            {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            if !manifest_path.exists() {
                publish(&manifest_path, &bytes, manifest_valid)
                    .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            }
            return Ok(m.id);
        }
        if path.exists() {
            return Err(AppError::new("RECOVERY_COPY_FAILED"));
        }
        let (b, bytes) = serialize(data)?;
        let m = Manifest {
            id: r.operation_id.clone(),
            operation_id: r.operation_id.clone(),
            request_epoch: r.request_epoch.clone(),
            source_generation: generation,
            created_at: b.exported_at,
            digest: digest(&bytes),
            counts: Counts::of(&b.data),
            request_hash: hash_string,
        };
        let manifest_bytes =
            serde_json::to_vec(&m).map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        // The intent sidecar preserves provenance if the process exits after copy publication.
        publish(&intent_path, &manifest_bytes, manifest_valid)
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        publish(&path, &bytes, |x| parse(x).map(|_| ()))
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        publish(&manifest_path, &manifest_bytes, manifest_valid)
            .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
        Ok(m.id)
    }
    pub fn apply(&mut self, r: ApplyRequest) -> Result<MutationAck, AppError> {
        validate_id(&r.operation_id)?;
        validate_id(&r.request_epoch)?;
        validate_id(&r.plan_id)?;
        // The plan ID is itself an immutable capability; receipt lookup still precedes all freshness checks.
        let hash = database::fingerprint("apply_import", &r)?;
        if let Some((h, mut ack)) =
            database::receipt(self.ensure_open()?, &r.request_epoch, &r.operation_id)?
        {
            if h != hash {
                return Err(AppError::new("OPERATION_ID_CONFLICT"));
            }
            ack.replayed = true;
            if self
                .unresolved_intent
                .as_ref()
                .is_some_and(|(e, i)| e == &r.request_epoch && i == &r.operation_id)
            {
                self.unresolved_intent = None;
            }
            return Ok(ack);
        }
        if self.unresolved_intent.is_some() {
            return Err(AppError::new("CHANGE_UNCONFIRMED"));
        }
        let plan = self
            .imports
            .plans
            .get(&r.plan_id)
            .cloned()
            .ok_or_else(|| AppError::new("IMPORT_PLAN_INVALID"))?;
        let selected = self
            .imports
            .selections
            .get(&plan.preview.token)
            .ok_or_else(|| AppError::new("IMPORT_TOKEN_INVALID"))?;
        if selected.digest != plan.digest {
            return Err(AppError::new("IMPORT_TOKEN_INVALID"));
        }
        let incoming_someday: HashSet<String> = selected
            .backup
            .data
            .tasks
            .iter()
            .filter(|t| t.work_mode == WorkMode::Someday)
            .map(|t| t.id.clone())
            .collect();
        if !plan.preview.can_apply {
            return Err(AppError::new("IMPORT_UNRESOLVED"));
        }
        if plan.preview.mode == Mode::Replace
            && r.replace_confirmation.as_deref() != Some("REPLACE")
        {
            return Err(AppError::new("REPLACE_CONFIRMATION_REQUIRED"));
        }
        if plan.preview.mode == Mode::Merge && r.replace_confirmation.is_some() {
            return Err(AppError::new("IMPORT_RESOLUTION_INVALID"));
        }
        let (before, epoch, generation) = self.snapshot()?;
        if epoch != r.request_epoch || epoch != plan.preview.epoch {
            return Err(AppError::new("STALE_DATASET"));
        }
        if generation != r.expected_generation || generation != plan.preview.generation {
            return Err(AppError::new("STALE_IMPORT"));
        }
        let recovery_id = self.recovery(before.clone(), &r, &hash, generation)?;
        self.unresolved_intent = Some((r.request_epoch.clone(), r.operation_id.clone()));
        #[cfg(test)]
        Self::crash_at("after_recovery");
        let result = (|| {
            let conn = self.ensure_open()?;
            database::transaction(conn, || {
                if let Some((saved, mut ack)) =
                    database::receipt(conn, &r.request_epoch, &r.operation_id)?
                {
                    if saved != hash {
                        return Err(AppError::new("OPERATION_ID_CONFLICT"));
                    }
                    ack.replayed = true;
                    return Ok(ack);
                }
                let (current, current_generation) = database::meta(conn)?;
                if current != epoch {
                    return Err(AppError::new("STALE_DATASET"));
                }
                if current_generation != generation {
                    return Err(AppError::new("STALE_IMPORT"));
                }
                let data = database::read_dataset(conn)?;
                if data != before {
                    return Err(AppError::new("STALE_IMPORT"));
                }
                let mut after = plan.after.clone();
                if plan.preview.mode == Mode::Merge {
                    let commit_time = timestamp();
                    for t in &mut after.tasks {
                        let existing_changed =
                            before.tasks.iter().any(|b| b.id == t.id && !semantic(b, t));
                        let new_activated = !before.tasks.iter().any(|b| b.id == t.id)
                            && t.work_mode != WorkMode::Someday
                            && incoming_someday.contains(&t.id);
                        if existing_changed || new_activated {
                            t.updated_at = commit_time.clone();
                        }
                    }
                    for (local, entities) in [
                        (&before.projects, &mut after.projects),
                        (&before.tags, &mut after.tags),
                    ] {
                        for e in entities {
                            if local.iter().any(|b| b.id == e.id && b.name != e.name) {
                                e.updated_at = commit_time.clone();
                            }
                        }
                    }
                    for p in &mut after.day_plans {
                        if before
                            .day_plans
                            .iter()
                            .any(|b| b.date == p.date && !crate::portability::same_plan(b, p))
                        {
                            p.updated_at = commit_time.clone();
                        }
                    }
                    if before.planning_settings != after.planning_settings {
                        after.planning_settings.updated_at = commit_time.clone();
                    }
                }
                after.validate()?;
                let changed = after != before || plan.preview.mode == Mode::Replace;
                let new_generation = if changed {
                    checked_next(generation, "GENERATION_EXHAUSTED")?
                } else {
                    generation
                };
                let result_epoch = if plan.preview.mode == Mode::Replace {
                    Uuid::new_v4().to_string()
                } else {
                    epoch.clone()
                };
                if plan.preview.mode == Mode::Replace {
                    conn.execute_batch("DELETE FROM review_marks; DELETE FROM review_runs; DELETE FROM plan_entries; DELETE FROM day_plans; DELETE FROM task_tags; DELETE FROM subtasks; DELETE FROM tasks; DELETE FROM projects; DELETE FROM tags; DELETE FROM sqlite_sequence WHERE name='tasks';").map_err(AppError::sql)?;
                    #[cfg(test)]
                    Self::crash_at("during_import");
                    database::write_diff(conn, &Dataset::default(), &after)?;
                } else if changed {
                    database::write_diff(conn, &before, &after)?;
                }
                conn.execute(
                    "UPDATE dataset_meta SET epoch=?1,generation=?2 WHERE singleton=1",
                    rusqlite::params![result_epoch, new_generation],
                )
                .map_err(AppError::sql)?;
                let ack = MutationAck {
                    operation_id: r.operation_id.clone(),
                    request_epoch: r.request_epoch.clone(),
                    result_epoch,
                    committed_generation: new_generation,
                    replayed: false,
                    effect: plan.preview.counts.clone(),
                    recovery_copy_id: Some(recovery_id.clone()),
                };
                database::insert_receipt(
                    conn,
                    "apply_import",
                    &r.request_epoch,
                    &r.operation_id,
                    &hash,
                    &ack,
                )?;
                #[cfg(test)]
                Self::crash_at("before_commit");
                Ok(ack)
            })
        })();
        if result.is_err() {
            self.invalidate();
        } else {
            // The committed import replaced or merged arbitrary data; the next read decodes it afresh.
            self.cache = None;
        }
        if !result
            .as_ref()
            .is_err_and(|e| e.write_outcome == crate::error::WriteOutcome::Unknown)
        {
            self.unresolved_intent = None;
        }
        #[cfg(test)]
        if result.is_ok() {
            Self::crash_at("after_commit");
        }
        result
    }

    #[cfg(test)]
    fn crash_at(phase: &str) {
        if std::env::var("CUE_M2_CRASH_PHASE").is_ok_and(|p| p == phase) {
            std::process::exit(0);
        }
    }
    fn migration_recoveries(&self) -> Result<Vec<RecoveryCopy>, AppError> {
        let dir = crate::storage::recovery_root(&self.path)?
            .join("backups")
            .join("pre-migration");
        let mut copies = Vec::new();
        if !dir.exists() {
            return Ok(copies);
        }
        for entry in fs::read_dir(dir).map_err(|_| AppError::new("FILE_ACCESS_DENIED"))? {
            let entry = entry.map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?;
            if !entry
                .file_type()
                .map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?
                .is_file()
            {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_suffix(".sqlite3") else {
                continue;
            };
            if validate_id(id).is_err() {
                continue;
            }
            let path = entry.path();
            let data = database::read_v1_recovery(&path)?;
            let source = rusqlite::Connection::open_with_flags(
                &path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .map_err(AppError::sql)?;
            let schema_version: i64 = source
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::sql)?;
            drop(source);
            let mut file = File::open(&path).map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?;
            let mut hash = Sha256::new();
            let mut buffer = [0u8; 8192];
            loop {
                let n = file
                    .read(&mut buffer)
                    .map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?;
                if n == 0 {
                    break;
                }
                hash.update(&buffer[..n]);
            }
            let created_at: chrono::DateTime<chrono::Utc> = file
                .metadata()
                .and_then(|m| m.modified())
                .map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?
                .into();
            let created_at = created_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            if !valid_time(&created_at) {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            copies.push(RecoveryCopy {
                id: id.to_string(),
                reason: "pre_migration".into(),
                operation_id: None,
                request_epoch: None,
                source_generation: None,
                created_at,
                digest: format!("{:x}", hash.finalize()),
                counts: Counts::of(&data),
                path: path.to_string_lossy().into_owned(),
                outcome: "preserved".into(),
                ack: None,
                format_version: None,
                schema_version,
            });
        }
        Ok(copies)
    }
    pub fn recoveries(&mut self) -> Result<RecoveryResponse, AppError> {
        let dir = self.recovery_dir()?;
        let mut copies = self.migration_recoveries()?;
        if !dir.exists() {
            copies.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(a.id.cmp(&b.id)));
            return Ok(RecoveryResponse { copies });
        }
        let mut seen = HashSet::new();
        for entry in fs::read_dir(&dir).map_err(|_| AppError::new("FILE_ACCESS_DENIED"))? {
            let entry = entry.map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?;
            if !entry
                .file_type()
                .map_err(|_| AppError::new("FILE_ACCESS_DENIED"))?
                .is_file()
            {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name
                .strip_suffix(".manifest.json")
                .or_else(|| name.strip_suffix(".intent.json"))
            else {
                continue;
            };
            if validate_id(id).is_err() {
                continue;
            }
            if !seen.insert(id.to_string()) {
                continue;
            }
            let final_manifest = dir.join(format!("{id}.manifest.json"));
            let manifest_path = if final_manifest.exists() {
                final_manifest
            } else {
                entry.path()
            };
            let bytes = read_bounded(&manifest_path)?;
            manifest_valid(&bytes)?;
            let m: Manifest = serde_json::from_slice(&bytes)
                .map_err(|_| AppError::new("RECOVERY_COPY_FAILED"))?;
            if m.id != id || m.operation_id != id {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            let path = dir.join(format!("{id}.cue.json"));
            if !path.exists() {
                continue;
            }
            let bytes = read_bounded(&path)?;
            let b = parse(&bytes)?;
            if digest(&bytes) != m.digest || Counts::of(&b.data) != m.counts {
                return Err(AppError::new("RECOVERY_COPY_FAILED"));
            }
            let (outcome, ack) = match self
                .ensure_open()
                .and_then(|c| database::receipt(c, &m.request_epoch, &m.operation_id))
            {
                Ok(Some((hash, ack))) => {
                    let hash_string = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
                    if hash_string == m.request_hash && ack.recovery_copy_id.as_deref() == Some(id)
                    {
                        ("committed", Some(ack))
                    } else {
                        ("unknown", None)
                    }
                }
                Ok(None) => ("notApplied", None),
                Err(_) => ("unknown", None),
            };
            copies.push(RecoveryCopy {
                id: m.id,
                reason: "pre_import".into(),
                operation_id: Some(m.operation_id),
                request_epoch: Some(m.request_epoch),
                source_generation: Some(m.source_generation),
                created_at: m.created_at,
                digest: m.digest,
                counts: m.counts,
                path: path.to_string_lossy().into_owned(),
                outcome: outcome.into(),
                ack,
                format_version: Some(b.format_version),
                schema_version: b.source.schema_version,
            });
        }
        copies.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(a.id.cmp(&b.id)));
        Ok(RecoveryResponse { copies })
    }
    pub fn select_recovery(&mut self, id: String) -> Result<SelectionResult, AppError> {
        validate_id(&id)?;
        let known = self
            .recoveries()?
            .copies
            .into_iter()
            .find(|c| c.id == id)
            .ok_or_else(|| AppError::new("RECOVERY_COPY_NOT_FOUND"))?;
        let bytes = if known.reason == "pre_migration" {
            let data = database::read_v1_recovery(Path::new(&known.path))?;
            if known.schema_version < 3 {
                Self::serialize_legacy(data, known.schema_version)?
            } else {
                serialize(data)?.1
            }
        } else {
            read_bounded(Path::new(&known.path))?
        };
        self.select_bytes(bytes, "Cue recovery copy".into())
    }
    pub(crate) fn serialize_legacy(
        data: Dataset,
        schema_version: i64,
    ) -> Result<Vec<u8>, AppError> {
        data.validate()?;
        let mut value = serde_json::to_value(Backup {
            format: "cue.backup".into(),
            format_version: 1,
            exported_at: timestamp(),
            source: Source {
                app_version: env!("CARGO_PKG_VERSION").into(),
                schema_version,
            },
            data,
        })
        .map_err(|_| AppError::new("EXPORT_FAILED"))?;
        let data = value["data"].as_object_mut().unwrap();
        data.remove("dayPlans");
        data.remove("planningSettings");
        for t in data["tasks"].as_array_mut().unwrap() {
            let t = t.as_object_mut().unwrap();
            for key in [
                "workMode",
                "waitingReason",
                "followUpOn",
                "estimateMinutes",
                "lastProgressAt",
                "lastReviewedAt",
            ] {
                t.remove(key);
            }
        }
        let mut output = BoundedOutput {
            bytes: vec![],
            exceeded: false,
        };
        serde_json::to_writer_pretty(&mut output, &value).map_err(|_| {
            AppError::new(if output.exceeded {
                "BACKUP_TOO_LARGE"
            } else {
                "EXPORT_FAILED"
            })
        })?;
        parse(&output.bytes)?;
        Ok(output.bytes)
    }
}

#[cfg(test)]
mod tests;
