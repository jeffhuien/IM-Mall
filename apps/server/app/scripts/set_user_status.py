"""启用或停用账号：`uv run python -m app.scripts.set_user_status alice disabled`。

停用后不能登录，已签发的 access token 在下一次请求时因状态检查失败立即失效（P1-01 2.4）。
开启商城同步（MALL_SYNC_ENABLED=true）时在同一事务登记待同步，商城里对应账号变为 banned，
重新启用后解除。为什么是脚本而不是接口：P1 没有管理后台，停用属于运维操作，脚本可控且可审计。
"""

import argparse
import asyncio
import sys
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.session import create_engine, create_session_factory
from app.modules.integrations.mksaas.service import mark_dirty
from app.modules.users.models import User, UserStatus

STATUSES = {"active": UserStatus.ACTIVE, "disabled": UserStatus.DISABLED}


class StatusError(Exception):
    """可预期的失败，命令行直接打印后以非零状态退出。"""


async def set_status(
    db: AsyncSession,
    username: str,
    status: UserStatus,
    settings: Settings,
    *,
    now: datetime | None = None,
) -> User:
    user = await db.scalar(select(User).where(User.username == username))
    if user is None:
        raise StatusError(f"用户不存在：{username}")
    user.status = status
    if settings.mall_sync_enabled:
        await mark_dirty(db, [user.id], now or datetime.now(UTC))
    await db.commit()
    return user


async def _run(settings: Settings, username: str, status: str) -> User:
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            return await set_status(db, username, STATUSES[status], settings)
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.set_user_status",
        description="启用或停用账号，并同步到商城",
    )
    parser.add_argument("username", help="用户名")
    parser.add_argument("status", choices=sorted(STATUSES), help="active 启用；disabled 停用")
    args = parser.parse_args(argv)
    try:
        user = asyncio.run(_run(get_settings(), args.username, args.status))
    except StatusError as exc:
        print(exc, file=sys.stderr)
        return 1
    print(f"user status updated: username={user.username} status={user.status.value}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
