"""开发脚本 app.scripts.reset_password。"""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.modules.auth import service
from app.modules.auth.models import AuthSession
from app.modules.auth.passwords import password_hash
from app.modules.auth.revocation import is_revoked
from app.modules.users.models import User
from app.scripts import reset_password as script
from app.scripts.reset_password import ResetError, reset_password
from tests.helpers import known_captcha_answer

pytestmark = pytest.mark.db

OLD = "old-password-1"
NEW = "new-password-2"
NOW = datetime(2026, 11, 9, 8, 0, tzinfo=UTC)
SETTINGS = get_settings()


async def _login(session_factory, auth_ctx, account: str, password: str):
    async with session_factory() as db:
        captcha = await known_captcha_answer(auth_ctx)
        return await service.login(db, auth_ctx, account, password, "127.0.0.1", NOW, captcha)


def _sessions(sync_db) -> list[AuthSession]:
    with sync_db() as db:
        return list(db.scalars(select(AuthSession)))


@pytest.mark.anyio
async def test_resets_password_and_revokes_sessions(
    session_factory, auth_ctx, redis_client, create_user, sync_db
):
    create_user("alice", OLD)
    await _login(session_factory, auth_ctx, "alice", OLD)
    await _login(session_factory, auth_ctx, "alice", OLD)

    async with session_factory() as db:
        result = await reset_password(
            db, redis_client, SETTINGS, " Alice ", NEW, NOW + timedelta(minutes=1)
        )

    assert result == ("alice", True, 2)
    sessions = _sessions(sync_db)
    assert {row.revoked_reason for row in sessions} == {"forced_logout"}
    assert {row.revoked_at for row in sessions} == {NOW + timedelta(minutes=1)}
    # 两个会话已签发的 access token 立即失效。
    for row in sessions:
        assert await is_revoked(redis_client, row.id)
    with sync_db() as db:
        hashed = db.scalar(select(User.password_hash).where(User.username == "alice"))
    assert password_hash.verify(NEW, hashed)
    await _login(session_factory, auth_ctx, "alice", NEW)


@pytest.mark.anyio
async def test_finds_user_by_email_and_can_keep_sessions(
    session_factory, auth_ctx, redis_client, create_user, sync_db
):
    create_user("bob", OLD)
    with sync_db() as db:
        db.query(User).filter_by(username="bob").update({"email": "bob@example.com"})
        db.commit()
    await _login(session_factory, auth_ctx, "bob", OLD)

    async with session_factory() as db:
        result = await reset_password(
            db, redis_client, SETTINGS, "BOB@example.com", NEW, NOW, revoke_sessions=False
        )

    assert result.sessions_revoked == 0
    [row] = _sessions(sync_db)
    assert row.revoked_at is None
    assert not await is_revoked(redis_client, row.id)


@pytest.mark.anyio
async def test_rejects_unknown_account_and_weak_password(
    session_factory, redis_client, create_user, sync_db
):
    create_user("carol", OLD)

    async with session_factory() as db:
        with pytest.raises(ResetError, match="账号不存在"):
            await reset_password(db, redis_client, SETTINGS, "nobody", NEW, NOW)
        with pytest.raises(ResetError, match="密码需同时包含字母和数字"):
            await reset_password(db, redis_client, SETTINGS, "carol", "onlyletters", NOW)
        with pytest.raises(ResetError, match="至少 8 个字符"):
            await reset_password(db, redis_client, SETTINGS, "carol", "a1", NOW)

    with sync_db() as db:
        hashed = db.scalar(select(User.password_hash).where(User.username == "carol"))
    assert password_hash.verify(OLD, hashed)


def test_cli_refuses_in_production(monkeypatch, capsys):
    class ProductionSettings:
        is_production = True

    monkeypatch.setattr(script, "get_settings", lambda: ProductionSettings())

    assert script.main(["alice", "-p", NEW]) == 1
    assert "生产环境禁止使用此脚本" in capsys.readouterr().err
