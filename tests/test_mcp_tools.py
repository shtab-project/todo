"""Todo MCP tools through a real MCP server and the core's PluginTools."""

from dataclasses import dataclass
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import FastAPI
from mcp.server.auth.middleware.auth_context import auth_context_var
from mcp.server.auth.middleware.bearer_auth import AuthenticatedUser
from mcp.server.auth.provider import AccessToken
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError, UnexpectedToolError
from mcp.types import CallToolResult
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from shtab_core.db import get_session_factory
from shtab_core.mcp_auth import TASKS_SCOPE, require_mcp_user_id
from shtab_core.mcp_gateway import PluginTools
from shtab_core.models import User
from shtab_todo.db import Base
from shtab_todo.mcp import READER, register_tools

OWNER, COLLEAGUE = uuid4(), uuid4()


@pytest_asyncio.fixture
async def server():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")

    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync: User.metadata.tables["users"].create(sync)
        )
        await connection.run_sync(
            lambda sync: Base.metadata.tables["todo_workspaces"].create(sync)
        )

    factory = async_sessionmaker(engine, expire_on_commit=False)

    async with factory.begin() as session:
        session.add_all(
            [
                User(id=OWNER, oidc_sub="owner", username="owner", name="Owner"),
                User(id=COLLEAGUE, oidc_sub="other", username="other", name="Other"),
            ]
        )

    app = FastAPI()
    app.dependency_overrides[get_session_factory] = lambda: factory
    app.state.mcp_tool_names = set()
    mcp = MCPServer("test")
    register_tools(PluginTools(mcp, app, "todo"))
    yield mcp
    await engine.dispose()


@dataclass(frozen=True)
class Limited:
    """A caller whose token opens only their private tasks."""

    user_id: UUID

    def __str__(self) -> str:
        return str(self.user_id)


async def call(
    server: MCPServer, user_id: UUID | Limited, name: str, **arguments
) -> CallToolResult:
    """Call a tool as `user_id`, the way the bearer middleware would."""
    scopes = [TASKS_SCOPE] if isinstance(user_id, Limited) else []
    access = AccessToken(
        token="t", client_id="test", subject=str(user_id), scopes=scopes
    )
    token = auth_context_var.set(AuthenticatedUser(access))
    try:
        result = await server.call_tool(name, arguments)
    finally:
        auth_context_var.reset(token)
    assert isinstance(result, CallToolResult)
    return result


async def fails(
    server: MCPServer, user_id: UUID | Limited, name: str, **arguments
) -> str:
    """Call a tool that must fail with a reason the model can read."""
    with pytest.raises(ToolError) as error:
        await call(server, user_id, name, **arguments)
    assert not isinstance(error.value, UnexpectedToolError)
    return str(error.value)


async def test_tools_are_registered_under_the_plugin_prefix(server):
    names = {tool.name for tool in await server.list_tools()}
    assert names == {
        "todo_list",
        "todo_get",
        "todo_create",
        "todo_set_status",
        "todo_set_planned_date",
        "todo_directions",
        "todo_set_direction",
    }


async def test_create_find_read_and_move_a_task(server):
    created = await call(server, OWNER, "todo_create", title="  Ship MCP  ")
    assert not created.is_error
    task = created.structured_content
    assert task["title"] == "Ship MCP" and task["author_id"] == str(OWNER)

    found = await call(server, OWNER, "todo_list", query="ship")
    assert [item["id"] for item in found.structured_content["result"]] == [task["id"]]
    done = await call(server, OWNER, "todo_list", status="done")
    assert done.structured_content["result"] == []

    read = await call(server, OWNER, "todo_get", task_id=task["id"])
    assert read.structured_content["id"] == task["id"]

    moved = await call(
        server, OWNER, "todo_set_status", task_id=task["id"], status="done"
    )
    assert moved.structured_content["status"] == "done"


async def test_private_tasks_stay_private(server):
    task = (await call(server, OWNER, "todo_create", title="Mine")).structured_content
    listed = await call(server, COLLEAGUE, "todo_list")
    assert listed.structured_content["result"] == []
    assert "Task not found" in await fails(
        server, COLLEAGUE, "todo_get", task_id=task["id"]
    )


async def test_only_managers_or_assignee_may_move_shared_tasks(server):
    task = (
        await call(server, OWNER, "todo_create", title="Shared", scope="shared")
    ).structured_content
    reason = await fails(
        server,
        COLLEAGUE,
        "todo_set_status",
        task_id=task["id"],
        status="done",
        scope="shared",
    )
    assert "the assignee can change only its status" in reason
    still = await call(server, OWNER, "todo_get", task_id=task["id"], scope="shared")
    assert still.structured_content["status"] == "new"


@pytest.mark.parametrize("title", ["", "   "])
async def test_blank_titles_are_rejected(server, title):
    await fails(server, OWNER, "todo_create", title=title)


async def test_recurring_task_comes_back_after_completion(server):
    task = (
        await call(
            server,
            OWNER,
            "todo_create",
            title="Weekly video",
            recurrence={"frequency": "weekly", "weekdays": [4]},
        )
    ).structured_content
    assert task["due_date"] and task["recurrence"]["weekdays"] == [4]
    await call(server, OWNER, "todo_set_status", task_id=task["id"], status="done")
    open_tasks = await call(server, OWNER, "todo_list", status="new")
    [following] = open_tasks.structured_content["result"]
    assert following["id"] != task["id"] and following["due_date"] > task["due_date"]


async def test_planned_day_is_independent_of_deadline(server):
    day = "2026-12-15"
    await call(server, OWNER, "todo_create", title="Due only", due_date=day)
    await call(server, OWNER, "todo_create", title="Write", planned_date=day)
    result = await call(server, OWNER, "todo_list", planned_date=day)
    (task,) = result.structured_content["result"]
    assert task["title"] == "Write" and task["planned_date"] == day
    assert not task["due_date"]
    await call(server, OWNER, "todo_set_status", task_id=task["id"], status="done")
    done = await call(server, OWNER, "todo_list", planned_date=day, status="done")
    assert done.structured_content["result"][0]["id"] == task["id"]


async def test_move_a_task_to_another_day_and_back(server):
    task = (
        await call(server, OWNER, "todo_create", title="Report", due_date="2026-12-30")
    ).structured_content
    for day in ("2026-12-26", None):
        moved = await call(
            server,
            OWNER,
            "todo_set_planned_date",
            task_id=task["id"],
            planned_date=day,
        )
        assert moved.structured_content["planned_date"] == day
        assert moved.structured_content["due_date"] == "2026-12-30"
    history = moved.structured_content["history"]
    assert [event["action"] for event in history] == ["planned", "planned"]


async def test_limited_token_works_with_private_tasks(server):
    bot = Limited(OWNER)
    task = (await call(server, bot, "todo_create", title="Mine")).structured_content
    for status in ("done", "new"):
        moved = await call(
            server, bot, "todo_set_status", task_id=task["id"], status=status
        )
        assert moved.structured_content["status"] == status
    listed = await call(server, OWNER, "todo_list")
    assert [item["id"] for item in listed.structured_content["result"]] == [task["id"]]


async def test_limited_token_opens_nothing_else(server):
    task = (
        await call(server, OWNER, "todo_create", title="Shared", scope="shared")
    ).structured_content
    bot, refusal = Limited(OWNER), "This token opens only todo:private"
    by_id = {"task_id": task["id"], "scope": "shared"}
    for name, arguments in (
        ("todo_list", {"scope": "shared"}),
        ("todo_get", by_id),
        ("todo_create", {"title": "No", "scope": "shared"}),
        ("todo_set_status", {**by_id, "status": "done"}),
        ("todo_set_planned_date", {**by_id, "planned_date": None}),
    ):
        assert refusal in await fails(server, bot, name, **arguments)

    # A tool that names no scope, like those of the other plugins
    async def other_tool() -> str:
        return str(require_mcp_user_id())

    server.add_tool(other_tool, name="notes_any", annotations=READER)
    assert refusal in await fails(server, bot, "notes_any")
    assert (await call(server, OWNER, "notes_any")).structured_content
