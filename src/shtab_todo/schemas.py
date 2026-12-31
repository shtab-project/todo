"""Schemas of the Todo API."""

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from shtab_todo.constants import DIRECTION_NAME_MAX_LENGTH

Scope = Literal["private", "shared"]
Status = Literal["new", "in_progress", "done"]
Priority = Literal["critical", "normal", "light"]
Frequency = Literal["daily", "weekly"]
Weekday = Annotated[int, Field(ge=0, le=6)]


class DirectionData(BaseModel):
    id: UUID
    name: str
    color: str


class NewDirection(BaseModel):
    name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=DIRECTION_NAME_MAX_LENGTH
        ),
    ]


class Assignee(BaseModel):
    id: UUID
    name: str
    username: str


class ChecklistItem(BaseModel):
    id: UUID
    text: str = Field(min_length=1, max_length=500)
    done: bool = False

    @field_validator("text")
    @classmethod
    def trim_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A checklist item cannot be blank")
        return value.strip()


class Recurrence(BaseModel):
    """Repeat every day, or weekly on `weekdays` (0 is Monday)."""

    frequency: Frequency
    weekdays: list[Weekday] = Field(default_factory=list, max_length=7)

    @model_validator(mode="after")
    def check_weekdays(self) -> "Recurrence":
        if self.frequency == "daily":
            self.weekdays = []
        elif not self.weekdays:
            raise ValueError("A weekly recurrence needs at least one weekday")
        self.weekdays = sorted(set(self.weekdays))
        return self


class TaskEvent(BaseModel):
    action: Literal["completed", "reopened", "planned"]
    at: AwareDatetime
    actor_id: UUID
    planned_date: date | None = None
    previous_date: date | None = None


class TaskData(BaseModel):
    completed_at: AwareDatetime | None = None
    history: list[TaskEvent] = Field(default_factory=list)
    id: UUID
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=100000)
    status: Status = "new"
    priority: Priority = "normal"
    # Empty for general tasks.
    direction_id: UUID | None = None
    assignee_id: UUID | None = None
    checklist: list[ChecklistItem] = Field(default_factory=list, max_length=200)
    planned_date: date | None = None
    due_date: date | None = None
    due_at: AwareDatetime | None = None
    recurrence: Recurrence | None = None
    # Shared by every occurrence of a recurring task.
    series_id: UUID | None = None
    author_id: UUID | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None

    @field_validator("checklist")
    @classmethod
    def unique_items(cls, value: list[ChecklistItem]) -> list[ChecklistItem]:
        if len({item.id for item in value}) != len(value):
            raise ValueError("Duplicate checklist items")
        return value

    @field_validator("title")
    @classmethod
    def trim_title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("The title cannot be blank")
        return value.strip()


class TaskSummary(BaseModel):
    """A task without its description and checklist, for search results."""

    completed_at: AwareDatetime | None = None

    id: UUID
    title: str
    status: Status = "new"
    priority: Priority = "normal"
    direction_id: UUID | None = None
    assignee_id: UUID | None = None
    planned_date: date | None = None
    due_date: date | None = None
    recurrence: Recurrence | None = None


@dataclass(frozen=True)
class Health:
    plugin: str
    status: str = "ok"


@dataclass(frozen=True)
class WorkspaceSnapshot:
    """A workspace as the client sees it: its revision and all of its tasks."""

    revision: int = 0
    tasks: list[TaskData] = field(default_factory=list)


class Changes(BaseModel):
    revision: int = Field(ge=0)
    upsert: list[TaskData] = Field(default_factory=list, max_length=5000)
    delete: list[UUID] = Field(default_factory=list, max_length=5000)


class Legacy(BaseModel):
    tasks: list[TaskData] = Field(max_length=5000)
