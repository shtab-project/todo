"""Verify attachment access and cleanup through the Todo API."""

from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image


def png_image() -> bytes:
    output = BytesIO()
    Image.new("RGB", (4, 4), "red").save(output, "PNG")
    return output.getvalue()


@pytest.mark.asyncio
async def test_private_image_upload_and_task_deletion(api):
    client, user = api
    workspace = "/api/plugins/todo/workspace/private"
    task = {"id": str(uuid4()), "title": "Photos"}
    created = await client.patch(workspace, json={"revision": 0, "upsert": [task]})
    assert created.status_code == 200
    images = f"{workspace}/tasks/{task['id']}/images"
    image_id = str(uuid4())
    path = f"{images}/{image_id}"
    assert (await client.put(path, content=b"Not an image")).status_code == 415
    image = png_image()
    expected = {"id": image_id, "name": "Photo.png"}
    for _ in range(2):
        uploaded = await client.put(
            path, content=image, headers={"X-Todo-Image-Name": "Photo.png"}
        )
        assert uploaded.json() == expected
    assert (await client.get(images)).json() == [expected]
    loaded = await client.get(path)
    assert loaded.content == image
    assert loaded.headers["content-type"] == "image/png"

    owner = user.id
    user.id = uuid4()
    assert (await client.get(path)).status_code == 404
    user.id = owner

    removed = await client.patch(
        workspace, json={"revision": created.json()["revision"], "delete": [task["id"]]}
    )
    assert removed.status_code == 200
    assert (await client.get(path)).status_code == 404


@pytest.mark.asyncio
async def test_shared_images_follow_task_write_permissions(api):
    client, user = api
    workspace = "/api/plugins/todo/workspace/shared"
    task = {"id": str(uuid4()), "title": "Shared photo"}
    assert (
        await client.patch(workspace, json={"revision": 0, "upsert": [task]})
    ).status_code == 200
    path = f"{workspace}/tasks/{task['id']}/images/{uuid4()}"
    image = png_image()
    assert (await client.put(path, content=image)).status_code == 200
    owner = user.id
    user.id = uuid4()
    assert (await client.get(path)).content == image
    assert (await client.put(path, content=image)).status_code == 403
    assert (await client.delete(path)).status_code == 403
    user.id = owner
    assert (await client.delete(path)).status_code == 204
    assert (await client.get(path)).status_code == 404
