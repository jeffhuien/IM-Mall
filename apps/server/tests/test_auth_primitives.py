"""认证基础组件：JWT、refresh token 哈希、密码哈希、失败次数限制。"""

import base64
import json
from datetime import UTC, datetime, timedelta

import anyio
import jwt
import pytest

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.db.ids import new_id
from app.modules.auth.passwords import password_hash, verify_password
from app.modules.auth.rate_limit import InMemoryLoginAttemptLimiter
from app.modules.auth.tokens import (
    AuthError,
    create_access_token,
    decode_access_token,
    hash_refresh_token,
    new_refresh_token,
)

SETTINGS = get_settings()
SECRET = SETTINGS.jwt_secret.get_secret_value()
USER_ID = new_id()
SID = new_id()


def _claims(**overrides) -> dict:
    now = int(datetime.now(UTC).timestamp())
    claims = {
        "sub": str(USER_ID),
        "sid": str(SID),
        "type": "access",
        "jti": "j",
        "iat": now,
        "exp": now + 900,
    }
    claims.update(overrides)
    return {key: value for key, value in claims.items() if value is not None}


def _b64(data: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()


def _decode_error(token: str) -> ErrorCode:
    with pytest.raises(AuthError) as exc_info:
        decode_access_token(token, SETTINGS)
    return exc_info.value.code


def test_access_token_round_trip():
    now = datetime.now(UTC)
    claims = decode_access_token(create_access_token(USER_ID, SID, SETTINGS, now), SETTINGS)

    assert claims.user_id == USER_ID
    assert claims.session_id == SID
    assert len(claims.jti) == 32
    assert claims.expires_at == datetime.fromtimestamp(int(now.timestamp()) + 900, UTC)


def test_expired_access_token():
    issued = datetime.now(UTC) - timedelta(seconds=901)

    assert (
        _decode_error(create_access_token(USER_ID, SID, SETTINGS, issued))
        is ErrorCode.TOKEN_EXPIRED
    )


def _tampered() -> str:
    header, payload, signature = create_access_token(
        USER_ID, SID, SETTINGS, datetime.now(UTC)
    ).split(".")
    forged = _b64({**json.loads(base64.urlsafe_b64decode(payload + "==")), "sub": str(new_id())})
    return f"{header}.{forged}.{signature}"


@pytest.mark.parametrize(
    "make_token",
    [
        pytest.param(_tampered, id="tampered-payload"),
        pytest.param(
            lambda: f"{_b64({'alg': 'none', 'typ': 'JWT'})}.{_b64(_claims())}.", id="alg-none"
        ),
        pytest.param(lambda: jwt.encode(_claims(), "another-secret-" * 3), id="wrong-secret"),
        pytest.param(lambda: jwt.encode(_claims(type="refresh"), SECRET), id="wrong-type"),
        pytest.param(lambda: jwt.encode(_claims(sub="abc"), SECRET), id="non-uuid-sub"),
        pytest.param(lambda: jwt.encode(_claims(sub="42"), SECRET), id="numeric-sub"),
        pytest.param(
            lambda: jwt.encode(_claims(sub=str(USER_ID).upper()), SECRET), id="uppercase-sub"
        ),
        pytest.param(
            lambda: jwt.encode(_claims(sub=USER_ID.hex), SECRET), id="sub-without-hyphens"
        ),
        pytest.param(lambda: jwt.encode(_claims(sid="s" * 32), SECRET), id="non-uuid-sid"),
        pytest.param(lambda: jwt.encode(_claims(sub=42), SECRET), id="non-string-sub"),
        pytest.param(lambda: jwt.encode(_claims(sid=None), SECRET), id="missing-sid"),
        pytest.param(lambda: jwt.encode(_claims(jti=None), SECRET), id="missing-jti"),
        pytest.param(lambda: "not-a-jwt", id="garbage"),
    ],
)
def test_invalid_access_tokens(make_token):
    assert _decode_error(make_token()) is ErrorCode.TOKEN_INVALID


def test_refresh_token_shape_and_hash():
    token = new_refresh_token()

    assert len(token) == 43
    assert len(hash_refresh_token(token)) == 64
    assert hash_refresh_token(token) == hash_refresh_token(token)
    assert token != new_refresh_token()


def test_password_hash_uses_owasp_minimum_parameters():
    hashed = password_hash.hash("im-mall-demo")

    assert hashed.startswith("$argon2id$")
    assert "m=19456,t=2,p=1" in hashed
    assert password_hash.verify("im-mall-demo", hashed)


@pytest.mark.anyio
async def test_verify_password_through_limiter():
    limiter = anyio.CapacityLimiter(1)
    hashed = password_hash.hash("right-password")

    assert await verify_password("right-password", hashed, limiter) == (True, None)
    assert (await verify_password("wrong-password", hashed, limiter))[0] is False


class FakeClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.mark.anyio
async def test_limiter_blocks_username_ip_after_five_failures():
    clock = FakeClock()
    limiter = InMemoryLoginAttemptLimiter(clock=clock)
    for _ in range(4):
        await limiter.record_failure("alice", "1.1.1.1")
    assert await limiter.check("alice", "1.1.1.1") is None

    await limiter.record_failure("alice", "1.1.1.1")
    assert await limiter.check("alice", "1.1.1.1") == 600
    assert await limiter.check("alice", "2.2.2.2") is None

    clock.now += 600
    assert await limiter.check("alice", "1.1.1.1") is None
    assert limiter._failures == {}


@pytest.mark.anyio
async def test_limiter_blocks_ip_after_twenty_failures_and_reset_keeps_ip_count():
    limiter = InMemoryLoginAttemptLimiter(clock=FakeClock())
    for index in range(20):
        await limiter.record_failure(f"user{index % 4}", "1.1.1.1")
        await limiter.reset(f"user{index % 4}", "1.1.1.1")

    assert await limiter.check("someone-else", "1.1.1.1") == 600
    assert await limiter.check("someone-else", "2.2.2.2") is None
