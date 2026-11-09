"""开发调试用：直接重置某个用户的密码。

    uv run python -m app.scripts.reset_password alice                 # 交互输入新密码（不回显）
    uv run python -m app.scripts.reset_password me@example.com -p new-pass-123
    uv run python -m app.scripts.reset_password alice -p new-pass-123 --keep-sessions

账号可以是用户名或邮箱（含 @ 时按邮箱查找，与登录一致）。新密码按注册时的规则校验（8～64 位，
同时包含字母和数字）。默认吊销该用户全部未吊销的登录会话（原因 forced_logout），已登录的页面在
access token 过期后（最长 15 分钟）刷新失败、回到登录页；--keep-sessions 保留会话。

生产环境（APP_ENV=production）拒绝执行。命令行传入的 -p 会留在 shell 历史中，只用于本地调试。
"""

import argparse
import asyncio
import getpass
import sys
from datetime import UTC, datetime
from typing import NamedTuple

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.session import create_engine, create_session_factory
from app.modules.auth.models import AuthSession, RevokedReason
from app.modules.auth.passwords import password_hash
from app.modules.auth.schemas import NewPassword
from app.modules.users.models import User

_new_password = TypeAdapter(NewPassword)
# Pydantic 自带的长度错误是英文；强度规则的错误本身就是中文。
_LENGTH_MESSAGES = {"string_too_short": "至少 8 个字符", "string_too_long": "最多 64 个字符"}


class ResetResult(NamedTuple):
    username: str
    is_active: bool
    sessions_revoked: int


class ResetError(Exception):
    """可预期的失败，命令行直接打印 msg 后以非零状态退出。"""


def check_password(password: str) -> str:
    try:
        return _new_password.validate_python(password)
    except ValidationError as exc:
        error = exc.errors()[0]
        msg = _LENGTH_MESSAGES.get(error["type"], error["msg"])
        raise ResetError("新密码不符合规则：" + msg) from None


async def reset_password(
    db: AsyncSession, account: str, password: str, now: datetime, *, revoke_sessions: bool = True
) -> ResetResult:
    """校验新密码、写入哈希，按需吊销登录会话，然后提交。"""
    password = check_password(password)
    account = account.strip().lower()
    column = User.email if "@" in account else User.username
    # 锁定用户行：与登录时的哈希升级、好友操作等写入串行，不会被覆盖。
    user = await db.scalar(select(User).where(column == account).with_for_update())
    if user is None:
        raise ResetError(f"账号不存在：{account}")

    # 命令行程序，直接计算哈希，不经过 hash_limiter。
    user.password_hash = password_hash.hash(password)
    revoked = 0
    if revoke_sessions:
        result = await db.execute(
            update(AuthSession)
            .where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
            .values(revoked_at=now, revoked_reason=RevokedReason.FORCED_LOGOUT)
        )
        revoked = result.rowcount  # type: ignore[attr-defined]
    await db.commit()
    return ResetResult(user.username, user.is_active, revoked)


def _read_password() -> str:
    first = getpass.getpass("新密码：")
    if getpass.getpass("再输入一次：") != first:
        raise ResetError("两次输入的密码不一致")
    return first


async def _run(settings: Settings, args: argparse.Namespace, password: str) -> ResetResult:
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            return await reset_password(
                db,
                args.account,
                password,
                datetime.now(UTC),
                revoke_sessions=not args.keep_sessions,
            )
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.reset_password", description="开发调试用：重置用户密码"
    )
    parser.add_argument("account", help="用户名或邮箱")
    parser.add_argument("-p", "--password", help="新密码；不传则交互输入")
    parser.add_argument("--keep-sessions", action="store_true", help="不吊销该用户现有的登录会话")
    args = parser.parse_args(argv)
    try:
        settings = get_settings()
        if settings.is_production:
            raise ResetError("生产环境禁止使用此脚本")
        password = args.password if args.password is not None else _read_password()
        # 先校验再连库：密码不合规时不必等数据库连接。
        check_password(password)
        result = asyncio.run(_run(settings, args, password))
    except ResetError as exc:
        print(exc, file=sys.stderr)
        return 1
    print(f"password reset: username={result.username} sessions_revoked={result.sessions_revoked}")
    if not result.is_active:
        print("注意：该账号已停用，重置密码后仍不能登录", file=sys.stderr)
    # 登录失败次数保存在 API 进程内存中（P1-01 2.6 节），脚本清不掉。
    print("如果该账号因密码错误次数过多被限流，等 10 分钟或重启 API 后再登录")
    return 0


if __name__ == "__main__":
    sys.exit(main())
