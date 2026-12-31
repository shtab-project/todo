"""Directions split a workspace's tasks by topic, such as Python."""

from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from shtab_core.dependencies import CurrentUser
from shtab_todo.dependencies import ReadSession, WriteSession
from shtab_todo.models import Direction
from shtab_todo.schemas import DirectionData, NewDirection, Scope
from shtab_todo.workspace import lock_workspace, workspace_key

router = APIRouter(prefix="/api/plugins/todo", tags=["todo"])
MAX_DIRECTIONS = 20
# What the interface calls tasks without a direction.
GENERAL = "Общее"
COLORS = ("#7f77dd", "#d4537e", "#378add", "#ba7517", "#639922", "#d85a30")


async def list_directions(session: AsyncSession, key: str) -> list[DirectionData]:
    rows = await session.scalars(
        select(Direction).where(Direction.workspace_key == key).order_by(Direction.id)
    )
    return [DirectionData.model_validate(row, from_attributes=True) for row in rows]


@router.get("/directions/{scope}", response_model=list[DirectionData])
async def read_directions(scope: Scope, user: CurrentUser, session: ReadSession):
    return await list_directions(session, workspace_key(user.id, scope))


@router.post("/directions/{scope}", response_model=DirectionData, status_code=201)
async def create_direction(
    scope: Scope, new: NewDirection, user: CurrentUser, session: WriteSession
):
    if scope == "shared" and not (user.is_admin or user.is_trusted):
        raise HTTPException(
            403, "Only an admin or a trusted user can add a shared direction"
        )

    # The lock keeps two requests from adding the same name.
    key = (await lock_workspace(session, workspace_key(user.id, scope))).key
    existing = await list_directions(session, key)
    taken = {GENERAL.casefold(), *(item.name.casefold() for item in existing)}
    if new.name.casefold() in taken:
        raise HTTPException(409, "This direction already exists")
    if len(existing) >= MAX_DIRECTIONS:
        raise HTTPException(422, "Too many directions")

    direction = Direction(
        workspace_key=key, name=new.name, color=COLORS[len(existing) % len(COLORS)]
    )
    session.add(direction)
    await session.flush()
    return DirectionData.model_validate(direction, from_attributes=True)
