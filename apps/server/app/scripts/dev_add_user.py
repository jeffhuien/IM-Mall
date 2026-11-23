"""开发调试用：直接创建一个用户，不走邮箱验证码。

    uv run python -m app.scripts.dev_add_user mia                     # 交互输入密码（不回显）
    uv run python -m app.scripts.dev_add_user mia -p pass-word-123
    uv run python -m app.scripts.dev_add_user mia -p pass-word-123 -e mia@example.com -n Mia

用户名、邮箱、密码按注册时的规则校验：用户名 3～32 位小写字母、数字或下划线（自动去空白、
转小写）；密码 5～20 位任意字符；邮箱选填，不填则该账号只能用用户名登录。
昵称默认与用户名相同（与注册一致）。
用户名或邮箱已被占用时报错退出，不修改已有账号（改密码用 app.scripts.reset_password）。

生产环境（APP_ENV=production）拒绝执行。命令行传入的 -p 会留在 shell 历史中，只用于本地调试。
"""

import argparse
import asyncio
import getpass
import sys
from datetime import UTC, datetime
from typing import NamedTuple

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.db.session import create_engine, create_session_factory
from app.modules.auth.passwords import password_hash
from app.modules.auth.schemas import Email, NewPassword, Username
from app.modules.integrations.mksaas.service import mark_dirty
from app.modules.users.models import User, UserStatus
from app.modules.users.schemas import DisplayName

# Annotated 别名传给 TypeAdapter：pydantic 的 TypeForm 标注与 pyright 不兼容，运行时没有问题。
_username = TypeAdapter(Username)  # pyright: ignore[reportArgumentType]
_email = TypeAdapter(Email)  # pyright: ignore[reportArgumentType]
_password = TypeAdapter(NewPassword)  # pyright: ignore[reportArgumentType]
_display_name = TypeAdapter(DisplayName)  # pyright: ignore[reportArgumentType]
# Pydantic 自带的长度错误是英文；格式和强度规则的错误本身就是中文。
_LENGTH_MESSAGES = {
    "string_too_short": "至少 5 个字符",
    "string_too_long": "太长了",
}


class NewUser(NamedTuple):
    username: str
    email: str | None
    display_name: str
    password: str


class AddUserError(Exception):
    """可预期的失败，命令行直接打印 msg 后以非零状态退出。"""


def _check[T](adapter: TypeAdapter[T], value: str, field: str) -> T:
    try:
        return adapter.validate_python(value)
    except ValidationError as exc:
        error = exc.errors()[0]
        raise AddUserError(
            f"{field}不符合规则：" + _LENGTH_MESSAGES.get(error["type"], error["msg"])
        ) from None


def validate(
    username: str, password: str, email: str | None = None, display_name: str | None = None
) -> NewUser:
    """按注册规则校验并规范化各字段；空字符串的邮箱、昵称视为未填写。"""
    username = _check(_username, username, "用户名")
    email = _check(_email, email, "邮箱") if email and email.strip() else None
    name = (
        _check(_display_name, display_name, "昵称")
        if display_name and display_name.strip()
        else username
    )
    return NewUser(username, email, name, _check(_password, password, "密码"))


async def _taken(db: AsyncSession, user: NewUser) -> str | None:
    if await db.scalar(select(User.id).where(User.username == user.username)) is not None:
        return f"用户名已被占用：{user.username}"
    if user.email and await db.scalar(select(User.id).where(User.email == user.email)) is not None:
        return f"邮箱已被占用：{user.email}"
    return None


async def add_user(db: AsyncSession, user: NewUser, settings: Settings | None = None) -> User:
    """插入一个已启用的用户。命令行程序，直接计算哈希，不经过 hash_limiter。

    开启商城同步时与用户行同一事务登记待同步。
    """
    taken = await _taken(db, user)
    if taken:
        raise AddUserError(taken)
    row = User(
        username=user.username,
        email=user.email,
        display_name=user.display_name,
        password_hash=password_hash.hash(user.password),
        status=UserStatus.ACTIVE,
    )
    db.add(row)
    try:
        await db.flush()
        if settings and settings.mall_sync_enabled:
            await mark_dirty(db, [row.id], datetime.now(UTC))
        await db.commit()
    except IntegrityError:
        # 检查之后有人并发注册了同一用户名或邮箱，唯一约束兜底。
        await db.rollback()
        raise AddUserError((await _taken(db, user)) or "用户名或邮箱已被占用") from None
    return row


def _read_password() -> str:
    first = getpass.getpass("密码：")
    if getpass.getpass("再输入一次：") != first:
        raise AddUserError("两次输入的密码不一致")
    return first


async def _run(settings: Settings, user: NewUser) -> User:
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            return await add_user(db, user, settings)
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.dev_add_user",
        description="开发调试用：创建用户（不走邮箱验证码）",
    )
    parser.add_argument("username", help="用户名：3～32 位小写字母、数字或下划线")
    parser.add_argument("-p", "--password", help="密码；不传则交互输入")
    parser.add_argument("-e", "--email", help="邮箱（选填）")
    parser.add_argument("-n", "--name", help="昵称（选填，默认与用户名相同）")
    args = parser.parse_args(argv)
    try:
        settings = get_settings()
        if settings.is_production:
            raise AddUserError("生产环境禁止使用此脚本")
        password = args.password if args.password is not None else _read_password()
        # 先校验再连库：输入不合规时不必等数据库连接。
        user = validate(args.username, password, args.email, args.name)
        row = asyncio.run(_run(settings, user))
    except AddUserError as exc:
        print(exc, file=sys.stderr)
        return 1
    print(
        f"user created: id={row.id} username={row.username} "
        f"email={row.email or '-'} display_name={row.display_name}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
