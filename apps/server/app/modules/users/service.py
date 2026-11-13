"""查找用户与修改昵称（docs/design/P1-03 2.2、2.7 节）。"""

import logging
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.responses import PageData
from app.modules.friends.service import relations_with
from app.modules.integrations.mksaas.service import mark_dirty
from app.modules.users.models import User, UserStatus
from app.modules.users.schemas import UserSearchResult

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
            relation=relations[user.id][0],
            pending_request_id=relations[user.id][1],
        )
        for user in users
    ]
    return PageData(rows=rows, page=page, page_size=page_size, total=total)


async def update_display_name(
    db: AsyncSession, user: User, display_name: str, settings: Settings
) -> User:
    """可以重名；好友列表、查找结果等都实时读取 users 表，P1 不主动推送昵称变化。

    开启商城同步时在同一事务登记待同步，商城里的展示名随后由后台任务更新。
    """
    user.display_name = display_name
    if settings.mall_sync_enabled:
        await mark_dirty(db, [user.id], datetime.now(UTC))
    await db.commit()
    # 不记录昵称内容。
    logger.info("user_display_name_updated user_id=%s", user.id)
    return user
