"""创建或重置演示账号：`uv run python -m app.scripts.seed_demo_users`。

幂等：用户不存在就插入；已存在就重置 display_name、password_hash 和 status。
修改 DEMO_PASSWORD 后重新运行一次即可。种子数据不写进 Alembic 迁移，因为密码哈希需要在运行时计算。
"""

import asyncio

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.session import create_engine, create_session_factory
from app.modules.auth.demo import DEMO_ACCOUNTS
from app.modules.auth.passwords import password_hash
from app.modules.users.models import User, UserStatus


async def seed_demo_users(db: AsyncSession, password: str) -> tuple[int, int]:
    """返回 (新建数, 更新数)。这是命令行程序，直接计算哈希，不经过 hash_limiter。"""
    created = updated = 0
    for account in DEMO_ACCOUNTS:
        hashed = password_hash.hash(password)
        user = await db.scalar(select(User).where(User.username == account.username))
        if user is None:
            db.add(
                User(
                    username=account.username,
                    display_name=account.display_name,
                    password_hash=hashed,
                    status=UserStatus.ACTIVE,
                )
            )
            created += 1
        else:
            user.display_name = account.display_name
            user.password_hash = hashed
            user.status = UserStatus.ACTIVE
            updated += 1
    await db.commit()
    return created, updated


async def _main() -> None:
    settings = get_settings()
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            created, updated = await seed_demo_users(db, settings.demo_password)
    finally:
        await engine.dispose()
    print(f"demo users seeded: created={created} updated={updated}")


if __name__ == "__main__":
    asyncio.run(_main())
