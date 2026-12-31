"""Versioned task workspaces: private per user, shared per installation."""

from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from shtab_core.dependencies import CurrentUser
from shtab_core.models import User
from shtab_todo.dependencies import ReadSession, WriteSession
from shtab_todo.models import Direction, TaskImage, Workspace
from shtab_todo.recurrence import first_date, next_occurrence
from shtab_todo.schemas import (
    Assignee,
    Changes,
    Legacy,
    Scope,
    TaskData,
    TaskEvent,
    WorkspaceSnapshot,
)

router = APIRouter(prefix="/api/plugins/todo", tags=["todo"])
MAX_TASKS = 5000

# Fields the assignee of someone else's task may not change; the status they may.
PROTECTED_FIELDS: set[str] = set(
    {
        "title",
        "description",
        "priority",
        "direction_id",
        "assignee_id",
        "checklist",
        "planned_date",
        "due_date",
        "due_at",
        "recurrence",
    }
)

Authorize = Callable[[TaskData, TaskData], None]


@router.get("/assignees", response_model=list[Assignee])
async def list_assignees(_: CurrentUser, session: ReadSession):
    rows = await session.execute(
        select(User.id, User.name, User.username).order_by(User.name, User.username)
    )
    return [
        Assignee(id=user_id, name=name, username=username)
        for user_id, name, username in rows
    ]


def can_manage(user: User, task: TaskData) -> bool:
    """The author, admins and trusted users may edit and delete a task."""
    return user.is_admin or user.is_trusted or task.author_id == user.id


def only_status_changed(previous: TaskData, value: TaskData) -> bool:
    return previous.model_dump(include=PROTECTED_FIELDS) == value.model_dump(
        include=PROTECTED_FIELDS
    )


def authorize_change(user: User, previous: TaskData, value: TaskData) -> None:
    """Managers may change anything; the assignee may change only the status."""
    if can_manage(user, previous):
        return
    if previous.assignee_id == user.id and only_status_changed(previous, value):
        return
    raise HTTPException(
        403,
        "Only the author, an admin or a trusted user can change a task; "
        "the assignee can change only its status",
    )


def workspace_key(user_id: UUID, scope: Scope) -> str:
    return str(user_id) if scope == "private" else "shared"


async def lock_workspace(session: AsyncSession, key: str) -> Workspace:
    await session.execute(
        insert(Workspace).values(key=key, revision=0, tasks=[]).on_conflict_do_nothing()
    )
    return (
        await session.scalars(
            select(Workspace).where(Workspace.key == key).with_for_update()
        )
    ).one()


def snapshot(row: Workspace | None) -> WorkspaceSnapshot:
    """Stored JSON tasks as typed TaskData; old tasks get the default priority."""
    if not row:
        return WorkspaceSnapshot()
    return WorkspaceSnapshot(
        revision=row.revision,
        tasks=[TaskData.model_validate(task) for task in row.tasks],
    )


def merged(
    task: TaskData,
    previous: TaskData | None,
    user_id: UUID,
    now: datetime,
    importing: bool,
) -> TaskData:
    """`task` as it will be stored: fields the client left out keep their values."""
    sent = task.model_fields_set
    keep_due_at = previous and previous.due_date == task.due_date
    recurrence = (
        task.recurrence if not previous or "recurrence" in sent else previous.recurrence
    )
    series_id = (previous and previous.series_id) or task.series_id
    due_date = task.due_date
    if recurrence and not previous and not due_date:
        due_date = first_date(recurrence, now.date())
    planned = (
        task.planned_date
        if not previous or "planned_date" in sent
        else previous.planned_date
    )
    prior_day = previous.planned_date if previous else None
    history = list(previous.history) if previous else []
    completed_at = previous.completed_at if previous else None
    if not importing:
        if prior_day != planned:
            history.append(
                TaskEvent(
                    action="planned",
                    at=now,
                    actor_id=user_id,
                    planned_date=planned,
                    previous_date=prior_day,
                )
            )
        was_done = bool(previous and previous.status == "done")
        if was_done != (task.status == "done"):
            completed_at = None if was_done else now
            history.append(
                TaskEvent(
                    action="reopened" if was_done else "completed",
                    at=now,
                    actor_id=user_id,
                    planned_date=planned,
                )
            )
    return task.model_copy(
        update={
            "history": history,
            "completed_at": completed_at,
            "recurrence": recurrence,
            "series_id": series_id or (task.id if recurrence else None),
            "planned_date": planned,
            "due_date": due_date,
            "due_at": task.due_at
            if not previous or "due_at" in sent
            else (previous.due_at if keep_due_at else None),
            "checklist": task.checklist
            if not previous or "checklist" in sent
            else previous.checklist,
            "priority": task.priority
            if not previous or "priority" in sent
            else previous.priority,
            "direction_id": task.direction_id
            if not previous or "direction_id" in sent
            else previous.direction_id,
            "author_id": previous.author_id if previous else user_id,
            "created_at": previous.created_at
            if previous
            else (task.created_at if importing and task.created_at else now),
            "updated_at": task.updated_at if importing and task.updated_at else now,
        }
    )


def completes_occurrence(
    task: TaskData, previous: TaskData | None, tasks: dict[UUID, TaskData]
) -> bool:
    """A recurring task was just done and its series has no open occurrence."""
    if not task.recurrence or task.status != "done":
        return False
    if previous and previous.status == "done":
        return False
    return not any(
        other.series_id == task.series_id
        and other.id != task.id
        and other.status != "done"
        for other in tasks.values()
    )


async def apply(
    session: AsyncSession,
    row: Workspace,
    tasks: list[TaskData],
    user_id: UUID,
    deleted: list[UUID] | None = None,
    importing: bool = False,
    authorize: Authorize | None = None,
) -> None:
    if deleted and set(deleted).intersection(task.id for task in tasks):
        raise HTTPException(422, "Cannot delete and update the same task")
    if len({task.id for task in tasks}) != len(tasks):
        raise HTTPException(422, "Duplicate tasks")
    assignees = {task.assignee_id for task in tasks if task.assignee_id}
    if assignees:
        known = set(
            await session.scalars(select(User.id).where(User.id.in_(assignees)))
        )
        if known != assignees:
            raise HTTPException(422, "Assignee not found")
    directions = {task.direction_id for task in tasks if task.direction_id}
    if directions:
        known = set(
            await session.scalars(
                select(Direction.id).where(
                    Direction.workspace_key == row.key, Direction.id.in_(directions)
                )
            )
        )
        if known != directions:
            raise HTTPException(422, "Direction not found")
    current = {task.id: task for task in snapshot(row).tasks}
    removed = current.keys() & (deleted or [])
    for task_id in removed:
        del current[task_id]
    now = datetime.now(UTC)
    changed = bool(deleted)
    for task in tasks:
        previous = current.get(task.id)
        if importing and previous:
            continue
        value = merged(task, previous, user_id, now, importing)
        if previous and authorize:
            authorize(previous, value)
        current[value.id] = value
        if not importing and completes_occurrence(value, previous, current):
            following = next_occurrence(value, now)
            current[following.id] = following
        changed = True
    if len(current) > MAX_TASKS:
        raise HTTPException(422, "Too many tasks")
    if removed := removed - current.keys():
        await session.execute(
            delete(TaskImage).where(
                TaskImage.workspace_key == row.key, TaskImage.task_id.in_(removed)
            )
        )
    if changed:
        row.tasks = [task.model_dump(mode="json") for task in current.values()]
        row.revision += 1


@router.get("/workspace/{scope}", response_model=WorkspaceSnapshot)
async def read_workspace(scope: Scope, user: CurrentUser, session: ReadSession):
    return snapshot(await session.get(Workspace, workspace_key(user.id, scope)))


@router.patch("/workspace/{scope}", response_model=WorkspaceSnapshot)
async def save_workspace(
    scope: Scope, changes: Changes, user: CurrentUser, session: WriteSession
):
    row = await lock_workspace(session, workspace_key(user.id, scope))
    if row.revision != changes.revision:
        raise HTTPException(
            409, "Tasks have changed. Refresh the section and try again."
        )
    deleted = set(changes.delete)
    if any(
        task.id in deleted and not can_manage(user, task)
        for task in snapshot(row).tasks
    ):
        raise HTTPException(
            403, "Only the author, an admin or a trusted user can delete a task"
        )

    await apply(
        session,
        row,
        changes.upsert,
        user.id,
        changes.delete,
        authorize=lambda previous, value: authorize_change(user, previous, value),
    )
    return snapshot(row)


@router.post("/import", response_model=WorkspaceSnapshot)
async def import_legacy(payload: Legacy, user: CurrentUser, session: WriteSession):
    row = await lock_workspace(session, workspace_key(user.id, "private"))
    await apply(session, row, payload.tasks, user.id, importing=True)
    return snapshot(row)
