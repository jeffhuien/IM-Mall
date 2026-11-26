"""查找用户与修改昵称（docs/design/P1-03 2.2、2.7 节）。"""

import logging
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import PageData
from app.core.storage import Storage
from app.modules.files.models import File, FilePurpose
from app.modules.files.service import mark_attached, prepare_attach
from app.modules.friends.service import relations_with
from app.modules.integrations.mksaas.service import mark_dirty
from app.modules.users.models import User, UserStatus
from app.modules.users.schemas import UpdateProfileRequest, UserSearchResult

logger = logging.getLogger("im_mall.users")


async def search_users(
    db: AsyncSession, me: UUID, keyword: str, page: int, page_size: int
) -> PageData[UserSearchResult]:
    """用户名精确匹配或昵称模糊匹配，排除自己和已停用用户；keyword 已去除首尾空白。

    昵称匹配按库的 utf8mb4_0900_ai_ci 排序规则，不区分大小写和重音；%、_ 按字面匹配。
    LIKE '%…%' 用不上索引，是全表扫描，P1 的用户量可以接受（方案第 10 节）。
    """
    username = keyword.lower()
    conditions = (
        or_(User.username == username, User.display_name.contains(keyword, autoescape=True)),
        User.id != me,
        User.status == UserStatus.ACTIVE,
        # AI 助手从固定入口打开，不出现在搜索结果里（P3-06 第 2 节）。
        User.is_bot.is_(False),
    )
    # 用户名精确命中排第一，“按用户名找某人”不会被同名昵称淹没。
    rank = case(
        (User.username == username, 0),
        (User.display_name == keyword, 1),
        (User.display_name.startswith(keyword, autoescape=True), 2),
        else_=3,
    )
    total = await db.scalar(select(func.count()).select_from(User).where(*conditions)) or 0
    users = (
        await db.scalars(
            select(User)
            .where(*conditions)
            .order_by(rank, User.display_name, User.id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()
    relations = await relations_with(db, me, [user.id for user in users])
    rows = [
        UserSearchResult(
            id=user.id,
            username=user.username,
            display_name=user.display_name,
            avatar_file_id=user.avatar_file_id,
            relation=relations[user.id][0],
            pending_request_id=relations[user.id][1],
        )
        for user in users
    ]
    return PageData(rows=rows, page=page, page_size=page_size, total=total)


async def update_display_name(
    db: AsyncSession, user: User, display_name: str, settings: Settings
) -> User:
    """只改昵称，见 update_profile。"""
    return await update_profile(
        db, user, UpdateProfileRequest(display_name=display_name), settings, None
    )


def _invalid(field: str, msg: str) -> AppError:
    return AppError(ErrorCode.VALIDATION_FAILED, data={"fields": [{"field": field, "msg": msg}]})


async def update_profile(
    db: AsyncSession,
    user: User,
    body: UpdateProfileRequest,
    settings: Settings,
    storage: Storage | None,
) -> User:
    """修改昵称和/或头像，只处理请求里出现的字段，同一事务提交。

    昵称可以重名；开启商城同步时在同一事务登记待同步，商城里的展示名随后由后台任务更新。
    头像不同步到商城（ADR-008 的同步字段不变）。好友列表、查找结果等都实时读取 users 表，
    昵称、头像的变化都不主动推送。

    头像（docs/design/P2-01 4.2 节）：核对上传的对象并复制到 avatars/，文件标为 attached，
    提交后删除临时对象和旧头像；avatarFileId 为 null 时删除头像。
    """
    fields = body.model_fields_set
    if not fields & {"display_name", "avatar_file_id"}:
        raise _invalid("displayName", "请提供要修改的昵称或头像")
    if "display_name" in fields and body.display_name is None:
        raise _invalid("displayName", "昵称不能为空")
    now = datetime.now(UTC)

    # 先访问 MinIO（核对并复制），再修改数据库：不在事务里等待网络。
    new_avatar: File | None = None
    change_avatar = "avatar_file_id" in fields and body.avatar_file_id != user.avatar_file_id
    if change_avatar and body.avatar_file_id is not None:
        if storage is None:
            raise AppError(ErrorCode.SERVICE_UNAVAILABLE, "文件存储未开启")
        new_avatar = await prepare_attach(
            db, storage, user.id, body.avatar_file_id, FilePurpose.AVATAR, None
        )

    old_avatar_id = user.avatar_file_id
    if body.display_name is not None:
        user.display_name = body.display_name
        if settings.mall_sync_enabled:
            await mark_dirty(db, [user.id], now)
    if change_avatar:
        if new_avatar is not None and not await mark_attached(db, new_avatar, now):
            await db.rollback()
            raise AppError(ErrorCode.NOT_FOUND, "文件不存在")
        user.avatar_file_id = body.avatar_file_id
    await db.commit()

    # 不记录昵称内容。
    logger.info(
        "user_profile_updated user_id=%s display_name=%s avatar=%s",
        user.id,
        "changed" if body.display_name is not None else "unchanged",
        ("set" if body.avatar_file_id else "removed") if change_avatar else "unchanged",
    )
    if change_avatar and storage is not None:
        # 已复制或已不再使用：删除失败只记日志，临时对象另有生命周期规则兜底。
        if new_avatar is not None:
            await storage.remove_quietly(new_avatar.tmp_key)
        if old_avatar_id is not None:
            await storage.remove_quietly(f"avatars/{old_avatar_id}")
    return user
