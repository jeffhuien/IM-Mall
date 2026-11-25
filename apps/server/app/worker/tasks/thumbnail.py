"""图片缩略图任务（docs/design/P3-02 第 4 节）。

只处理新发送的图片消息（JPEG、PNG、WebP）：GIF 保持动图；已撤回、已处理过的跳过。
图片损坏或像素过多记为 failed，不重试；MinIO 不可用时抛出异常，由框架重试。
写对象是同名覆盖，重复执行结果相同；状态更新与“已处理”同一事务。
"""

import asyncio
import logging

from sqlalchemy import update

from app.events.types import EventType, MessageCreated
from app.modules.files.models import File, FilePurpose, FileStatus, ThumbnailStatus
from app.modules.files.service import MAX_SIZE
from app.modules.files.thumbnails import ThumbnailError, make_thumbnail
from app.modules.messages.models import Message, MessageType
from app.worker.framework import Event, TaskContext, task

logger = logging.getLogger("im_mall.worker")

# 浏览器直接显示的动图，缩成静态图会丢掉动画。
SKIPPED_TYPES = frozenset({"image/gif"})


@task(name="thumbnail", events=[EventType.MESSAGE_CREATED], prefetch=2, timeout=60)
async def make_message_thumbnail(ctx: TaskContext, event: Event[MessageCreated]) -> None:
    if event.payload.type != MessageType.IMAGE:
        return
    async with ctx.session_factory() as db:
        message = await db.get(Message, event.payload.message_id)
        if message is None or message.recalled_at is not None or message.file_id is None:
            return
        file = await db.get(File, message.file_id)
    if (
        file is None
        or file.purpose != FilePurpose.IMAGE
        or file.status != FileStatus.ATTACHED
        or file.content_type in SKIPPED_TYPES
        or file.thumbnail_status is not None
    ):
        return
    storage = ctx.storage
    if storage is None:
        logger.warning("thumbnail_skipped file_id=%s reason=storage_disabled", file.id)
        return

    original = await storage.read(file.object_key, MAX_SIZE[FilePurpose.IMAGE])
    try:
        if original is None:
            raise ThumbnailError("original_missing")
        thumbnail = await asyncio.to_thread(make_thumbnail, original)
    except ThumbnailError as exc:
        logger.info("thumbnail_failed file_id=%s reason=%s", file.id, exc)
        await _set_status(ctx, file, ThumbnailStatus.FAILED)
        return

    await storage.put(file.thumbnail_key, thumbnail.data, "image/webp")
    await _set_status(ctx, file, ThumbnailStatus.READY, thumbnail.width, thumbnail.height)
    logger.info(
        "thumbnail_created file_id=%s width=%d height=%d bytes=%d",
        file.id,
        thumbnail.width,
        thumbnail.height,
        len(thumbnail.data),
    )


async def _set_status(
    ctx: TaskContext,
    file: File,
    status: ThumbnailStatus,
    width: int | None = None,
    height: int | None = None,
) -> None:
    async with ctx.complete() as db:
        await db.execute(
            update(File)
            .where(File.id == file.id, File.thumbnail_status.is_(None))
            .values(thumbnail_status=status, thumbnail_width=width, thumbnail_height=height)
        )
