"""MCP tools of the Todo plugin: find, read, create, plan tasks and move them."""

from datetime import date
from typing import Annotated
from uuid import UUID

from mcp.types import ToolAnnotations
from pydantic import Field, StringConstraints

from shtab_core.mcp_auth import require_mcp_user_id
from shtab_core.mcp_gateway import PluginTools
from shtab_todo.constants import TASK_TITLE_MAX_LENGTH
from shtab_todo.schemas import (
    DirectionData,
    Priority,
    Recurrence,
    Scope,
    Status,
    TaskData,
    TaskSummary,
)
from shtab_todo.services import TaskDraft, TodoService

# Stripped before the length check, so a blank title fails as a clear argument error.
Title = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=TASK_TITLE_MAX_LENGTH
    ),
]
Limit = Annotated[int, Field(ge=1, le=100)]

READER = ToolAnnotations(read_only_hint=True, open_world_hint=False)
CREATOR = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=False,
    open_world_hint=False,
)
MOVER = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=True,
    open_world_hint=False,
)


def caller(scope: Scope) -> UUID:
    """The token's owner; a token limited to private tasks can't open shared ones."""
    return require_mcp_user_id(f"todo:{scope}")


def register_tools(tools: PluginTools) -> None:
    def service() -> TodoService:
        return TodoService(tools.session_factory())

    @tools.tool("list", annotations=READER)
    async def list_tasks(
        scope: Scope = "private",
        status: Status | None = None,
        query: str = "",
        limit: Limit = 50,
        planned_date: date | None = None,
    ) -> list[TaskSummary]:
        """Find tasks by title, optionally by status and planned work day. Returns tasks without descriptions.

        `private` is the caller's own list, `shared` is the organization's.
        """
        return await service().list_tasks(
            caller(scope), scope, status, query, limit, planned_date
        )

    @tools.tool("directions", annotations=READER)
    async def list_directions(scope: Scope = "private") -> list[DirectionData]:
        """List task directions (topics such as Python). A task with an empty `direction_id` is general."""
        return await service().directions(caller(scope), scope)

    @tools.tool("get", annotations=READER)
    async def get_task(task_id: UUID, scope: Scope = "private") -> TaskData:
        """Read one task with its description and checklist."""
        return await service().get(caller(scope), scope, task_id)

    @tools.tool("create", annotations=CREATOR)
    async def create_task(
        title: Title,
        description: str = "",
        scope: Scope = "private",
        priority: Priority = "normal",
        planned_date: date | None = None,
        due_date: date | None = None,
        recurrence: Recurrence | None = None,
        direction_id: UUID | None = None,
    ) -> TaskData:
        """Create a task. The description supports Markdown.

        `planned_date` is the intended work day, independent of the deadline `due_date`.
        With `recurrence`, completing the task creates its next occurrence:
        `{"frequency": "daily"}` or `{"frequency": "weekly", "weekdays": [1, 4]}`
        (0 is Monday). Without `due_date` the first matching day from today is used.
        `direction_id` is one of `directions`; leave it out for a general task.
        """
        draft = TaskDraft(
            title=title,
            description=description,
            priority=priority,
            planned_date=planned_date,
            due_date=due_date,
            recurrence=recurrence,
            direction_id=direction_id,
        )
        return await service().create(caller(scope), scope, draft)

    @tools.tool("set_status", annotations=MOVER)
    async def set_status(
        task_id: UUID, status: Status, scope: Scope = "private"
    ) -> TaskData:
        """Move a task to `new`, `in_progress` or `done`.

        The author, admins and trusted users may move any task; the assignee may
        move a task they are assigned to.
        """
        return await service().set_status(caller(scope), scope, task_id, status)

    @tools.tool("set_planned_date", annotations=MOVER)
    async def set_planned_date(
        task_id: UUID, planned_date: date | None, scope: Scope = "private"
    ) -> TaskData:
        """Move a task to another work day; null removes the day.

        The deadline stays the same. Assignees can't plan other people's tasks.
        """
        return await service().set_planned_date(
            caller(scope), scope, task_id, planned_date
        )

    @tools.tool("set_direction", annotations=MOVER)
    async def set_direction(
        task_id: UUID, direction_id: UUID | None, scope: Scope = "private"
    ) -> TaskData:
        """Move a task to another direction; null makes it general."""
        return await service().set_direction(
            caller(scope), scope, task_id, direction_id
        )
