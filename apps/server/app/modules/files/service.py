"""文件：申请上传、使用时核对并复制对象、签发下载地址（docs/design/P2-01 第 4、5 节）。

申请上传只登记文件并签发直传 MinIO 的表单，文件内容不经过 API，对象此时在 tmp/{fileId}。
发消息或设置头像时才核对对象并复制到正式路径；从未被引用的上传由 MinIO 生命周期规则删除。
"""

import logging
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import exists, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.rate_limit import SlidingWindowLimiter
from app.core.storage import Storage, upload_expiry
from app.db.ids import new_id
from app.modules.ai.bot import is_ai_assistant
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.conversations.service import member_ids, require_member
from app.modules.files.models import File, FilePurpose, FileStatus, ThumbnailStatus
from app.modules.files.schemas import (
    CreateUploadRequest,
    CreateUploadResponse,
    FileOut,
    FileUrl,
    UploadForm,
)
from app.modules.friends.service import are_friends
from app.modules.messages.models import Message
from app.modules.users.models import User

logger = logging.getLogger("im_mall.files")

MB = 1024 * 1024
MAX_SIZE = {
    FilePurpose.IMAGE: 10 * MB,
    FilePurpose.FILE: 20 * MB,
    FilePurpose.AVATAR: 2 * MB,
}
# 只允许位图：SVG 能内嵌脚本，与主站同源时就是 XSS（方案第 6 节）。
IMAGE_TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})
AVATAR_TYPES = IMAGE_TYPES - {"image/gif"}
# 文件消息一律按二进制流存储并以附件方式下载，浏览器不会把它当网页执行。
OCTET_STREAM = "application/octet-stream"
# 上传凭证有效期：足够上传 20 MB；过期前上传失败可以用同一表单重试。
UPLOAD_TTL = timedelta(minutes=10)
# 申请频率：每个用户 60 秒内最多 20 次，在访问数据库之前检查。
UPLOAD_RATE_KEY_PREFIX = "im:files:upload_rl:"
UPLOAD_LIMIT = 20
UPLOAD_WINDOW_SECONDS = 60


def _invalid(field: str, msg: str) -> AppError:
    """与参数校验失败相同的结构（接口规范 5.3 节），错误标在对应字段上。"""
    return AppError(ErrorCode.VALIDATION_FAILED, data={"fields": [{"field": field, "msg": msg}]})


def _content_type(body: CreateUploadRequest) -> str:
    if body.purpose == FilePurpose.FILE:
        return OCTET_STREAM
    if body.purpose == FilePurpose.AVATAR:
        if body.content_type not in AVATAR_TYPES:
            raise _invalid("contentType", "头像只支持 JPEG、PNG、WebP 图片")
    elif body.content_type not in IMAGE_TYPES:
        raise _invalid("contentType", "只支持 JPEG、PNG、WebP、GIF 图片")
    return body.content_type


def _check_body(body: CreateUploadRequest) -> str:
    """只依赖请求本身的规则，返回存储时使用的 Content-Type。"""
    if body.purpose == FilePurpose.AVATAR:
        if body.conversation_id is not None:
            raise _invalid("conversationId", "头像不属于任何会话")
    elif body.conversation_id is None:
        raise _invalid("conversationId", "请指定会话")
    content_type = _content_type(body)
    limit = MAX_SIZE[body.purpose]
    if body.size > limit:
        raise _invalid("size", f"文件不能超过 {limit // MB} MB")
    return content_type


async def _check_rate(limiter: SlidingWindowLimiter, user_id: UUID) -> None:
    """Redis 不可用时放行（Redis 使用规范第 4 节）。"""
    wait = await limiter.hit_or_skip(
        UPLOAD_RATE_KEY_PREFIX, user_id, UPLOAD_LIMIT, UPLOAD_WINDOW_SECONDS
    )
    if wait is None:
        return
    logger.info("upload_rejected user_id=%s reason=rate_limited", user_id)
    raise AppError(
        ErrorCode.TOO_MANY_REQUESTS,
        "上传过于频繁，请稍后再试",
        data={"retryAfter": wait},
        headers={"Retry-After": str(wait)},
    )


async def _require_can_send(db: AsyncSession, user_id: UUID, conversation_id: UUID) -> None:
    """与 message.send 相同的发言条件：是成员；私聊时双方仍是好友（P1-04 2.4 节）；
    群聊时没有被禁言（P2-03 2.3 节）。

    这里只是提前拒绝，不加锁；真正发消息时 message.send 会在锁内再判断一次。
    """
    members = await member_ids(db, conversation_id)
    if user_id not in members:
        # 不区分“不存在”和“不是成员”，不暴露别人的会话是否存在。
        logger.info(
            "upload_rejected user_id=%s conversation_id=%s reason=not_member",
            user_id,
            conversation_id,
        )
        raise AppError(ErrorCode.NOT_FOUND, "会话不存在")
    kind = await db.scalar(select(Conversation.type).where(Conversation.id == conversation_id))
    if kind == ConversationType.GROUP and await db.scalar(
        select(ConversationMember.muted).where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == user_id,
        )
    ):
        logger.info(
            "upload_rejected user_id=%s conversation_id=%s reason=muted", user_id, conversation_id
        )
        raise AppError(ErrorCode.FORBIDDEN, "你已被禁言")
    if kind == ConversationType.DIRECT:
        peer_id = next(uid for uid in members if uid != user_id)
        # 与 AI 助手的私聊不需要是好友；图片和文件可以发，但它只回复文字（P3-06 第 3 节）。
        if not is_ai_assistant(peer_id) and not await are_friends(db, user_id, peer_id):
            logger.info(
                "upload_rejected user_id=%s conversation_id=%s reason=not_friends",
                user_id,
                conversation_id,
            )
            raise AppError(ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息")


async def create_upload(
    db: AsyncSession,
    limiter: SlidingWindowLimiter,
    storage: Storage,
    user: User,
    body: CreateUploadRequest,
    now: datetime,
) -> CreateUploadResponse:
    content_type = _check_body(body)
    await _check_rate(limiter, user.id)
    if body.conversation_id is not None:
        await _require_can_send(db, user.id, body.conversation_id)

    file = File(
        id=new_id(),
        owner_id=user.id,
        purpose=body.purpose,
        conversation_id=body.conversation_id,
        file_name=body.file_name,
        content_type=content_type,
        size=body.size,
        created_at=now,
    )
    db.add(file)
    await db.commit()

    # 签名限定了大小必须等于声明的大小；使用时仍会 stat 核对（方案 4.1 节）。
    form = storage.presign_put(
        file.tmp_key, content_type, body.size, now, upload_expiry(now, UPLOAD_TTL)
    )
    # 不记录文件名、预签名表单（日志规范：用户输入与临时凭证不入日志）。
    logger.info(
        "upload_issued file_id=%s purpose=%s size=%s conversation_id=%s",
        file.id,
        body.purpose,
        body.size,
        body.conversation_id,
    )
    return CreateUploadResponse(
        file_id=file.id,
        upload=UploadForm(url=form.url, headers=form.headers),
        expires_at=form.expires_at,
    )


# ---- 使用文件（发消息、设置头像） ----

# 图片的文件头：核对上传内容确实是声明的格式，防止把 HTML 等内容当图片存进来（方案第 6 节）。
_IMAGE_SIGNATURES = {
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/gif": (b"GIF87a", b"GIF89a"),
}


def _looks_like(content_type: str, head: bytes) -> bool:
    if content_type == "image/webp":
        return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    return head.startswith(_IMAGE_SIGNATURES.get(content_type, ()))


def _not_uploaded(file: File, reason: str) -> AppError:
    logger.info("file_attach_rejected file_id=%s reason=%s", file.id, reason)
    return AppError(ErrorCode.FILE_NOT_UPLOADED)


async def prepare_attach(
    db: AsyncSession,
    storage: Storage,
    owner_id: UUID,
    file_id: UUID,
    purpose: FilePurpose,
    conversation_id: UUID | None,
) -> File:
    """核对待引用的文件并复制到正式路径，返回仍为 pending 的 File，由调用方在事务里标记 attached。

    访问 MinIO 有网络等待，调用方要在获取行锁之前调用。复制可以重复执行（覆盖同名对象），
    事务失败后重试不会出错；复制成功而事务失败时，正式对象会留下，但不会被引用。
    """
    file = await db.scalar(
        select(File).where(
            File.id == file_id,
            File.owner_id == owner_id,
            File.purpose == purpose,
            File.status == FileStatus.PENDING,
        )
    )
    # 不存在、不是自己的、用途不符、已被使用、会话不一致都返回 404，不区分原因。
    if file is None or file.conversation_id != conversation_id:
        logger.info("file_attach_rejected file_id=%s reason=not_found", file_id)
        raise AppError(ErrorCode.NOT_FOUND, "文件不存在")

    info = await storage.stat(file.tmp_key)
    if info is None:
        raise _not_uploaded(file, "missing")
    if info.size != file.size:
        raise _not_uploaded(file, "size_mismatch")
    if purpose != FilePurpose.FILE and not _looks_like(
        file.content_type, await storage.read_head(file.tmp_key)
    ):
        raise _not_uploaded(file, "format_mismatch")
    await storage.copy(file.tmp_key, file.object_key)
    return file


async def mark_attached(
    db: AsyncSession,
    file: File,
    now: datetime,
    *,
    width: int | None = None,
    height: int | None = None,
) -> bool:
    """在调用方的事务里把文件标为 attached。返回 False 表示它已被并发的另一次使用抢先。"""
    result = await db.execute(
        update(File)
        .where(File.id == file.id, File.status == FileStatus.PENDING)
        .values(status=FileStatus.ATTACHED, attached_at=now, width=width, height=height)
        .execution_options(synchronize_session=False)
    )
    file.status, file.attached_at, file.width, file.height = FileStatus.ATTACHED, now, width, height
    return result.rowcount == 1  # pyright: ignore[reportAttributeAccessIssue]


def file_out(file: File, storage: Storage | None, now: datetime) -> FileOut:
    """消息里的文件信息。存储未开启时 url 为 null，消息本身照常返回。"""
    thumbnail = (
        storage.presign_get(file.thumbnail_key, now)
        if storage is not None and file.thumbnail_status == ThumbnailStatus.READY
        else None
    )
    signed = (
        storage.presign_get(
            file.object_key,
            now,
            download_name=None if file.purpose == FilePurpose.IMAGE else file.file_name,
        )
        if storage is not None
        else None
    )
    return FileOut(
        id=file.id,
        name=file.file_name,
        size=file.size,
        content_type=file.content_type,
        width=file.width,
        height=file.height,
        url=signed.url if signed else None,
        url_expires_at=signed.expires_at if signed else None,
        thumbnail_url=thumbnail.url if thumbnail else None,
    )


async def get_download_url(
    db: AsyncSession, storage: Storage, user_id: UUID, file_id: UUID, now: datetime
) -> FileUrl:
    """重新获取消息文件的下载地址（5.4 节）：只给已发送的图片/文件，且当前用户是所属会话的成员。

    引用它的消息已撤回时同样返回 404000（docs/design/P2-04 2.1 节）。
    """
    file = await db.scalar(
        select(File).where(
            File.id == file_id,
            File.status == FileStatus.ATTACHED,
            File.purpose.in_((FilePurpose.IMAGE, FilePurpose.FILE)),
            exists().where(Message.file_id == File.id, Message.recalled_at.is_(None)),
        )
    )
    if file is None or file.conversation_id is None:
        raise AppError(ErrorCode.NOT_FOUND, "文件不存在")
    try:
        await require_member(db, file.conversation_id, user_id)
    except AppError as exc:
        raise AppError(ErrorCode.NOT_FOUND, "文件不存在") from exc
    out = file_out(file, storage, now)
    assert out.url is not None and out.url_expires_at is not None
    return FileUrl(url=out.url, expires_at=out.url_expires_at, thumbnail_url=out.thumbnail_url)
