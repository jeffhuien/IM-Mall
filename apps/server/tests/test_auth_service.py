"""刷新轮换、宽限期、复用检测与并发刷新（docs/design/P1-01 2.4 节）。

时间通过 `now` 参数传入，构造过期和宽限期边界不需要真实等待。
"""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.modules.auth import service
from app.modules.auth.models import AuthSession, RefreshToken
from app.modules.auth.tokens import decode_access_token, hash_refresh_token
from app.modules.users.models import User
from tests.helpers import known_captcha_answer

pytestmark = [pytest.mark.anyio, pytest.mark.db]

PASSWORD = "correct-horse-battery"
T0 = datetime(2026, 11, 4, 8, 0, tzinfo=UTC)


@pytest.fixture
def alice(create_user) -> User:
    return create_user("alice", PASSWORD)


@pytest.fixture
def auth(session_factory, auth_ctx):
    class Auth:
        ctx = auth_ctx

        async def login(self, now: datetime = T0) -> service.IssuedTokens:
            async with session_factory() as db:
                captcha = await known_captcha_answer(self.ctx)
                return await service.login(
                    db, self.ctx, "alice", PASSWORD, "127.0.0.1", now, captcha
                )

        async def refresh(self, refresh_token: str, now: datetime) -> service.IssuedTokens:
            async with session_factory() as db:
                return await service.refresh(db, self.ctx, refresh_token, now)

        async def refresh_fails(self, refresh_token: str, now: datetime) -> None:
            with pytest.raises(AppError) as exc_info:
                await self.refresh(refresh_token, now)
            assert exc_info.value.code is ErrorCode.AUTH_REFRESH_TOKEN_INVALID

    return Auth()


def _session(sync_db) -> AuthSession:
    with sync_db() as db:
        return db.scalars(select(AuthSession)).one()


def _token(sync_db, refresh_token: str) -> RefreshToken:
    with sync_db() as db:
        return db.scalars(
            select(RefreshToken).where(RefreshToken.token_hash == hash_refresh_token(refresh_token))
        ).one()


def _unrotated_count(sync_db) -> int:
    with sync_db() as db:
        return len(db.scalars(select(RefreshToken).where(RefreshToken.rotated_at.is_(None))).all())


async def test_login_access_token_carries_session_id(auth, alice, sync_db):
    # 解码时使用真实时钟，所以用当前时间签发，而不是 T0。
    pair = await auth.login(datetime.now(UTC))

    claims = decode_access_token(pair.access_token, auth.ctx.settings)
    assert claims.user_id == alice.id
    assert claims.session_id == _session(sync_db).id


async def test_refresh_rotates_token_and_records_refresh_time(auth, alice, sync_db):
    first = await auth.login(T0)

    second = await auth.refresh(first.refresh_token, T0 + timedelta(minutes=1))

    assert second.refresh_token != first.refresh_token
    assert _token(sync_db, first.refresh_token).rotated_at == T0 + timedelta(minutes=1)
    assert _token(sync_db, second.refresh_token).rotated_at is None
    assert _session(sync_db).last_refreshed_at == T0 + timedelta(minutes=1)


async def test_refresh_token_expiry_is_capped_by_session_expiry(auth, alice, sync_db):
    pair = await auth.login(T0)
    for day in (6, 12, 18, 24):
        pair = await auth.refresh(pair.refresh_token, T0 + timedelta(days=day))

    # min(第 24 天 + 7 天, 会话在第 30 天到期)
    assert _token(sync_db, pair.refresh_token).expires_at == T0 + timedelta(days=30)
    assert _session(sync_db).expires_at == T0 + timedelta(days=30)


async def test_refresh_after_session_absolute_expiry(auth, alice, sync_db):
    pair = await auth.login(T0)
    with sync_db() as db:
        db.execute(update(AuthSession).values(expires_at=T0 + timedelta(hours=1)))
        db.commit()

    await auth.refresh_fails(pair.refresh_token, T0 + timedelta(hours=1))
    assert _session(sync_db).revoked_at is None


async def test_expired_refresh_token(auth, alice):
    pair = await auth.login(T0)

    await auth.refresh_fails(pair.refresh_token, T0 + timedelta(days=7))


async def test_refresh_for_disabled_user_revokes_session(auth, alice, sync_db):
    pair = await auth.login(T0)
    with sync_db() as db:
        db.execute(update(User).values(status="disabled"))
        db.commit()

    await auth.refresh_fails(pair.refresh_token, T0 + timedelta(minutes=1))
    assert _session(sync_db).revoked_reason == "user_disabled"


async def test_reuse_within_grace_window_reissues_and_voids_unseen_token(auth, alice, sync_db):
    token_a = (await auth.login(T0)).refresh_token
    token_b = (await auth.refresh(token_a, T0 + timedelta(seconds=10))).refresh_token

    token_c = (await auth.refresh(token_a, T0 + timedelta(seconds=40))).refresh_token

    # A 保留第一次轮换的时间；客户端从未收到的 B 不再是当前令牌。
    assert _token(sync_db, token_a).rotated_at == T0 + timedelta(seconds=10)
    assert _token(sync_db, token_b).rotated_at == T0 + timedelta(seconds=40)
    assert _unrotated_count(sync_db) == 1
    await auth.refresh(token_c, T0 + timedelta(seconds=50))
    assert _session(sync_db).revoked_at is None


async def test_reuse_after_grace_window_revokes_session(auth, alice, sync_db):
    token_a = (await auth.login(T0)).refresh_token
    token_b = (await auth.refresh(token_a, T0 + timedelta(seconds=10))).refresh_token

    await auth.refresh_fails(token_a, T0 + timedelta(seconds=41))

    assert _session(sync_db).revoked_reason == "reuse_detected"
    await auth.refresh_fails(token_b, T0 + timedelta(seconds=42))


async def test_zero_grace_disables_the_window(auth, alice, sync_db):
    auth.ctx = replace(
        auth.ctx, settings=auth.ctx.settings.model_copy(update={"refresh_reuse_grace_seconds": 0})
    )
    token_a = (await auth.login(T0)).refresh_token
    await auth.refresh(token_a, T0 + timedelta(seconds=10))

    await auth.refresh_fails(token_a, T0 + timedelta(seconds=11))
    assert _session(sync_db).revoked_reason == "reuse_detected"


async def test_concurrent_refresh_of_same_token_both_succeed(auth, alice, sync_db):
    token_a = (await auth.login(T0)).refresh_token
    now = T0 + timedelta(minutes=1)

    first, second = await asyncio.gather(auth.refresh(token_a, now), auth.refresh(token_a, now))

    # 后到的请求等待会话锁，随后走了宽限路径。
    assert first.refresh_token != second.refresh_token
    assert _session(sync_db).revoked_at is None
    assert _unrotated_count(sync_db) == 1


async def test_logout_with_any_token_of_the_session(auth, alice, session_factory, sync_db):
    token_a = (await auth.login(T0)).refresh_token
    token_b = (await auth.refresh(token_a, T0 + timedelta(minutes=1))).refresh_token

    async with session_factory() as db:
        await service.logout(db, auth.ctx, token_a, T0 + timedelta(minutes=2))

    assert _session(sync_db).revoked_reason == "logout"
    await auth.refresh_fails(token_b, T0 + timedelta(minutes=3))
