# Shtab Todo

Install **Tasks** from the Shtab catalog. The plugin runs inside FastAPI and
mounts a Web Component at `/plugins/todo`. It uses the core session, PostgreSQL
database and a separate Alembic history. Back up the database before upgrading.
Run `python -m shtab_todo.migrate upgrade head` after core migrations when
installing from source. Catalog installation applies migrations automatically.

## Behavior

- Private tasks belong to the signed-in user. Shared tasks are visible across
  the organization. Authors, admins and trusted users can edit or delete shared
  tasks. Other assignees can only change status.
- Tabs split tasks into today (with leftovers), upcoming, undated and all. The
  earlier of the planned day and the deadline picks the tab. A task typed into
  the quick-add line gets the tab's day. Kanban is the default view.
- List and Kanban support deadlines, priorities, checklists and daily or weekly
  repeats. Completion keeps the old task and creates the next occurrence when
  the series has no other open task. Timed repeats use a UTC interval, so local
  times can shift across daylight saving changes.
- Each task supports eight images of up to 5 MiB each (PNG, JPEG, GIF, WebP).
  Images are stored separately and deleted with the task.
- GET and PATCH under `/api/plugins/todo/workspace/{private|shared}` use one
  JSON snapshot per workspace with a 5,000-task limit. A stale revision yields
  HTTP 409. Reload and retry. Shared changes require a refresh.
- MCP tools are `todo_list`, `todo_get`, `todo_create`, `todo_set_status`,
  `todo_set_planned_date`, `todo_directions` and `todo_set_direction`. An assistant's token opens them for private tasks.

## Development

Use the [core workspace](https://github.com/shtab-project/core) environment
with this package installed. Set a disposable SHTAB_SECRET_KEY of 32 or more
characters. Run `python -m pytest tests` and
`TZ=Europe/Moscow node --test tests/frontend/*.mjs` from this directory.
