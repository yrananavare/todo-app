import type { Task } from "../lib/tasks";

const date = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function TaskList({ tasks }: { tasks: Task[] }) {
  if (!tasks.length) return <div className="empty">
    <h3>A clear place to start.</h3>
    <p>Add your first task. It stays on this device.</p>
  </div>;
  return <ul className="task-list">{tasks.map(task => <li key={task.id} data-task-id={task.id}>
    <p className="task-title" dir="auto">{task.title}</p>
    <p className="task-meta">Captured <time dateTime={task.createdAt}>
      {date.format(new Date(task.createdAt))}
    </time></p>
  </li>)}</ul>;
}
