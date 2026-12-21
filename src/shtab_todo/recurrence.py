"""Recurring tasks: completing one creates its next occurrence."""

from datetime import date, datetime, timedelta

from uuid6 import uuid7

from shtab_todo.schemas import Recurrence, TaskData

ONE_DAY = timedelta(days=1)


def next_date(rule: Recurrence, after: date) -> date:
    """The first day after `after` that the rule repeats on."""
    day = after + ONE_DAY
    while rule.frequency == "weekly" and day.weekday() not in rule.weekdays:
        day += ONE_DAY
    return day


def first_date(rule: Recurrence, today: date) -> date:
    """The first day from `today` on that the rule repeats on."""
    return next_date(rule, today - ONE_DAY)


def next_occurrence(task: TaskData, now: datetime) -> TaskData:
    """A fresh copy of a completed recurring task, due on the next matching day.

    An overdue task skips the missed days: the next one is due today or later.
    """
    rule = task.recurrence
    if not rule:
        raise ValueError("The task does not repeat")
    today = now.date()
    due = next_date(rule, max(task.due_date or today, today - ONE_DAY))
    due_at = (
        task.due_at + (due - task.due_date) if task.due_at and task.due_date else None
    )
    return task.model_copy(
        update={
            "id": uuid7(),
            "status": "new",
            "checklist": [
                item.model_copy(update={"done": False}) for item in task.checklist
            ],
            "completed_at": None,
            "history": [],
            "planned_date": None,
            "due_date": due,
            "due_at": due_at,
            "series_id": task.series_id or task.id,
            "created_at": now,
            "updated_at": now,
        }
    )
