"""Authenticated image attachments for private and shared tasks."""

from dataclasses import dataclass
from io import BytesIO
from urllib.parse import unquote
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from PIL import Image
from shtab_core.dependencies import CurrentUser
from shtab_core.models import User
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shtab_todo.dependencies import ReadSession, WriteSession
from shtab_todo.models import TaskImage, Workspace
from shtab_todo.schemas import Scope
from shtab_todo.workspace import can_manage, lock_workspace, snapshot, workspace_key

router = APIRouter(
    prefix="/api/plugins/todo/workspace/{scope}/tasks/{task_id}/images", tags=["todo"]
)
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGES = 8
IMAGE_TYPES = {
    "PNG": "image/png",
    "JPEG": "image/jpeg",
    "WEBP": "image/webp",
    "GIF": "image/gif",
}


@dataclass(frozen=True)
class ImageInfo:
    id: UUID
    name: str


def validated_media_type(content: bytes) -> str:
    try:
        with Image.open(BytesIO(content), formats=list(IMAGE_TYPES)) as image:
            media_type = IMAGE_TYPES[image.format or ""]
            if image.width * image.height > 32_000_000:
                raise HTTPException(422, "Image dimensions are too large")
            image.verify()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise HTTPException(415, "Choose a valid PNG, JPEG, WebP or GIF") from error
    return media_type


async def read_content(request: Request) -> bytes:
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "Images must be at most 5 MiB")
        data.extend(chunk)
    return bytes(data)


def require_task(
    row: Workspace | None, task_id: UUID, user: User, *, write: bool = False
) -> None:
    task = next((task for task in snapshot(row).tasks if task.id == task_id), None)
    if not task:
        raise HTTPException(404, "Task not found")
    if write and not can_manage(user, task):
        raise HTTPException(403, "You cannot change images on this task")


async def find_image(
    session: AsyncSession, key: str, task_id: UUID, image_id: UUID
) -> TaskImage | None:
    return await session.get(TaskImage, (key, task_id, image_id))


@router.get("", response_model=list[ImageInfo])
async def list_images(
    scope: Scope, task_id: UUID, user: CurrentUser, session: ReadSession
):
    key = workspace_key(user.id, scope)
    require_task(await session.get(Workspace, key), task_id, user)
    images = await session.execute(
        select(TaskImage.id, TaskImage.name)
        .where(TaskImage.workspace_key == key, TaskImage.task_id == task_id)
        .order_by(TaskImage.id)
    )
    return [ImageInfo(image_id, name) for image_id, name in images]


@router.put("/{image_id}", response_model=ImageInfo)
async def add_image(
    scope: Scope,
    task_id: UUID,
    image_id: UUID,
    request: Request,
    user: CurrentUser,
    session: WriteSession,
):
    content = await read_content(request)
    media_type = await run_in_threadpool(validated_media_type, content)
    key = workspace_key(user.id, scope)
    require_task(await lock_workspace(session, key), task_id, user, write=True)
    existing = await find_image(session, key, task_id, image_id)
    if existing:
        return ImageInfo(existing.id, existing.name)
    count = await session.scalar(
        select(func.count())
        .select_from(TaskImage)
        .where(TaskImage.workspace_key == key, TaskImage.task_id == task_id)
    )
    if count and count >= MAX_IMAGES:
        raise HTTPException(422, "A task can have at most 8 images")
    original = unquote(request.headers.get("x-todo-image-name", ""))
    name = "".join(char for char in original if char.isprintable()).strip()[:200]
    name = name or "Image"
    session.add(
        TaskImage(
            workspace_key=key,
            task_id=task_id,
            id=image_id,
            name=name,
            media_type=media_type,
            content=content,
        )
    )
    return ImageInfo(image_id, name)


@router.get("/{image_id}", response_class=Response)
async def read_image(
    scope: Scope, task_id: UUID, image_id: UUID, user: CurrentUser, session: ReadSession
):
    key = workspace_key(user.id, scope)
    image = await find_image(session, key, task_id, image_id)
    if not image:
        raise HTTPException(404, "Image not found")
    return Response(
        content=image.content,
        media_type=image.media_type,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/{image_id}", status_code=204)
async def remove_image(
    scope: Scope,
    task_id: UUID,
    image_id: UUID,
    user: CurrentUser,
    session: WriteSession,
) -> None:
    key = workspace_key(user.id, scope)
    require_task(await lock_workspace(session, key), task_id, user, write=True)
    if image := await find_image(session, key, task_id, image_id):
        await session.delete(image)
