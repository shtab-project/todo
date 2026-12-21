"""Recurring tasks: rules, the next occurrence and the workspace hook."""

from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from shtab_todo.recurrence import first_date, next_date, next_occurrence
from shtab_todo.schemas import ChecklistItem, Recurrence, TaskData

TUESDAY_FRIDAY = Recurrence(frequency="weekly", weekdays=[4, 1, 1])
MONDAY = date(2026, 11, 30)


def test_rule_is_normalized_and_validated():
    assert TUESDAY_FRIDAY.weekdays == [1, 4]
    assert Recurrence(frequency="daily", weekdays=[3]).weekdays == []
    for weekdays in ([], [7]):
        with pytest.raises(ValidationError):
            Recurrence(frequency="weekly", weekdays=weekdays)


def test_next_and_first_dates():
    assert first_date(TUESDAY_FRIDAY, MONDAY) == date(2026, 12, 1)
    assert first_date(TUESDAY_FRIDAY, date(2026, 12, 1)) == date(2026, 12, 1)
    assert next_date(TUESDAY_FRIDAY, date(2026, 12, 1)) == date(2026, 12, 4)
    assert next_date(TUESDAY_FRIDAY, date(2026, 12, 4)) == date(2026, 12, 8)
    assert next_date(Recurrence(frequency="daily"), MONDAY) == date(2026, 12, 1)


def test_next_occurrence_resets_progress_and_skips_missed_days():
    task = TaskData(
        id=uuid4(),
        title="Shop video",
        status="done",
        recurrence=Recurrence(frequency="weekly", weekdays=[4]),
        checklist=[ChecklistItem(id=uuid4(), text="Edit", done=True)],
        planned_date=MONDAY,
        due_date=date(2026, 11, 13),
        due_at=datetime(2026, 11, 13, 9, tzinfo=UTC),
    )
    following = next_occurrence(task, datetime(2026, 11, 30, 12, tzinfo=UTC))
    assert following.id != task.id and following.series_id == task.id
    assert following.status == "new"
    assert not following.checklist[0].done
    assert not following.planned_date
    assert following.due_date == date(2026, 12, 4)
    assert following.due_at == datetime(2026, 12, 4, 9, tzinfo=UTC)


@pytest.mark.asyncio
async def test_completing_creates_one_next_occurrence(api):
    client, _ = api
    path = "/api/plugins/todo/workspace/private"
    task = {
        "id": str(uuid4()),
        "title": "Service center video",
        "recurrence": {"frequency": "weekly", "weekdays": [1]},
    }
    state = (await client.patch(path, json={"revision": 0, "upsert": [task]})).json()
    created = state["tasks"][0]
    assert created["series_id"] == task["id"]
    assert date.fromisoformat(created["due_date"]).weekday() == 1

    for status in ("done", "new", "done"):
        response = await client.patch(
            path,
            json={
                "revision": state["revision"],
                "upsert": [{**created, "status": status}],
            },
        )
        assert response.status_code == 200
        state = response.json()
    assert len(state["tasks"]) == 2
    following = state["tasks"][1]
    assert following["status"] == "new"
    assert not following["history"] and not following["completed_at"]
    assert following["series_id"] == task["id"]
    assert following["recurrence"] == task["recurrence"]

    plain = {"id": str(uuid4()), "title": "Once", "status": "done"}
    state = (
        await client.patch(
            path, json={"revision": state["revision"], "upsert": [plain]}
        )
    ).json()
    assert len(state["tasks"]) == 3


@pytest.mark.asyncio
async def test_recurrence_is_kept_when_the_client_omits_it(api):
    client, _ = api
    path = "/api/plugins/todo/workspace/private"
    task = {
        "id": str(uuid4()),
        "title": "Daily",
        "recurrence": {"frequency": "daily"},
    }
    state = (await client.patch(path, json={"revision": 0, "upsert": [task]})).json()
    renamed = {"id": task["id"], "title": "Daily review"}
    state = (
        await client.patch(
            path, json={"revision": state["revision"], "upsert": [renamed]}
        )
    ).json()
    assert state["tasks"][0]["recurrence"] == {"frequency": "daily", "weekdays": []}
