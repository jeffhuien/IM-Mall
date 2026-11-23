"""邮箱注册：发送验证码、频率限制、提交注册与邮箱登录（docs/design/P1-02）。

接口契约用 TestClient 测；依赖时间的规则（冷却、每日上限、过期）直接调用 service 并传入 now。
"""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.modules.auth import registration
from app.modules.auth.models import AuthSession, EmailCodePurpose, EmailVerificationCode
from app.modules.users.models import User
from tests.helpers import known_captcha, known_captcha_answer

pytestmark = pytest.mark.db

EMAIL = "newbie@example.com"
PASSWORD = "secret-pass-123"
T0 = datetime(2026, 11, 4, 8, 0, tzinfo=UTC)


@pytest.fixture
def api(client, mailer):
    client.app.state.auth.mailer = mailer
    return client


def _send(client, email: str = EMAIL):
    body = {"email": email, "purpose": "register", "captcha": known_captcha(client)}
    return client.post("/api/v1/auth/send-email-code", json=body)


def _login(client, account: str, password: str = PASSWORD):
    body = {"username": account, "password": password, "captcha": known_captcha(client)}
    return client.post("/api/v1/auth/login", json=body)


def _register(client, code: str, username: str = "newbie", email: str = EMAIL, **overrides):
    body = {"username": username, "email": email, "code": code, "password": PASSWORD} | overrides
    return client.post("/api/v1/auth/register", json=body)


def _assert_error(response, code: ErrorCode) -> dict:
    body = response.json()
    assert response.status_code == code.http_status, body
    assert body["code"] == code, body
    return body


def _codes(sync_db) -> list[EmailVerificationCode]:
    with sync_db() as db:
        return list(db.scalars(select(EmailVerificationCode).order_by(EmailVerificationCode.id)))


# ---- 发送验证码 ----


def test_send_code_mails_code_and_stores_only_hash(api, mailer, sync_db):
    response = _send(api, "  NewBie@Example.com ")

    assert response.status_code == 200
    assert response.json()["data"] is None
    assert [message.to for message in mailer.sent] == [EMAIL]
    code = mailer.last_code()
    [row] = _codes(sync_db)
    assert row.email == EMAIL
    assert row.purpose == "register"
    assert row.code_hash == registration.hash_email_code(EMAIL, code)
    assert code not in row.code_hash
    assert row.expires_at - row.created_at == timedelta(minutes=10)
    assert row.failed_attempts == 0
    assert row.consumed_at is None


def test_send_code_rejects_bad_email_and_purpose(api, mailer):
    body = _assert_error(
        api.post(
            "/api/v1/auth/send-email-code", json={"email": "not-an-email", "purpose": "reset"}
        ),
        ErrorCode.VALIDATION_FAILED,
    )
    assert {"field": "email", "msg": "邮箱格式不正确"} in body["data"]["fields"]
    # captcha 是可选字段（图形验证码可以关闭），不在字段错误里。
    assert {field["field"] for field in body["data"]["fields"]} == {"email", "purpose"}
    assert mailer.sent == []


def test_send_code_to_registered_email_is_conflict(api, mailer, create_user, sync_db):
    create_user("taken", PASSWORD)
    with sync_db() as db:
        db.query(User).filter_by(username="taken").update({"email": EMAIL})
        db.commit()

    _assert_error(_send(api), ErrorCode.AUTH_EMAIL_TAKEN)
    assert mailer.sent == []


def test_resend_within_cooldown_is_rate_limited(api, mailer):
    assert _send(api).status_code == 200

    body = _assert_error(_send(api), ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED)
    retry_after = body["data"]["retryAfter"]
    assert 1 <= retry_after <= 60
    assert len(mailer.sent) == 1


def test_mail_failure_returns_502_and_does_not_count(api, mailer, sync_db):
    mailer.fail = True
    body = _assert_error(_send(api), ErrorCode.UPSTREAM_ERROR)
    assert body["msg"] == "验证码邮件发送失败，请稍后重试"
    assert _codes(sync_db) == []

    mailer.fail = False
    assert _send(api).status_code == 200


@pytest.mark.anyio
async def test_cooldown_daily_and_ip_limits(session_factory, auth_ctx):
    async def send(email: str, now: datetime, ip: str = "10.0.0.1") -> None:
        async with session_factory() as db:
            await registration.send_email_code(
                db,
                auth_ctx,
                email,
                EmailCodePurpose.REGISTER,
                ip,
                now,
                await known_captcha_answer(auth_ctx),
            )

    async def wait_of(email: str, now: datetime, ip: str = "10.0.0.1") -> int:
        with pytest.raises(AppError) as exc_info:
            await send(email, now, ip)
        assert exc_info.value.code is ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED
        assert exc_info.value.data is not None
        return exc_info.value.data["retryAfter"]

    await send(EMAIL, T0)
    assert await wait_of(EMAIL, T0 + timedelta(seconds=45)) == 15
    # 每次间隔 61 秒，第 10 次之后达到每日上限。
    for i in range(1, 10):
        await send(EMAIL, T0 + timedelta(seconds=61 * i))
    last = T0 + timedelta(seconds=61 * 10)
    assert await wait_of(EMAIL, last) == (T0 + timedelta(days=1) - last).total_seconds()
    # 第一次移出 24 小时窗口后可以再发。
    await send(EMAIL, T0 + timedelta(days=1, seconds=1))

    # 同一 IP 一小时内最多 20 次，邮箱不同也一样；换个 IP 不受影响。
    for i in range(20):
        await send(f"user{i}@example.com", T0 + timedelta(seconds=i), ip="10.0.0.2")
    await wait_of("user20@example.com", T0 + timedelta(seconds=30), ip="10.0.0.2")
    await send("user20@example.com", T0 + timedelta(seconds=30), ip="10.0.0.3")


# ---- 提交注册 ----


def test_register_creates_user_and_logs_in(api, mailer, sync_db):
    _send(api)
    response = _register(api, mailer.last_code(), username="  NewBie ")

    assert response.status_code == 200
    data = response.json()["data"]
    assert set(data) == {"accessToken", "tokenType", "expiresIn", "refreshToken"}
    assert response.headers["Cache-Control"] == "no-store"

    me = api.get("/api/v1/users/me", headers={"Authorization": f"Bearer {data['accessToken']}"})
    assert me.json()["data"] | {"id": 0} == {
        "id": 0,
        "username": "newbie",
        "displayName": "newbie",
        "email": EMAIL,
        "avatarUrl": None,
    }
    [row] = _codes(sync_db)
    assert row.consumed_at is not None
    with sync_db() as db:
        user = db.scalars(select(User)).one()
        assert user.password_hash.startswith("$argon2id$")
        assert db.scalars(select(AuthSession)).one().user_id == user.id


def test_registered_user_logs_in_with_username_or_email(api, mailer):
    _send(api)
    _register(api, mailer.last_code())

    for account in ("newbie", "NewBie@Example.com"):
        response = _login(api, account)
        assert response.status_code == 200, account
    _assert_error(
        _login(api, EMAIL, "wrong-pass-1"),
        ErrorCode.AUTH_BAD_CREDENTIALS,
    )


def test_register_validates_fields(api):
    body = _assert_error(
        _register(api, "12ab", username="no", email="x", password="abcd"),
        ErrorCode.VALIDATION_FAILED,
    )
    assert body["data"]["fields"] == [
        {"field": "username", "msg": "用户名为 3～32 位小写字母、数字或下划线"},
        {"field": "email", "msg": "邮箱格式不正确"},
        {"field": "code", "msg": "验证码为 6 位数字"},
        {"field": "password", "msg": "长度不能少于 5 个字符"},
    ]
    assert PASSWORD not in str(body) and "abcd" not in str(body)


def test_wrong_code_counts_attempts_until_code_is_void(api, mailer, sync_db):
    _send(api)
    code = mailer.last_code()
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"

    for _ in range(registration.MAX_FAILED_ATTEMPTS):
        _assert_error(_register(api, wrong), ErrorCode.AUTH_EMAIL_CODE_INVALID)
    assert _codes(sync_db)[0].failed_attempts == registration.MAX_FAILED_ATTEMPTS

    # 错误次数用完后，正确的验证码也不再有效。
    _assert_error(_register(api, code), ErrorCode.AUTH_EMAIL_CODE_INVALID)


def test_register_without_code_is_invalid(api):
    _assert_error(_register(api, "123456"), ErrorCode.AUTH_EMAIL_CODE_INVALID)


def test_taken_username_keeps_code_usable(api, mailer, create_user, sync_db):
    create_user("alice", PASSWORD)
    _send(api)
    code = mailer.last_code()

    _assert_error(_register(api, code, username="alice"), ErrorCode.AUTH_USERNAME_TAKEN)
    assert _codes(sync_db)[0].consumed_at is None
    assert _register(api, code, username="alice2").status_code == 200


def test_code_cannot_be_reused(api, mailer):
    _send(api)
    code = mailer.last_code()
    assert _register(api, code).status_code == 200

    _assert_error(_register(api, code, username="other"), ErrorCode.AUTH_EMAIL_CODE_INVALID)


@pytest.mark.anyio
async def test_only_latest_unexpired_code_is_valid(session_factory, auth_ctx, mailer):
    async def send(now: datetime) -> str:
        async with session_factory() as db:
            await registration.send_email_code(
                db,
                auth_ctx,
                EMAIL,
                EmailCodePurpose.REGISTER,
                "127.0.0.1",
                now,
                await known_captcha_answer(auth_ctx),
            )
        return mailer.last_code()

    async def register(code: str, now: datetime):
        async with session_factory() as db:
            return await registration.register(
                db, auth_ctx, "newbie", EMAIL, code, PASSWORD, "127.0.0.1", now
            )

    first = await send(T0)
    second = await send(T0 + timedelta(seconds=61))
    if first != second:
        with pytest.raises(AppError) as exc_info:
            await register(first, T0 + timedelta(seconds=62))
        assert exc_info.value.code is ErrorCode.AUTH_EMAIL_CODE_INVALID

    expired_at = T0 + timedelta(seconds=61) + registration.CODE_TTL
    with pytest.raises(AppError) as exc_info:
        await register(second, expired_at)
    assert exc_info.value.code is ErrorCode.AUTH_EMAIL_CODE_INVALID

    await register(second, expired_at - timedelta(seconds=1))


@pytest.mark.anyio
async def test_concurrent_registrations_with_same_code(session_factory, auth_ctx, mailer, sync_db):
    async with session_factory() as db:
        await registration.send_email_code(
            db,
            auth_ctx,
            EMAIL,
            EmailCodePurpose.REGISTER,
            "127.0.0.1",
            T0,
            await known_captcha_answer(auth_ctx),
        )
    code = mailer.last_code()

    async def register(username: str):
        async with session_factory() as db:
            return await registration.register(
                db, auth_ctx, username, EMAIL, code, PASSWORD, "127.0.0.1", T0
            )

    results = await asyncio.gather(register("first"), register("second"), return_exceptions=True)

    errors = [result for result in results if isinstance(result, Exception)]
    assert len(errors) == 1
    assert isinstance(errors[0], AppError)
    assert errors[0].code is ErrorCode.AUTH_EMAIL_CODE_INVALID
    with sync_db() as db:
        assert len(db.scalars(select(User)).all()) == 1
