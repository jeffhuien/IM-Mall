"""图形验证码：存储规则、生成接口，以及登录和发送邮箱验证码时的校验（docs/design/P1-02 2.5 节）。"""

import asyncio
import base64
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.redis import create_redis
from app.main import create_app
from app.modules.auth import registration
from app.modules.auth.captcha import (
    ALPHABET,
    ISSUE_LIMIT,
    KEY_PREFIX,
    LENGTH,
    RedisCaptchaStore,
    issue_captcha,
)
from app.modules.auth.models import EmailCodePurpose
from app.modules.users.models import User
from tests.helpers import known_captcha, known_captcha_answer

PASSWORD = "secret-pass-123"
# 没有服务监听的端口：连接立即被拒绝，模拟 Redis 不可用。
DEAD_REDIS_URL = "redis://127.0.0.1:1/0"

# 存储与接口都读写测试用的 Redis 库，db 标记让每个测试开始前清空它。
pytestmark = pytest.mark.db


# ---- 存储 ----


@pytest.mark.anyio
async def test_verify_is_case_insensitive_and_one_time(redis_client):
    store = RedisCaptchaStore(redis_client)
    captcha_id = await store.put("AB3K")

    assert await redis_client.get(KEY_PREFIX + captcha_id) == "AB3K"
    assert 0 < await redis_client.ttl(KEY_PREFIX + captcha_id) <= 120
    assert await store.verify(captcha_id, " ab3k ")
    assert not await store.verify(captcha_id, "AB3K")
    assert await redis_client.exists(KEY_PREFIX + captcha_id) == 0


@pytest.mark.anyio
async def test_wrong_answer_also_consumes_captcha(redis_client):
    store = RedisCaptchaStore(redis_client)
    captcha_id = await store.put("AB3K")

    assert not await store.verify(captcha_id, "XXXX")
    assert not await store.verify(captcha_id, "AB3K")


@pytest.mark.anyio
async def test_expired_unknown_and_non_ascii_answers_fail(redis_client):
    store = RedisCaptchaStore(redis_client)
    captcha_id = await store.put("AB3K")
    # 让 Redis 中的键立即过期，等同于 120 秒后。
    await redis_client.pexpire(KEY_PREFIX + captcha_id, 1)
    await asyncio.sleep(0.05)

    assert not await store.verify(captcha_id, "AB3K")
    assert not await store.verify("unknown", "AB3K")
    assert not await store.verify(await store.put("AB3K"), "验证码")


@pytest.mark.anyio
async def test_stores_with_separate_clients_share_captchas(redis_client):
    """多个 API 进程共用同一个 Redis：一个进程发出的验证码可以在另一个进程校验。"""
    other_client = create_redis(get_settings())
    try:
        captcha_id = await RedisCaptchaStore(redis_client).put("AB3K")
        assert await RedisCaptchaStore(other_client).verify(captcha_id, "ab3k")
    finally:
        await other_client.aclose()


@pytest.mark.anyio
async def test_concurrent_verifies_let_only_one_pass(redis_client):
    store = RedisCaptchaStore(redis_client)
    captcha_id = await store.put("AB3K")

    results = await asyncio.gather(*(store.verify(captcha_id, "AB3K") for _ in range(20)))

    assert results.count(True) == 1


@pytest.mark.anyio
async def test_store_returns_503_when_redis_is_unavailable():
    dead = create_redis(get_settings().model_copy(update={"redis_url": DEAD_REDIS_URL}))
    store = RedisCaptchaStore(dead)
    try:
        with pytest.raises(AppError) as put_error:
            await store.put("AB3K")
        with pytest.raises(AppError) as verify_error:
            await store.verify("any", "AB3K")
    finally:
        await dead.aclose()

    assert put_error.value.code is ErrorCode.SERVICE_UNAVAILABLE
    assert verify_error.value.code is ErrorCode.SERVICE_UNAVAILABLE


@pytest.mark.anyio
async def test_issue_captcha_renders_small_webp_and_stores_answer(redis_client):
    answers: list[str] = []

    class RecordingStore(RedisCaptchaStore):
        async def put(self, answer: str) -> str:
            answers.append(answer)
            return await super().put(answer)

    store = RecordingStore(redis_client)
    issued = await issue_captcha(store)

    prefix = "data:image/webp;base64,"
    assert issued.image.startswith(prefix)
    data = base64.b64decode(issued.image[len(prefix) :])
    assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    # 体积上限留有余量（通常约 1.2 KB），防止参数改动后图片又变大。
    assert len(data) < 4096
    assert issued.expires_in == 120
    [answer] = answers
    assert len(answer) == LENGTH and set(answer) <= set(ALPHABET)
    assert await store.verify(issued.id, answer)


# ---- 接口 ----


def test_create_captcha_endpoint(client):
    response = client.post("/api/v1/captchas")

    assert response.status_code == 201
    data = response.json()["data"]
    assert set(data) == {"id", "image", "expiresIn"}
    assert data["image"].startswith("data:image/webp;base64,")
    assert response.headers["Cache-Control"] == "no-store"


def test_create_captcha_is_rate_limited_per_ip(client):
    for _ in range(ISSUE_LIMIT):
        assert client.post("/api/v1/captchas").status_code == 201

    response = client.post("/api/v1/captchas")

    assert response.status_code == 429
    body = response.json()
    assert body["code"] == ErrorCode.TOO_MANY_REQUESTS
    assert body["msg"] == "获取验证码过于频繁，请稍后再试"
    assert 1 <= body["data"]["retryAfter"] <= 60
    assert response.headers["Retry-After"] == str(body["data"]["retryAfter"])


def test_captcha_endpoints_return_503_when_redis_is_unavailable(create_user):
    create_user("alice", PASSWORD)
    settings = get_settings().model_copy(update={"redis_url": DEAD_REDIS_URL})
    with TestClient(create_app(settings)) as dead_client:
        created = dead_client.post("/api/v1/captchas")
        captcha = {"id": "0" * 32, "code": "AB3K"}
        login = _login(dead_client, "alice", captcha)

    assert created.status_code == 503
    assert created.json()["code"] == ErrorCode.SERVICE_UNAVAILABLE
    # 无法校验验证码时拒绝登录，而不是放行。
    assert login.status_code == 503
    assert login.json()["code"] == ErrorCode.SERVICE_UNAVAILABLE


def _login(client, username: str, captcha: dict | None):
    body = {"username": username, "password": PASSWORD, "captcha": captcha}
    return client.post("/api/v1/auth/login", json=body)


def test_login_requires_captcha_for_every_account(client, create_user):
    # 演示账号与其他账号一样需要验证码。
    create_user("alice", PASSWORD)

    # 开关开启时（测试环境默认）不传等同于答错。
    assert _login(client, "alice", None).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID
    # 答错返回 400103，且不计入登录失败次数：答错 6 次后，正确的验证码仍能登录。
    for _ in range(6):
        wrong = known_captcha(client) | {"code": "zzzz"}
        assert _login(client, "alice", wrong).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID
    assert _login(client, "alice", known_captcha(client)).status_code == 200


def test_captcha_cannot_be_reused_for_login(client, create_user):
    create_user("newbie", PASSWORD)
    captcha = known_captcha(client)

    assert _login(client, "newbie", captcha).status_code == 200
    assert _login(client, "newbie", captcha).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID


def test_send_code_checks_captcha_before_anything_else(client, mailer, create_user, sync_db):
    client.app.state.auth.mailer = mailer
    create_user("taken", PASSWORD)
    with sync_db() as db:
        db.query(User).filter_by(username="taken").update({"email": "taken@example.com"})
        db.commit()

    def send(email: str, captcha: dict):
        body = {"email": email, "purpose": "register", "captcha": captcha}
        return client.post("/api/v1/auth/send-email-code", json=body)

    wrong = known_captcha(client) | {"code": "zzzz"}
    # 答错验证码时不暴露邮箱是否已注册。
    assert send("taken@example.com", wrong).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID
    assert send("new@example.com", wrong).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID
    assert mailer.sent == []
    assert send("new@example.com", known_captcha(client)).status_code == 200


def test_disabled_captcha_is_skipped(mailer, create_user):
    create_user("alice", PASSWORD)
    settings = get_settings().model_copy(update={"captcha_enabled": False})
    with TestClient(create_app(settings)) as off:
        off.app.state.auth.mailer = mailer
        login = _login(off, "alice", None)
        body = {"email": "new@example.com", "purpose": "register"}
        sent = off.post("/api/v1/auth/send-email-code", json=body)

    assert login.status_code == 200
    assert sent.status_code == 200


@pytest.mark.anyio
async def test_concurrent_sends_with_one_captcha_send_one_email(session_factory, auth_ctx, mailer):
    """同一个验证码的并发请求只有一个通过，限流检查与插入之间的竞态不再能被一个验证码放大。"""
    captcha = await known_captcha_answer(auth_ctx)
    now = datetime(2026, 11, 4, 8, 0, tzinfo=UTC)

    async def send():
        async with session_factory() as db:
            await registration.send_email_code(
                db,
                auth_ctx,
                "victim@example.com",
                EmailCodePurpose.REGISTER,
                "6.6.6.6",
                now,
                captcha,
            )

    results = await asyncio.gather(*(send() for _ in range(20)), return_exceptions=True)

    assert len(mailer.sent) == 1
    errors = [result for result in results if isinstance(result, AppError)]
    assert len(errors) == 19
    assert all(error.code is ErrorCode.AUTH_CAPTCHA_INVALID for error in errors)
