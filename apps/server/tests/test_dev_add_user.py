"""开发脚本 app.scripts.dev_add_user。"""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.modules.auth import service
from app.modules.auth.passwords import password_hash
from app.modules.users.models import User
from app.scripts.dev_add_user import AddUserError, NewUser, add_user, validate
from tests.helpers import known_captcha_answer

PASSWORD = "pass-word-123"
NOW = datetime(2026, 11, 12, 8, 0, tzinfo=UTC)


def test_validate_normalizes_and_defaults():
    assert validate(" Mia_1 ", PASSWORD) == NewUser("mia_1", None, "mia_1", PASSWORD)
    assert validate("mia", PASSWORD, " Mia@Example.com ", " 米娅 ") == NewUser(
        "mia", "mia@example.com", "米娅", PASSWORD
    )
    # 空白的邮箱、昵称视为未填写
    assert validate("mia", PASSWORD, "  ", "") == NewUser("mia", None, "mia", PASSWORD)


@pytest.mark.parametrize(
    ("args", "message"),
    [
        (("ab", PASSWORD), "用户名不符合规则：用户名为 3～32 位小写字母、数字或下划线"),
        (("mia", "short1"), "密码不符合规则：至少 8 个字符"),
        (("mia", "onlyletters"), "密码不符合规则：密码需同时包含字母和数字"),
        (("mia", PASSWORD, "not-an-email"), "邮箱不符合规则：邮箱格式不正确"),
        (("mia", PASSWORD, None, "x" * 33), "昵称不符合规则：昵称为 1～32 个字符"),
    ],
)
def test_validate_rejects(args, message):
    with pytest.raises(AddUserError, match=message):
        validate(*args)


@pytest.mark.db
@pytest.mark.anyio
async def test_creates_user_who_can_log_in(session_factory, auth_ctx, sync_db):
    async with session_factory() as db:
        row = await add_user(db, validate("mia", PASSWORD, "mia@example.com", "Mia"))

    with sync_db() as db:
        user = db.scalar(select(User).where(User.id == row.id))
    assert user is not None
    assert (user.username, user.email, user.display_name, user.status) == (
        "mia",
        "mia@example.com",
        "Mia",
        "active",
    )
    assert password_hash.verify(PASSWORD, user.password_hash)
    # 用户名和邮箱都能登录
    for account in ("mia", "mia@example.com"):
        async with session_factory() as db:
            captcha = await known_captcha_answer(auth_ctx)
            await service.login(db, auth_ctx, account, PASSWORD, "127.0.0.1", NOW, captcha)


@pytest.mark.db
@pytest.mark.anyio
async def test_email_is_optional(session_factory, sync_db):
    async with session_factory() as db:
        await add_user(db, validate("mia", PASSWORD))
    with sync_db() as db:
        assert db.scalar(select(User.email).where(User.username == "mia")) is None


@pytest.mark.db
@pytest.mark.anyio
async def test_rejects_taken_username_or_email(session_factory, create_user, sync_db):
    create_user("mia", PASSWORD)
    async with session_factory() as db:
        await add_user(db, validate("leo", PASSWORD, "leo@example.com"))

    async with session_factory() as db:
        with pytest.raises(AddUserError, match="用户名已被占用：mia"):
            await add_user(db, validate("MIA", PASSWORD))
    async with session_factory() as db:
        with pytest.raises(AddUserError, match="邮箱已被占用：leo@example.com"):
            await add_user(db, validate("leo2", PASSWORD, "LEO@example.com"))
    with sync_db() as db:
        assert db.scalar(select(User.id).where(User.username == "leo2")) is None
