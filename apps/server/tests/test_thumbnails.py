"""图片缩略图（docs/design/P3-02 第 8 节）。

测试图片用 Pillow 现场生成，不提交二进制文件。需要本地 MinIO；端到端用例还需要 RabbitMQ（标记 mq）。
"""

import io
from datetime import UTC, datetime
from uuid import UUID

import pytest
from PIL import Image, ImageCms
from sqlalchemy import select, update

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.redis import create_redis
from app.core.storage import Storage
from app.db.ids import new_id
from app.events.models import OutboxEvent
from app.events.outbox import Outbox
from app.events.types import EventType, MessageCreated
from app.modules.files.models import File, ThumbnailStatus
from app.modules.files.thumbnails import ThumbnailError, make_thumbnail
from app.modules.messages import service
from app.modules.messages.models import MessageType
from app.modules.messages.recall import recall_message
from app.modules.realtime.publisher import NoopPublisher
from app.modules.users.models import User
from app.worker.framework import Event, TaskContext, WorkerDeps
from app.worker.tasks.thumbnail import make_message_thumbnail
from tests import test_file_messages as file_messages
from tests.helpers import bearer
from tests.mq import eventually
from tests.test_file_messages import BUCKET, PNG, T0, fetch, object_exists

# 复用图片消息测试的夹具（MinIO、用户、会话、上传、发送）。
storage = file_messages.storage
minio_client = file_messages.minio_client
users = file_messages.users
chats = file_messages.chats
upload = file_messages.upload
send = file_messages.send

ORIENTATION = 0x0112
GPS_INFO = 0x8825


def image_bytes(
    size: tuple[int, int], fmt: str = "PNG", mode: str = "RGB", **save_options
) -> bytes:
    out = io.BytesIO()
    color = (200, 30, 30, 128) if mode == "RGBA" else "red"
    Image.new(mode, size, color if mode != "1" else 1).save(out, fmt, **save_options)
    return out.getvalue()


def opened(data: bytes) -> Image.Image:
    image = Image.open(io.BytesIO(data))
    image.load()
    return image


# ---- 生成缩略图（纯函数） ----


def test_jpeg_is_rotated_by_exif_and_metadata_is_dropped():
    exif = Image.Exif()
    exif[ORIENTATION] = 6  # 顺时针转 90° 显示：800×400 显示为 400×800
    exif[GPS_INFO] = {1: "N", 2: (30.0, 15.0, 0.0)}
    data = image_bytes((800, 400), "JPEG", exif=exif.tobytes())

    thumb = make_thumbnail(data)

    assert (thumb.width, thumb.height) == (200, 400)
    result = opened(thumb.data)
    assert result.format == "WEBP"
    assert result.size == (200, 400)
    assert "exif" not in result.info
    assert len(result.getexif()) == 0


def test_png_keeps_transparency_and_small_images_are_not_enlarged():
    thumb = make_thumbnail(image_bytes((100, 50), mode="RGBA"))
    assert (thumb.width, thumb.height) == (100, 50)
    assert opened(thumb.data).mode == "RGBA"

    palette = Image.new("P", (900, 300))
    palette.info["transparency"] = 0
    out = io.BytesIO()
    palette.save(out, "PNG", transparency=0)
    thumb = make_thumbnail(out.getvalue())
    assert (thumb.width, thumb.height) == (400, 133)
    assert opened(thumb.data).mode == "RGBA"


def test_webp_input_and_icc_profile_are_kept():
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    thumb = make_thumbnail(image_bytes((1200, 900), "WEBP", icc_profile=icc))
    assert (thumb.width, thumb.height) == (400, 300)
    assert opened(thumb.data).info.get("icc_profile") == icc


def test_broken_or_huge_images_fail():
    with pytest.raises(ThumbnailError):
        make_thumbnail(b"not an image")
    with pytest.raises(ThumbnailError):
        make_thumbnail(PNG)  # 文件头正确，内容损坏
    with pytest.raises(ThumbnailError, match="too many pixels"):
        make_thumbnail(image_bytes((8000, 6000), mode="1"))


# ---- 写 outbox ----


async def _send_text(session_factory, sender: User, conversation_id: UUID, client_id: str, outbox):
    async with session_factory() as db:
        me = await db.get(User, sender.id)
        assert me is not None
        return await service.send_message(
            db, me, conversation_id, client_id, "hi", T0, outbox=outbox
        )


def outbox_rows(sync_db) -> list[OutboxEvent]:
    with sync_db() as db:
        return list(db.scalars(select(OutboxEvent).order_by(OutboxEvent.id)).all())


@pytest.mark.db
@pytest.mark.anyio
async def test_new_messages_write_message_created(session_factory, users, chats, sync_db):
    alice = users["alice"]
    outbox = Outbox(enabled=True)
    first = await _send_text(session_factory, alice, chats["direct"], "c1", outbox)
    await _send_text(session_factory, alice, chats["direct"], "c1", outbox)  # 重复的 clientId
    await _send_text(session_factory, alice, chats["direct"], "c2", Outbox(enabled=False))
    await _send_text(session_factory, alice, chats["direct"], "c3", None)

    rows = outbox_rows(sync_db)
    assert [r.event_type for r in rows] == ["message.created"]
    assert rows[0].payload == {
        "messageId": str(first.message.id),
        "conversationId": str(chats["direct"]),
        "senderId": str(alice.id),
        "type": "text",
    }
    assert rows[0].created_at == T0


# ---- thumbnail 任务（直接调用 handler） ----


@pytest.fixture
async def run_task(session_factory, storage):
    """直接执行 thumbnail 的 handler（不经过 RabbitMQ），返回本次的 TaskContext。"""
    redis = create_redis(get_settings())

    async def _run(message_id: UUID, kind: MessageType = MessageType.IMAGE, use_storage=True):
        deps = WorkerDeps(
            settings=get_settings(),
            session_factory=session_factory,
            redis=redis,
            realtime=NoopPublisher(),
            storage=storage if use_storage else None,
        )
        ctx = TaskContext(deps=deps, task=make_message_thumbnail, event_id=new_id())
        payload = MessageCreated(
            message_id=message_id, conversation_id=new_id(), sender_id=new_id(), type=kind
        )
        event = Event(
            id=ctx.event_id,
            type=EventType.MESSAGE_CREATED,
            occurred_at=datetime.now(UTC),
            request_id=None,
            payload=payload,
            attempt=1,
        )
        await make_message_thumbnail.handler(ctx, event)
        return ctx

    yield _run
    await redis.aclose()


def file_row(sync_db, file_id: UUID) -> File:
    with sync_db() as db:
        row = db.get(File, file_id)
        assert row is not None
        return row


@pytest.mark.db
@pytest.mark.anyio
async def test_task_creates_thumbnail_and_api_signs_it(
    client, send, upload, run_task, users, chats, sync_db, minio_client, session_factory
):
    alice, bob = users["alice"], users["bob"]
    file_id = upload(alice, chats["direct"], content=image_bytes((1600, 1200)))
    result = await send(alice, chats["direct"], file_id)
    assert result.message.file is not None and result.message.file.thumbnail_url is None

    ctx = await run_task(result.message.id)

    assert ctx.completed
    row = file_row(sync_db, file_id)
    assert row.thumbnail_status == ThumbnailStatus.READY
    assert (row.thumbnail_width, row.thumbnail_height) == (400, 300)
    thumb_key = f"messages/{chats['direct']}/{file_id}.thumb.webp"
    assert minio_client.stat_object(BUCKET, thumb_key).content_type == "image/webp"

    history = client.get(
        f"/api/v1/conversations/{chats['direct']}/messages", headers=bearer(bob)
    ).json()["data"]
    signed = history["rows"][-1]["file"]
    assert signed["thumbnailUrl"] and signed["thumbnailUrl"] != signed["url"]
    response = fetch(signed["thumbnailUrl"])
    assert response.status_code == 200
    assert opened(response.content).size == (400, 300)

    fresh = client.get(f"/api/v1/files/{file_id}/url", headers=bearer(bob)).json()["data"]
    assert fetch(fresh["thumbnailUrl"]).status_code == 200

    # 再执行一次（重复投递时的另一份副本）：已有状态，直接返回，不再处理。
    again = await run_task(result.message.id)
    assert not again.completed
    assert file_row(sync_db, file_id).thumbnail_status == ThumbnailStatus.READY

    # 撤回后拿不到缩略图。
    async with session_factory() as db:
        await recall_message(db, NoopPublisher(), alice.id, chats["direct"], result.message.id, T0)
    assert client.get(f"/api/v1/files/{file_id}/url", headers=bearer(bob)).status_code == 404
    minio_client.remove_object(BUCKET, thumb_key)
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


@pytest.mark.db
@pytest.mark.anyio
async def test_task_skips_what_needs_no_thumbnail(
    send, upload, run_task, users, chats, sync_db, minio_client, session_factory
):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"], content=image_bytes((800, 600)))
    image = await send(alice, chats["direct"], file_id)
    final_key = f"messages/{chats['direct']}/{file_id}"
    thumb_key = f"{final_key}.thumb.webp"

    # 文字消息：不读消息。
    assert not (await run_task(new_id(), MessageType.TEXT)).completed
    # worker 没开存储。
    assert not (await run_task(image.message.id, use_storage=False)).completed
    # GIF：保持动图。
    with sync_db() as db:
        db.execute(update(File).where(File.id == file_id).values(content_type="image/gif"))
        db.commit()
    assert not (await run_task(image.message.id)).completed
    with sync_db() as db:
        db.execute(update(File).where(File.id == file_id).values(content_type="image/png"))
        db.commit()
    # 已撤回。
    async with session_factory() as db:
        await recall_message(db, NoopPublisher(), alice.id, chats["direct"], image.message.id, T0)
    assert not (await run_task(image.message.id)).completed

    assert file_row(sync_db, file_id).thumbnail_status is None
    assert not object_exists(minio_client, thumb_key)
    minio_client.remove_object(BUCKET, final_key)


@pytest.mark.db
@pytest.mark.anyio
async def test_broken_image_is_marked_failed_without_retry(
    send, upload, run_task, users, chats, sync_db, minio_client
):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"])  # 文件头是 PNG，内容损坏
    result = await send(alice, chats["direct"], file_id)

    ctx = await run_task(result.message.id)

    assert ctx.completed
    row = file_row(sync_db, file_id)
    assert row.thumbnail_status == ThumbnailStatus.FAILED
    assert row.thumbnail_width is None
    assert result.message.file is not None
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


@pytest.mark.db
@pytest.mark.anyio
async def test_storage_outage_raises_for_retry(send, upload, users, chats, sync_db, minio_client):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"], content=image_bytes((800, 600)))
    result = await send(alice, chats["direct"], file_id)
    broken = Storage(get_settings().model_copy(update={"storage_endpoint": "http://127.0.0.1:1"}))

    async with _ctx_with_storage(broken) as run:
        with pytest.raises(AppError):
            await run(result.message.id)
    assert file_row(sync_db, file_id).thumbnail_status is None
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


class _ctx_with_storage:
    def __init__(self, storage: Storage):
        self.storage = storage

    async def __aenter__(self):
        from app.db.session import create_engine, create_session_factory

        self.engine = create_engine(get_settings())
        self.redis = create_redis(get_settings())
        deps = WorkerDeps(
            settings=get_settings(),
            session_factory=create_session_factory(self.engine),
            redis=self.redis,
            realtime=NoopPublisher(),
            storage=self.storage,
        )

        async def run(message_id: UUID) -> None:
            ctx = TaskContext(deps=deps, task=make_message_thumbnail, event_id=new_id())
            payload = MessageCreated(
                message_id=message_id,
                conversation_id=new_id(),
                sender_id=new_id(),
                type=MessageType.IMAGE,
            )
            await make_message_thumbnail.handler(
                ctx,
                Event(
                    id=ctx.event_id,
                    type=EventType.MESSAGE_CREATED,
                    occurred_at=datetime.now(UTC),
                    request_id=None,
                    payload=payload,
                    attempt=1,
                ),
            )

        return run

    async def __aexit__(self, *exc):
        await self.redis.aclose()
        await self.engine.dispose()


# ---- 端到端：发送 → outbox → RabbitMQ → worker ----


@pytest.mark.db
@pytest.mark.mq
@pytest.mark.anyio
async def test_end_to_end_through_the_worker(
    mq, session_factory, storage, upload, users, chats, sync_db, minio_client
):
    alice = users["alice"]
    await mq.worker([make_message_thumbnail])
    file_id = upload(alice, chats["direct"], content=image_bytes((1000, 500)))
    async with session_factory() as db:
        me = await db.get(User, alice.id)
        assert me is not None
        await service.send_message(
            db,
            me,
            chats["direct"],
            new_id().hex,
            "",
            T0,
            attachment=service.Attachment(MessageType.IMAGE, file_id, 1000, 500),
            storage=storage,
            outbox=Outbox(enabled=True),
        )

    await eventually(
        lambda: file_row(sync_db, file_id).thumbnail_status == ThumbnailStatus.READY, within=10
    )
    row = file_row(sync_db, file_id)
    assert (row.thumbnail_width, row.thumbnail_height) == (400, 200)
    key = f"messages/{chats['direct']}/{file_id}"
    minio_client.remove_object(BUCKET, f"{key}.thumb.webp")
    minio_client.remove_object(BUCKET, key)
