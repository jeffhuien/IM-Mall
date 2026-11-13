"""创建或重置演示账号，并补齐预置好友关系：`uv run python -m app.scripts.seed_demo_users`。

幂等：用户不存在就插入；已存在就重置 display_name、password_hash 和 status。
DEMO_FRIEND_PAIRS 中缺少的好友关系补齐（每对两行），已存在的跳过；不删除演示中新加的好友。
修改 DEMO_PASSWORD 后重新运行一次即可。种子数据不写进 Alembic 迁移，因为密码哈希需要在运行时计算。
开启商城同步（MALL_SYNC_ENABLED=true）时，演示账号一并登记待同步。
"""

import asyncio
from datetime import UTC, datetime
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.session import create_engine, create_session_factory
from app.modules.auth.demo import DEMO_ACCOUNTS, DEMO_FRIEND_PAIRS
from app.modules.auth.passwords import password_hash
from app.modules.friends.models import FriendRequest, FriendRequestStatus, Friendship, pending_pair
from app.modules.integrations.mksaas.service import mark_dirty
from app.modules.users.models import User, UserStatus


class SeedResult(NamedTuple):
    created: int
    updated: int
    # 本次新补齐的好友对数（每对两行）。
    friend_pairs_added: int


async def _seed_friendships(db: AsyncSession, users: dict[str, User], now: datetime) -> int:
    """在本事务已锁定（更新或插入）全部演示账号的 users 行之后调用，满足好友模块的加锁规则。"""
    ids = [user.id for user in users.values()]
    # 加锁读：本事务之前的普通查询已建立快照，看不到之后其他事务提交的好友关系。
    rows = await db.execute(
        select(Friendship.user_id, Friendship.friend_id)
        .where(Friendship.user_id.in_(ids), Friendship.friend_id.in_(ids))
        .with_for_update(read=True)
    )
    existing = {(row.user_id, row.friend_id) for row in rows}
    added = 0
    for a_name, b_name in DEMO_FRIEND_PAIRS:
        a, b = users[a_name].id, users[b_name].id
        missing = [(x, y) for x, y in ((a, b), (b, a)) if (x, y) not in existing]
        if not missing:
            continue
        db.add_all(Friendship(user_id=x, friend_id=y, created_at=now) for x, y in missing)
        # 是好友时不能同时有待处理申请（双方关系的四种取值互斥）：演示中留下的申请一并通过。
        pending = await db.scalar(
            select(FriendRequest)
            .where(FriendRequest.pending_pair == pending_pair(a, b))
            .with_for_update()
        )
        if pending is not None:
            pending.status = FriendRequestStatus.ACCEPTED
            pending.handled_at = now
        added += 1
    return added


async def seed_demo_users(
    db: AsyncSession, password: str, settings: Settings | None = None
) -> SeedResult:
    """这是命令行程序，直接计算哈希，不经过 hash_limiter。"""
    settings = settings or get_settings()
    created = updated = 0
    users: dict[str, User] = {}
    for account in DEMO_ACCOUNTS:
        hashed = password_hash.hash(password)
        user = await db.scalar(select(User).where(User.username == account.username))
        if user is None:
            user = User(
                username=account.username,
                display_name=account.display_name,
                password_hash=hashed,
                status=UserStatus.ACTIVE,
            )
            db.add(user)
            created += 1
        else:
            user.display_name = account.display_name
            user.password_hash = hashed
            user.status = UserStatus.ACTIVE
            updated += 1
        users[account.username] = user
    # 写入 users 行即持有它们的行锁，之后再修改好友关系。
    await db.flush()
    now = datetime.now(UTC)
    if settings.mall_sync_enabled:
        # 重置密码、恢复状态后同步一次，商城里的展示名和停用状态跟着主站走。
        await mark_dirty(db, [user.id for user in users.values()], now)
    friend_pairs_added = await _seed_friendships(db, users, now)
    await db.commit()
    return SeedResult(created, updated, friend_pairs_added)


async def _main() -> None:
    settings = get_settings()
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            result = await seed_demo_users(db, settings.demo_password, settings)
    finally:
        await engine.dispose()
    print(
        f"demo users seeded: created={result.created} updated={result.updated} "
        f"friend_pairs_added={result.friend_pairs_added}"
    )


if __name__ == "__main__":
    asyncio.run(_main())
