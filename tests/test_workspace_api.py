"""Exercise authorization and concurrency through the HTTP boundary."""

from datetime import date
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from shtab_core.db import get_session_factory
from shtab_core.dependencies import current_user
from shtab_core.models import User
from shtab_todo.db import Base
from shtab_todo.images import router as images_router
from shtab_todo.schemas import Changes, TaskData
from shtab_todo.workspace import router


@pytest_asyncio.fixture
async def api():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")

    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync: User.metadata.tables["users"].create(sync)
        )
        await connection.run_sync(
            lambda sync: Base.metadata.tables["todo_workspaces"].create(sync)
        )
        await connection.run_sync(
            lambda sync: Base.metadata.tables["todo_task_images"].create(sync)
        )

    factory = async_sessionmaker(engine, expire_on_commit=False)
    user = SimpleNamespace(id=uuid4(), is_admin=False, is_trusted=False)

    async with factory.begin() as session:
        session.add_all(
            [
                User(id=user.id, oidc_sub="owner", username="owner", name="Owner"),
                User(
                    id=uuid4(),
                    oidc_sub="colleague",
                    username="colleague",
                    name="Colleague",
                ),
            ]
        )

    app = FastAPI()
    app.include_router(router)
    app.include_router(images_router)
    app.dependency_overrides[current_user] = lambda: user
    app.dependency_overrides[get_session_factory] = lambda: factory

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client, user

    await engine.dispose()


@pytest.mark.asyncio
async def test_assign_colleague_and_preserve_assignment_on_edit(api):
    client, _ = api
    response = await client.get("/api/plugins/todo/assignees")
    assert response.status_code == 200
    people = response.json()
    assert all(set(person) == {"id", "name", "username"} for person in people)
    colleague = next(person for person in people if person["username"] == "colleague")
    task = {"id": str(uuid4()), "title": "Assigned", "assignee_id": colleague["id"]}
    path = "/api/plugins/todo/workspace/shared"
    saved = await client.patch(path, json={"revision": 0, "upsert": [task]})
    assert saved.status_code == 200
    state = saved.json()
    assert state["tasks"][0]["assignee_id"] == colleague["id"]
    task.update(status="done")
    updated = await client.patch(
        path, json={"revision": state["revision"], "upsert": [task]}
    )
    assert updated.status_code == 200
    assert updated.json()["tasks"][0]["assignee_id"] == colleague["id"]


@pytest.mark.asyncio
async def test_personal_isolation_and_shared_visibility(api):
    client, user = api
    task = {"id": str(uuid4()), "title": "Deadline", "due_date": "2026-11-20"}
    for scope in ("private", "shared"):
        path = f"/api/plugins/todo/workspace/{scope}"
        response = await client.patch(path, json={"revision": 0, "upsert": [task]})
        assert response.status_code == 200
        assert response.json()["tasks"][0]["due_date"] == "2026-11-20"
    user.id = uuid4()
    assert (await client.get("/api/plugins/todo/workspace/private")).json()[
        "tasks"
    ] == []
    assert (
        len((await client.get("/api/plugins/todo/workspace/shared")).json()["tasks"])
        == 1
    )


@pytest.mark.asyncio
async def test_conflict_preserves_task_and_import_is_idempotent(api):
    client, _ = api
    task = {"id": str(uuid4()), "title": "Import"}
    first = (
        await client.post("/api/plugins/todo/import", json={"tasks": [task]})
    ).json()
    second = (
        await client.post("/api/plugins/todo/import", json={"tasks": [task]})
    ).json()
    assert first == second
    path = "/api/plugins/todo/workspace/private"
    stale = await client.patch(path, json={"revision": 0, "delete": [task["id"]]})
    assert stale.status_code == 409
    assert (await client.get(path)).json() == first
    invalid = await client.patch(
        path,
        json={
            "revision": first["revision"],
            "upsert": [{**task, "due_date": "2026-02-30"}],
        },
    )
    assert invalid.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["author", "stranger", "admin", "trusted"])
async def test_delete_permissions(api, role):
    client, user = api
    author = user.id
    path = "/api/plugins/todo/workspace/shared"
    task = {"id": str(uuid4()), "title": "Permissions"}
    state = (await client.patch(path, json={"revision": 0, "upsert": [task]})).json()
    if role != "author":
        user.id = uuid4()
    user.is_admin = role == "admin"
    user.is_trusted = role == "trusted"
    edited = await client.patch(
        path,
        json={
            "revision": state["revision"],
            "upsert": [{**task, "title": "Changed", "author_id": str(user.id)}],
        },
    )
    if role == "stranger":
        assert edited.status_code == 403
        assert (await client.get(path)).json() == state
    else:
        assert edited.status_code == 200
        state = edited.json()
        assert state["tasks"][0]["title"] == "Changed"
    assert state["tasks"][0]["author_id"] == str(author)
    deleted = await client.patch(
        path, json={"revision": state["revision"], "delete": [task["id"]]}
    )
    if role == "stranger":
        assert deleted.status_code == 403
        assert (await client.get(path)).json() == state
    else:
        assert deleted.status_code == 200
        assert deleted.json()["tasks"] == []


@pytest.mark.asyncio
async def test_assignee_can_change_only_status(api):
    client, user = api
    path = "/api/plugins/todo/workspace/shared"
    people = (await client.get("/api/plugins/todo/assignees")).json()
    assignee = next(
        person["id"] for person in people if person["username"] == "colleague"
    )
    task = {
        "id": str(uuid4()),
        "title": "Assigned",
        "description": "Details",
        "assignee_id": assignee,
        "due_at": "2026-11-20T10:00:00.000Z",
        "due_date": "2026-11-20",
    }
    state = (await client.patch(path, json={"revision": 0, "upsert": [task]})).json()
    user.id = UUID(assignee)
    moved = await client.patch(
        path,
        json={
            "revision": state["revision"],
            "upsert": [{**task, "status": "in_progress"}],
        },
    )
    assert moved.status_code == 200
    state = moved.json()
    assert state["tasks"][0]["status"] == "in_progress"
    for change in ({"title": "Renamed"}, {"assignee_id": None}, {"description": ""}):
        response = await client.patch(
            path, json={"revision": state["revision"], "upsert": [{**task, **change}]}
        )
        assert response.status_code == 403
    deleted = await client.patch(
        path, json={"revision": state["revision"], "delete": [task["id"]]}
    )
    assert deleted.status_code == 403
    assert (await client.get(path)).json() == state


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["private", "shared"])
async def test_checklist_roundtrip_reorder_and_independent_status(api, scope):
    client, _ = api
    path = f"/api/plugins/todo/workspace/{scope}"
    first = {"id": str(uuid4()), "text": "  First item  ", "done": False}
    second = {"id": str(uuid4()), "text": "Second item", "done": True}
    task = {"id": str(uuid4()), "title": "List", "checklist": [first, second]}
    response = await client.patch(path, json={"revision": 0, "upsert": [task]})
    assert response.status_code == 200
    state = response.json()
    saved = state["tasks"][0]
    assert saved["checklist"][0]["text"] == "First item"
    assert (await client.get(path)).json() == state
    # Completing a task preserves unfinished items; old clients preserve the checklist.
    response = await client.patch(
        path,
        json={
            "revision": state["revision"],
            "upsert": [{"id": task["id"], "title": "List", "status": "done"}],
        },
    )
    state = response.json()
    assert state["tasks"][0]["checklist"] == saved["checklist"]
    assert not state["tasks"][0]["checklist"][0]["done"]
    # Reorder, edit and complete all items without completing the parent.
    task.update(
        status="new", checklist=[second, {**first, "text": "Changed", "done": True}]
    )
    response = await client.patch(
        path, json={"revision": state["revision"], "upsert": [task]}
    )
    state = response.json()
    assert state["tasks"][0]["status"] == "new"
    assert state["tasks"][0]["checklist"] == task["checklist"]
    task["checklist"] = []
    response = await client.patch(
        path, json={"revision": state["revision"], "upsert": [task]}
    )
    assert response.json()["tasks"][0]["checklist"] == []


@pytest.mark.asyncio
async def test_invalid_checklist_does_not_change_workspace(api):
    client, _ = api
    path = "/api/plugins/todo/workspace/private"
    item = {"id": str(uuid4()), "text": "Item", "done": False}
    for checklist in (
        [{**item, "text": "   "}],
        [item, item],
        [{**item, "text": "x" * 501}],
        [item] * 201,
    ):
        response = await client.patch(
            path,
            json={
                "revision": 0,
                "upsert": [
                    {"id": str(uuid4()), "title": "List", "checklist": checklist}
                ],
            },
        )
        assert response.status_code == 422
    assert (await client.get(path)).json() == {"revision": 0, "tasks": []}


@pytest.mark.asyncio
async def test_priority_roundtrip_and_legacy_edit(api):
    client, _ = api
    path = "/api/plugins/todo/workspace/private"
    task = {"id": str(uuid4()), "title": "Task"}
    response = await client.patch(path, json={"revision": 0, "upsert": [task]})
    state = response.json()
    assert state["tasks"][0]["priority"] == "normal"

    for priority in ("critical", "light"):
        response = await client.patch(
            path,
            json={
                "revision": state["revision"],
                "upsert": [{**task, "priority": priority}],
            },
        )
        state = response.json()
        assert state["tasks"][0]["priority"] == priority

    response = await client.patch(
        path,
        json={
            "revision": state["revision"],
            "upsert": [{**task, "status": "done"}],
        },
    )
    state = response.json()
    assert state["tasks"][0]["priority"] == "light"
    response = await client.patch(
        path,
        json={
            "revision": state["revision"],
            "upsert": [{**task, "priority": "unknown"}],
        },
    )
    assert response.status_code == 422
    assert (await client.get(path)).json() == state


@pytest.mark.asyncio
async def test_deadline_time_roundtrip_and_legacy_edit(api):
    client, _ = api
    path = "/api/plugins/todo/workspace/private"
    task = {
        "id": str(uuid4()),
        "title": "By 18:00",
        "due_date": "2026-11-17",
        "due_at": "2026-11-17T15:00:00Z",
    }
    response = await client.patch(path, json={"revision": 0, "upsert": [task]})
    assert response.status_code == 200
    state = response.json()
    assert state["tasks"][0]["due_at"] == task["due_at"]
    # A date-only client must preserve the time when changing unrelated fields.
    task.pop("due_at")
    task["status"] = "done"
    response = await client.patch(
        path, json={"revision": state["revision"], "upsert": [task]}
    )
    state = response.json()
    assert state["tasks"][0]["due_at"] == "2026-11-17T15:00:00Z"
    # Changing the date through an old client clears the stale precise deadline.
    task["due_date"] = "2026-11-18"
    response = await client.patch(
        path, json={"revision": state["revision"], "upsert": [task]}
    )
    assert response.json()["tasks"][0]["due_at"] is None


@pytest.mark.asyncio
async def test_deadline_requires_timezone(api):
    client, _ = api
    response = await client.patch(
        "/api/plugins/todo/workspace/private",
        json={
            "revision": 0,
            "upsert": [
                {
                    "id": str(uuid4()),
                    "title": "Deadline",
                    "due_at": "2026-11-17T18:00:00",
                }
            ],
        },
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_planned_day_survives_legacy_edits_and_can_be_cleared(api):
    client, _ = api
    path = "/api/plugins/todo/workspace/private"
    task = TaskData(id=uuid4(), title="Draft", due_date=date(2026, 12, 20))
    for revision in range(3):
        edit = task.model_copy()
        if revision == 0:
            edit.planned_date = date(2026, 12, 15)
        elif revision == 1:
            edit.status = "in_progress"
        else:
            edit.planned_date = None
        changes = Changes(revision=revision, upsert=[edit])
        response = await client.patch(
            path, json=changes.model_dump(mode="json", exclude_unset=True)
        )
        assert response.status_code == 200
        (stored,) = (await client.get(path)).json()["tasks"]
        assert stored["planned_date"] == ("2026-12-15" if revision < 2 else None)
        assert stored["due_date"] == "2026-12-20"


@pytest.mark.asyncio
async def test_completion_history_is_server_owned(api):
    client, user = api
    path = "/api/plugins/todo/workspace/private"
    task = TaskData(id=uuid4(), title="Report", planned_date=date(2026, 12, 12))
    for revision, status in enumerate(("new", "done", "done", "new", "done")):
        task.status = status
        task.title = f"Report {revision}"
        task.history = []
        task.completed_at = None
        changes = Changes(revision=revision, upsert=[task])
        result = await client.patch(path, json=changes.model_dump(mode="json"))
        assert result.status_code == 200
        current = TaskData.model_validate(result.json()["tasks"][0])
        assert all(event.actor_id == user.id for event in current.history)
        if revision in (1, 2):
            assert current.completed_at == current.history[1].at
        if status != "done":
            assert not current.completed_at
    record = (await client.get(path)).json()["tasks"][0]
    assert [event["action"] for event in record["history"]] == [
        "planned",
        "completed",
        "reopened",
        "completed",
    ]
    assert record["completed_at"] == record["history"][-1]["at"]
