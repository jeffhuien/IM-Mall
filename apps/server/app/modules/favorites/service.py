"""收藏与标签（docs/design/F01-01）。所有查询都限定 user_id = 当前用户，别人的收藏一律按不存在处理。

日志只记 ID、类型和数量，不记标题、正文、标签名等用户内容（F01 PRD 第 4 节）。
"""

import logging
import re
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

from sqlalchemy import Select, and_, delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.pagination import CursorParams, paginate_cursor
from app.core.responses import CursorData
from app.core.storage import Storage
from app.core.utils import now
from app.db.ids import new_id
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.favorites.models import Favorite, FavoriteTag, FavoriteType
from app.modules.favorites.schemas import (
    NOTE_TITLE_MAX,
    CreateFavorite,
    CreateNote,
    FavoriteOut,
    FavoriteSummary,
    FavoriteTagOut,
    ReqFavorite,
    TagCount,
    TypeCount,
    UpdateNote,
)
from app.modules.files.models import File
from app.modules.files.service import file_out
from app.modules.messages.models import Message, MessageType
from app.modules.users.models import User

logger = logging.getLogger("im_mall.favorites")

MAX_TAGS_PER_USER = 100
MAX_FAVORITES_PER_USER = 5000
# 图片、文件收藏的容量上限：按引用文件的大小计算（F01 PRD D8）。
QUOTA_BYTES = 2 * 1024**3

RECALLED_TITLE = "原消息已撤回"
NOTE_SOURCE = "我的笔记"
TEXT_TITLE_MAX = 40
LINK_TITLE_MAX = 60
_LINK = re.compile(r"https?://\S+", re.IGNORECASE)
_LIST_MARKER = re.compile(r"^\s*(?:[-*+•]|\d+[.)、])\s*")


def _not_found(what: str = "收藏") -> AppError:
    return AppError(ErrorCode.NOT_FOUND, f"{what}不存在")


async def _lock_user(db: AsyncSession, user_id: UUID) -> None:
    """锁住自己的 users 行：同一用户的新建排队执行，数量与容量上限不会被并发突破。"""
    await db.execute(select(User.id).where(User.id == user_id).with_for_update())


async def _require_own_tag(db: AsyncSession, user_id: UUID, tag_id: UUID | None) -> None:
    if tag_id is None:
        return
    found = await db.scalar(
        select(FavoriteTag.id).where(FavoriteTag.id == tag_id, FavoriteTag.user_id == user_id)
    )
    if found is None:
        raise _not_found("标签")


def _first_line(text: str, limit: int) -> str:
    """第一个非空行，去掉开头的列表符号。"""
    line = next((part for part in text.split("\n") if part.strip()), "")
    return _LIST_MARKER.sub("", line).strip()[:limit]


def _link_title(url: str) -> str:
    """域名加路径，不抓取网页（F01 PRD D11）。"""
    parts = urlsplit(url)
    path = "" if parts.path in ("", "/") else parts.path
    return ((parts.netloc + path) or url)[:LINK_TITLE_MAX]


# ---- 标签 ----


async def create_tag(db: AsyncSession, user_id: UUID, name: str) -> FavoriteTag:
    """新建标签。同名（不区分大小写）返回 409；每人最多 MAX_TAGS_PER_USER 个。"""
    await _lock_user(db, user_id)

    count = await db.scalar(
        select(func.count()).select_from(FavoriteTag).where(FavoriteTag.user_id == user_id)
    )
    if count is not None and count >= MAX_TAGS_PER_USER:
        raise AppError(ErrorCode.CONFLICT, f"标签数量已达上限（{MAX_TAGS_PER_USER}）")

    duplicated = await db.scalar(
        select(FavoriteTag.id).where(
            FavoriteTag.user_id == user_id, func.lower(FavoriteTag.name) == name.lower()
        )
    )
    if duplicated is not None:
        raise AppError(ErrorCode.CONFLICT, "标签已存在")

    tag = FavoriteTag(id=new_id(), user_id=user_id, name=name, create_at=now())
    db.add(tag)
    try:
        await db.commit()
    except IntegrityError:
        # 正常情况下行锁已经挡住了重名；万一触发唯一约束，按 409 返回而不是 500。
        await db.rollback()
        raise AppError(ErrorCode.CONFLICT, "标签已存在") from None
    logger.info("favorite_tag_created user_id=%s tag_id=%s", user_id, tag.id)
    return tag


async def delete_tag(db: AsyncSession, user_id: UUID, tag_id: UUID) -> None:
    """删除自己的标签；用到它的收藏由外键 ON DELETE SET NULL 自动变为无标签。

    标签不存在或不是自己的，同样返回成功（DELETE 幂等，也不暴露别人的标签是否存在）。
    """
    result = await db.execute(
        delete(FavoriteTag).where(FavoriteTag.id == tag_id, FavoriteTag.user_id == user_id)
    )
    await db.commit()
    logger.info(
        "favorite_tag_deleted user_id=%s tag_id=%s existed=%s",
        user_id,
        tag_id,
        result.rowcount > 0,  # pyright: ignore[reportAttributeAccessIssue]
    )


async def list_tags(db: AsyncSession, user_id: UUID) -> list[FavoriteTagOut]:
    """当前用户的全部标签，按创建顺序。每人最多 MAX_TAGS_PER_USER 个，不分页（接口规范 4.1 节）。"""
    tags = await db.scalars(
        select(FavoriteTag).where(FavoriteTag.user_id == user_id).order_by(FavoriteTag.id)
    )
    return [FavoriteTagOut.model_validate(tag) for tag in tags]


# ---- 收藏的查询与输出 ----


def _detail_query(user_id: UUID) -> Select[Any]:
    """收藏连同标签、文件和原消息的撤回时间；笔记没有原消息，撤回时间为 NULL。"""
    return (
        select(Favorite, FavoriteTag, File, Message.recalled_at)
        .outerjoin(FavoriteTag, FavoriteTag.id == Favorite.favorite_tag_id)
        .outerjoin(File, File.id == Favorite.file_id)
        .outerjoin(Message, Message.id == Favorite.message_id)
        .where(Favorite.user_id == user_id)
    )


def _out(
    favorite: Favorite,
    tag: FavoriteTag | None,
    file: File | None,
    recalled_at: datetime | None,
    storage: Storage | None,
    at: datetime,
) -> FavoriteOut:
    """原消息已撤回：不返回标题、正文和文件地址（F01 PRD D2）。"""
    recalled = recalled_at is not None
    return FavoriteOut(
        id=favorite.id,
        type=favorite.type,
        title=RECALLED_TITLE if recalled else favorite.title,
        content=None if recalled else favorite.value,
        source=favorite.snapshot or NOTE_SOURCE,
        message_id=favorite.message_id,
        tag=FavoriteTagOut.model_validate(tag) if tag is not None else None,
        file=file_out(file, storage, at) if file is not None and not recalled else None,
        recalled=recalled,
        created_at=favorite.create_at,
        used_at=favorite.used_at,
    )


async def _load(
    db: AsyncSession, user_id: UUID, favorite_id: UUID, storage: Storage | None
) -> FavoriteOut:
    row = (await db.execute(_detail_query(user_id).where(Favorite.id == favorite_id))).first()
    if row is None:
        raise _not_found()
    return _out(row[0], row[1], row[2], row[3], storage, now())


async def get_favorite(
    db: AsyncSession, user_id: UUID, favorite_id: UUID, storage: Storage | None
) -> FavoriteOut:
    """详情；图片、文件的地址每次重新签发，只签给收藏者本人，与是否仍在会话中无关。"""
    return await _load(db, user_id, favorite_id, storage)


async def list_favorites(
    db: AsyncSession,
    user_id: UUID,
    body: ReqFavorite,
    page: CursorParams,
    storage: Storage | None,
) -> CursorData[FavoriteOut]:
    """收藏列表，游标分页；按收藏时间或最近使用时间倒序。"""
    sql = _detail_query(user_id)
    not_recalled = Message.recalled_at.is_(None)

    if body.type is not None:
        sql = sql.where(Favorite.type == body.type)
    if body.tag_id is not None:
        sql = sql.where(Favorite.favorite_tag_id == body.tag_id)
    if body.title is not None:
        sql = sql.where(not_recalled, Favorite.title.contains(body.title, autoescape=True))
    if body.q is not None:
        # 库的排序规则不区分大小写；已撤回的只按来源和标签匹配，不暴露原消息内容。
        sql = sql.where(
            or_(
                and_(
                    not_recalled,
                    or_(
                        Favorite.title.contains(body.q, autoescape=True),
                        Favorite.value.contains(body.q, autoescape=True),
                    ),
                ),
                Favorite.snapshot.contains(body.q, autoescape=True),
                FavoriteTag.name.contains(body.q, autoescape=True),
            )
        )
    if body.created_start is not None:
        sql = sql.where(Favorite.create_at >= body.created_start)
    if body.created_end is not None:
        sql = sql.where(Favorite.create_at <= body.created_end)

    at = now()
    keys = (
        [Favorite.used_at, Favorite.id]
        if body.sort == "used"
        else [Favorite.create_at, Favorite.id]
    )
    # 排序由 paginate_cursor 按 keys 倒序加上，这里不要再 order_by。
    return await paginate_cursor(
        db, sql, page, keys=keys, out=lambda row: _out(row[0], row[1], row[2], row[3], storage, at)
    )


async def _used_bytes(db: AsyncSession, user_id: UUID) -> int:
    used = await db.scalar(
        select(func.coalesce(func.sum(File.size), 0))
        .select_from(Favorite)
        .join(File, File.id == Favorite.file_id)
        .where(Favorite.user_id == user_id)
    )
    return int(used or 0)


async def summary(db: AsyncSession, user_id: UUID) -> FavoriteSummary:
    """分类数量、标签及使用数、已用容量。"""
    types = (
        await db.execute(
            select(Favorite.type, func.count())
            .where(Favorite.user_id == user_id)
            .group_by(Favorite.type)
        )
    ).all()
    tags = (
        await db.execute(
            select(FavoriteTag.id, FavoriteTag.name, func.count(Favorite.id))
            .outerjoin(Favorite, Favorite.favorite_tag_id == FavoriteTag.id)
            .where(FavoriteTag.user_id == user_id)
            .group_by(FavoriteTag.id, FavoriteTag.name)
            .order_by(FavoriteTag.id)
        )
    ).all()
    return FavoriteSummary(
        total=sum(count for _, count in types),
        types=[TypeCount(type=type_, count=count) for type_, count in types],
        tags=[TagCount(id=id_, name=name, count=count) for id_, name, count in tags],
        used_bytes=await _used_bytes(db, user_id),
        quota_bytes=QUOTA_BYTES,
        count_limit=MAX_FAVORITES_PER_USER,
    )


async def _check_count(db: AsyncSession, user_id: UUID) -> None:
    count = await db.scalar(
        select(func.count()).select_from(Favorite).where(Favorite.user_id == user_id)
    )
    if count is not None and count >= MAX_FAVORITES_PER_USER:
        raise AppError(ErrorCode.CONFLICT, f"收藏数量已达上限（{MAX_FAVORITES_PER_USER}）")


# ---- 新建 ----


async def _source_label(db: AsyncSession, message: Message) -> str:
    """群聊为“群名 · 发送者”，私聊为发送者名称；取收藏时的名称，之后改名不影响。"""
    conversation = await db.get(Conversation, message.conversation_id)
    sender = await db.scalar(select(User.display_name).where(User.id == message.sender_id)) or ""
    if conversation is not None and conversation.type == ConversationType.GROUP:
        return f"{conversation.title or '群聊'} · {sender}"
    return sender


async def add_favorite(
    db: AsyncSession, user_id: UUID, body: CreateFavorite, storage: Storage | None
) -> FavoriteOut:
    """收藏一条消息。消息不存在、已撤回或自己不是会话成员时都返回 404，不暴露消息是否存在。"""
    await _lock_user(db, user_id)

    duplicated = await db.scalar(
        select(Favorite.id).where(
            Favorite.user_id == user_id, Favorite.message_id == body.message_id
        )
    )
    if duplicated is not None:
        raise AppError(ErrorCode.CONFLICT, "已收藏")

    msg = await db.get(Message, body.message_id)
    if msg is None or msg.recalled_at is not None:
        raise _not_found("消息")
    member = await db.scalar(
        select(ConversationMember.user_id).where(
            ConversationMember.conversation_id == msg.conversation_id,
            ConversationMember.user_id == user_id,
        )
    )
    if member is None:
        raise _not_found("消息")

    await _require_own_tag(db, user_id, body.tag_id)
    await _check_count(db, user_id)

    file: File | None = None
    if msg.type == MessageType.TEXT:
        content = msg.content.strip()
        if _LINK.fullmatch(content):
            type_, title, value = FavoriteType.LINK, _link_title(content), content
        else:
            type_, title = FavoriteType.TEXT, _first_line(msg.content, TEXT_TITLE_MAX)
            value = msg.content
    elif msg.type in (MessageType.IMAGE, MessageType.FILE) and msg.file_id is not None:
        file = await db.get(File, msg.file_id)
        if file is None:
            raise _not_found("消息")
        if await _used_bytes(db, user_id) + file.size > QUOTA_BYTES:
            raise AppError(ErrorCode.CONFLICT, "收藏空间已满，删除一些收藏后再试")
        type_ = FavoriteType.IMAGE if msg.type == MessageType.IMAGE else FavoriteType.FILE
        title, value = file.file_name, ""
    else:
        # AI 助手的确认卡片等不能收藏（F01 PRD 1.2 节）。
        raise AppError(ErrorCode.CONFLICT, "这类消息不能收藏")

    at = now()
    favorite = Favorite(
        id=new_id(),
        user_id=user_id,
        message_id=msg.id,
        file_id=file.id if file is not None else None,
        title=title,
        value=value,
        snapshot=await _source_label(db, msg),
        type=type_,
        favorite_tag_id=body.tag_id,
        create_at=at,
        used_at=at,
    )
    db.add(favorite)
    try:
        await db.commit()
    except IntegrityError:
        # 正常情况下行锁已经挡住了重复收藏；唯一约束兜底。
        await db.rollback()
        raise AppError(ErrorCode.CONFLICT, "已收藏") from None
    logger.info(
        "favorite_created user_id=%s favorite_id=%s type=%s", user_id, favorite.id, type_.value
    )
    return await _load(db, user_id, favorite.id, storage)


def _note_title(title: str | None, content: str) -> str:
    return title or _first_line(content, NOTE_TITLE_MAX) or "笔记"


async def create_note(
    db: AsyncSession, user_id: UUID, body: CreateNote, storage: Storage | None
) -> FavoriteOut:
    await _lock_user(db, user_id)
    await _require_own_tag(db, user_id, body.tag_id)
    await _check_count(db, user_id)

    at = now()
    favorite = Favorite(
        id=new_id(),
        user_id=user_id,
        message_id=None,
        file_id=None,
        title=_note_title(body.title, body.content),
        value=body.content,
        snapshot="",
        type=FavoriteType.NOTE,
        favorite_tag_id=body.tag_id,
        create_at=at,
        used_at=at,
    )
    db.add(favorite)
    await db.commit()
    logger.info("favorite_note_created user_id=%s favorite_id=%s", user_id, favorite.id)
    return await _load(db, user_id, favorite.id, storage)


# ---- 修改 ----


async def update_note(
    db: AsyncSession,
    user_id: UUID,
    favorite_id: UUID,
    body: UpdateNote,
    storage: Storage | None,
) -> FavoriteOut:
    """只有笔记可以编辑内容；消息收藏只能改标签。"""
    favorite = await db.scalar(
        select(Favorite).where(Favorite.id == favorite_id, Favorite.user_id == user_id)
    )
    if favorite is None:
        raise _not_found()
    if favorite.type != FavoriteType.NOTE:
        raise AppError(ErrorCode.CONFLICT, "只有笔记可以编辑")
    favorite.title = _note_title(body.title, body.content)
    favorite.value = body.content
    favorite.used_at = now()
    await db.commit()
    logger.info("favorite_note_updated user_id=%s favorite_id=%s", user_id, favorite_id)
    return await _load(db, user_id, favorite_id, storage)


async def set_tag(db: AsyncSession, user_id: UUID, ids: list[UUID], tag_id: UUID | None) -> int:
    """覆盖这些收藏的标签（tag_id 为 None 表示清除）；不是自己的收藏忽略，返回实际修改数。"""
    await _require_own_tag(db, user_id, tag_id)
    result = await db.execute(
        update(Favorite)
        .where(Favorite.user_id == user_id, Favorite.id.in_(ids))
        .values(favorite_tag_id=tag_id)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    count = result.rowcount  # pyright: ignore[reportAttributeAccessIssue]
    logger.info("favorite_tag_set user_id=%s count=%s", user_id, count)
    return count


async def mark_used(db: AsyncSession, user_id: UUID, favorite_id: UUID) -> None:
    """记录一次使用（打开详情、复制、下载、查看原图，F01 PRD D9）；原消息已撤回时 404。"""
    row = (
        await db.execute(
            select(Favorite.id, Message.recalled_at)
            .outerjoin(Message, Message.id == Favorite.message_id)
            .where(Favorite.id == favorite_id, Favorite.user_id == user_id)
        )
    ).first()
    if row is None or row.recalled_at is not None:
        raise _not_found()
    await db.execute(
        update(Favorite)
        .where(Favorite.id == favorite_id, Favorite.user_id == user_id)
        .values(used_at=now())
        .execution_options(synchronize_session=False)
    )
    await db.commit()


# ---- 删除 ----


async def delete_favorites(db: AsyncSession, user_id: UUID, ids: list[UUID]) -> int:
    """删除收藏本身，不影响原消息和原文件；不是自己的忽略（DELETE 幂等），返回实际删除数。"""
    result = await db.execute(
        delete(Favorite)
        .where(Favorite.user_id == user_id, Favorite.id.in_(ids))
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    count = result.rowcount  # pyright: ignore[reportAttributeAccessIssue]
    logger.info("favorite_deleted user_id=%s count=%s", user_id, count)
    return count
