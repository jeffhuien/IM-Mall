import logging
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.pagination import CursorParams, paginate_cursor
from app.core.responses import ApiResponse, CursorData
from app.core.utils import now
from app.db.ids import new_id
from app.modules.conversations.models import ConversationMember
from app.modules.favorites.models import Favorite, FavoriteTag
from app.modules.favorites.schemas import CreateFavorite, FavoriteOut, FavoriteTagOut, ReqFavorite
from app.modules.messages.models import Message
from app.modules.users.models import User

logger = logging.getLogger("im_mall.favorites")

MAX_TAGS_PER_USER = 100


async def get_favorites():
    return ApiResponse.ok()


# ---- 标签 ----


async def create_tag(db: AsyncSession, user_id: UUID, name: str = "") -> FavoriteTag:
    """新建标签。同名（不区分大小写）返回 409；每人最多 MAX_TAGS_PER_USER 个。"""
    # 锁住自己的 users 行，同一用户的并发新建排队执行，数量上限才不会被并发突破。
    await db.execute(select(User.id).where(User.id == user_id).with_for_update())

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


### 收藏表


async def add_favorite(db: AsyncSession, user_id: UUID, body: CreateFavorite) -> FavoriteOut:
    """添加收藏"""

    is_exist = await db.scalar(
        select(func.count())
        .select_from(Favorite)
        .where(Favorite.user_id == user_id, Favorite.message_id == body.message_id)
    )
    if is_exist:
        raise AppError(ErrorCode.CONFLICT, "收藏已存在")

    msgSql = select(Message).where(Message.id == body.message_id)
    mgs = await db.execute(msgSql)
    msg = mgs.scalar_one_or_none()
    if msg is None:
        raise AppError(ErrorCode.NOT_FOUND, "消息不存在")

    conversation_id = msg.conversation_id

    my_conversation_sql = (
        # 在会话成员表中查询当前用户是否在该会话中 ，可以收藏同会话中别人的消息
        select(func.count())
        .select_from(ConversationMember)
        .where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == user_id,
        )
    )
    my_conversation_count = await db.scalar(my_conversation_sql)
    if my_conversation_count == 0:
        # 不是会话成员时与消息不存在返回同样的 404，不暴露消息是否存在（F01 PRD 第 2 节）。
        raise AppError(ErrorCode.NOT_FOUND, "消息不存在")

    favorite = Favorite(
        id=new_id(),
        user_id=user_id,
        message_id=body.message_id,
        title=body.title,
        favorite_tag_id=body.tag_id,
        value=msg.content,
        type=msg.type,
        snapshot="",
        create_at=now(),
    )

    db.add(favorite)
    await db.commit()
    return FavoriteOut.model_validate(favorite)


async def list_favorites(
    db: AsyncSession, user_id: UUID, body: ReqFavorite, page: CursorParams
) -> CursorData[FavoriteOut]:
    """查询当前用户的收藏列表，按创建时间倒序，游标分页。"""
    sql = select(Favorite).where(Favorite.user_id == user_id)

    if body.tag_id is not None:
        sql = sql.where(Favorite.favorite_tag_id == body.tag_id)
    if body.title is not None:
        sql = sql.where(Favorite.title.ilike(f"%{body.title}%"))
    if body.created_start is not None:
        sql = sql.where(Favorite.create_at >= body.created_start)
    if body.created_end is not None:
        sql = sql.where(Favorite.create_at <= body.created_end)

    # 排序由 paginate_cursor 按 keys 倒序加上，这里不要再 order_by。
    return await paginate_cursor(
        db,
        sql,
        page,
        keys=[Favorite.create_at, Favorite.id],
        out=FavoriteOut.model_validate,
    )
