"""图形验证码：存储规则、生成接口，以及登录和发送邮箱验证码时的校验（docs/design/P1-06 2.5 节）。"""

import asyncio
import base64
from datetime import UTC, datetime

import pytest

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.modules.auth import registration
from app.modules.auth.captcha import ALPHABET, LENGTH, InMemoryCaptchaStore, issue_captcha
from app.modules.auth.models import EmailCodePurpose
from app.modules.users.models import User
from tests.helpers import known_captcha, known_captcha_answer

PASSWORD = "secret-pass-123"


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


# ---- 存储 ----


@pytest.mark.anyio
async def test_verify_is_case_insensitive_and_one_time():
    store = InMemoryCaptchaStore()
    captcha_id = await store.put("AB3K")

    assert await store.verify(captcha_id, " ab3k ")
    assert not await store.verify(captcha_id, "AB3K")


@pytest.mark.anyio
async def test_wrong_answer_also_consumes_captcha():
    store = InMemoryCaptchaStore()
    captcha_id = await store.put("AB3K")

    assert not await store.verify(captcha_id, "XXXX")
    assert not await store.verify(captcha_id, "AB3K")


@pytest.mark.anyio
async def test_expired_unknown_and_non_ascii_answers_fail():
    clock = Clock()
    store = InMemoryCaptchaStore(ttl_seconds=120, clock=clock)
    captcha_id = await store.put("AB3K")
    clock.now += 120

    assert not await store.verify(captcha_id, "AB3K")
    assert not await store.verify("unknown", "AB3K")
    assert not await store.verify(await store.put("AB3K"), "验证码")


@pytest.mark.anyio
async def test_store_is_bounded():
    clock = Clock()
    store = InMemoryCaptchaStore(ttl_seconds=120, max_entries=3, clock=clock)
    ids = [await store.put("AAAA") for _ in range(4)]

    # 满了淘汰最早的一条。
    assert not await store.verify(ids[0], "AAAA")
    assert await store.verify(ids[3], "AAAA")

    # 过期的条目在下次写入时清理。
    clock.now += 121
    await store.put("BBBB")
    assert len(store._entries) == 1


@pytest.mark.anyio
async def test_issue_captcha_renders_png_and_stores_answer():
    answers: list[str] = []

    class RecordingStore(InMemoryCaptchaStore):
        async def put(self, answer: str) -> str:
            answers.append(answer)
            return await super().put(answer)

    store = RecordingStore()
    issued = await issue_captcha(store)

    prefix = "data:image/png;base64,"
    assert issued.image.startswith(prefix)
    assert base64.b64decode(issued.image[len(prefix) :]).startswith(b"\x89PNG")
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
    assert data["image"].startswith("data:image/png;base64,")
    assert response.headers["Cache-Control"] == "no-store"


def _login(client, username: str, captcha: dict | None):
    body = {"username": username, "password": PASSWORD, "captcha": captcha}
    return client.post("/api/v1/auth/login", json=body)


@pytest.mark.db
def test_login_requires_captcha_except_for_demo_accounts(client, create_user):
    create_user("alice", PASSWORD)
    create_user("newbie", PASSWORD)

    # 演示账号可以不带；非演示账号不带或答错都返回 400103，且不计入登录失败次数。
    assert _login(client, "alice", None).status_code == 200
    for _ in range(6):
        assert _login(client, "newbie", None).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID
    wrong = known_captcha(client) | {"code": "zzzz"}
    assert _login(client, "newbie", wrong).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID
    assert _login(client, "newbie", known_captcha(client)).status_code == 200

    # 演示账号带了验证码就照常校验。
    assert _login(client, "alice", wrong).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID


@pytest.mark.db
def test_captcha_cannot_be_reused_for_login(client, create_user):
    create_user("newbie", PASSWORD)
    captcha = known_captcha(client)

    assert _login(client, "newbie", captcha).status_code == 200
    assert _login(client, "newbie", captcha).json()["code"] == ErrorCode.AUTH_CAPTCHA_INVALID


@pytest.mark.db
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


@pytest.mark.anyio
@pytest.mark.db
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
