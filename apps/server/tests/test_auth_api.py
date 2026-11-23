"""认证接口与 /api/v1/users/me 的 HTTP 契约（接口规范附录、docs/design/P1-01 第 5 节）。"""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.db.ids import new_id
from app.modules.auth.models import AuthSession, RefreshToken
from app.modules.auth.tokens import create_access_token, hash_refresh_token
from app.modules.users.models import User
from tests.helpers import known_captcha

pytestmark = pytest.mark.db

PASSWORD = "correct-horse-battery"


@pytest.fixture
def alice(create_user) -> User:
    return create_user("alice", PASSWORD)


def _login(client, username: str = "alice", password: str = PASSWORD):
    body = {"username": username, "password": password, "captcha": known_captcha(client)}
    return client.post("/api/v1/auth/login", json=body)


def _refresh(client, refresh_token: str):
    return client.post("/api/v1/auth/refresh", json={"refreshToken": refresh_token})


def _logout(client, refresh_token: str):
    return client.post("/api/v1/auth/logout", json={"refreshToken": refresh_token})


def _data(response) -> dict:
    body = response.json()
    assert body["code"] == 0, body
    return body["data"]


def _assert_error(response, code: ErrorCode) -> dict:
    body = response.json()
    assert response.status_code == code.http_status, body
    assert body["code"] == code, body
    assert body["msg"] == code.default_msg
    assert body["requestId"] == response.headers["X-Request-ID"]
    return body


def test_login_issues_tokens_and_creates_web_session(client, alice, sync_db):
    before = datetime.now(UTC)
    response = _login(client)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"code", "data", "msg", "requestId"}
    assert body["msg"] == "ok"
    data = body["data"]
    assert set(data) == {"accessToken", "tokenType", "expiresIn", "refreshToken"}
    assert data["tokenType"] == "Bearer"
    assert data["expiresIn"] == 900
    assert len(data["refreshToken"]) == 43
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Pragma"] == "no-cache"

    with sync_db() as db:
        auth_session = db.scalars(select(AuthSession)).one()
        token = db.scalars(select(RefreshToken)).one()
    assert auth_session.user_id == alice.id
    assert auth_session.client_type == "web"
    assert auth_session.revoked_at is None
    assert before + timedelta(days=30) <= auth_session.expires_at
    assert auth_session.expires_at <= datetime.now(UTC) + timedelta(days=30)
    assert token.session_id == auth_session.id
    assert token.token_hash == hash_refresh_token(data["refreshToken"])
    assert token.rotated_at is None


def test_login_ignores_username_case_and_whitespace(client, alice):
    assert _login(client, username="  ALICE ").status_code == 200


def test_login_failures_report_the_actual_reason(client, alice, create_user):
    create_user("dave", PASSWORD, status="disabled")

    _assert_error(_login(client, password="wrong-password"), ErrorCode.AUTH_BAD_CREDENTIALS)
    _assert_error(_login(client, username="nobody"), ErrorCode.AUTH_ACCOUNT_NOT_FOUND)
    _assert_error(_login(client, username="dave"), ErrorCode.AUTH_ACCOUNT_DISABLED)
    # 停用账号只在密码正确时才提示已停用。
    _assert_error(
        _login(client, username="dave", password="wrong-password"), ErrorCode.AUTH_BAD_CREDENTIALS
    )


def test_missing_login_fields_list_each_field(client):
    response = client.post("/api/v1/auth/login", json={"username": ""})

    body = _assert_error(response, ErrorCode.VALIDATION_FAILED)
    # captcha 是可选字段（图形验证码可以关闭），缺少时由验证码校验返回 400103，不算字段错误。
    assert body["data"] == {
        "fields": [
            {"field": "username", "msg": "长度不能少于 1 个字符"},
            {"field": "password", "msg": "不能为空"},
        ]
    }


def test_login_does_not_echo_the_password_in_validation_errors(client):
    response = client.post("/api/v1/auth/login", json={"username": "alice", "password": ["s3cret"]})

    _assert_error(response, ErrorCode.VALIDATION_FAILED)
    assert "s3cret" not in response.text


def test_form_body_is_unsupported_media_type(client, alice):
    response = client.post("/api/v1/auth/login", data={"username": "alice", "password": PASSWORD})

    _assert_error(response, ErrorCode.UNSUPPORTED_MEDIA_TYPE)


def test_sixth_attempt_is_rate_limited_even_with_correct_password(client, alice):
    for _ in range(5):
        _assert_error(_login(client, password="wrong-password"), ErrorCode.AUTH_BAD_CREDENTIALS)

    response = _login(client)

    body = _assert_error(response, ErrorCode.AUTH_LOGIN_RATE_LIMITED)
    retry_after = int(response.headers["Retry-After"])
    assert 0 < retry_after <= 600
    assert body["data"] == {"retryAfter": retry_after}


def test_successful_login_clears_username_ip_failures(client, alice):
    for _ in range(4):
        _login(client, password="wrong-password")
    assert _login(client).status_code == 200

    for _ in range(4):
        _login(client, password="wrong-password")
    assert _login(client).status_code == 200


def test_refresh_returns_a_new_refresh_token(client, alice, sync_db):
    first = _data(_login(client))

    response = _refresh(client, first["refreshToken"])

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert _data(response)["refreshToken"] != first["refreshToken"]
    with sync_db() as db:
        assert db.scalars(select(AuthSession)).one().last_refreshed_at is not None


def test_refresh_with_unknown_token(client):
    _assert_error(_refresh(client, "unknown"), ErrorCode.AUTH_REFRESH_TOKEN_INVALID)


def test_logout_revokes_session(client, alice, sync_db):
    tokens = _data(_login(client))

    response = _logout(client, tokens["refreshToken"])

    assert response.status_code == 200
    assert response.json()["code"] == 0
    assert response.json()["data"] is None
    _assert_error(_refresh(client, tokens["refreshToken"]), ErrorCode.AUTH_REFRESH_TOKEN_INVALID)
    with sync_db() as db:
        assert db.scalars(select(AuthSession)).one().revoked_reason == "logout"


def test_logout_with_rotated_token_revokes_the_session(client, alice):
    first = _data(_login(client))
    second = _data(_refresh(client, first["refreshToken"]))

    _logout(client, first["refreshToken"])

    _assert_error(_refresh(client, second["refreshToken"]), ErrorCode.AUTH_REFRESH_TOKEN_INVALID)


def test_logout_is_silent_for_repeated_and_unknown_tokens(client, alice):
    refresh_token = _data(_login(client))["refreshToken"]

    assert _logout(client, refresh_token).json()["code"] == 0
    assert _logout(client, refresh_token).json()["code"] == 0
    assert _logout(client, "unknown").json()["code"] == 0


def test_logout_requires_refresh_token(client):
    body = _assert_error(client.post("/api/v1/auth/logout", json={}), ErrorCode.VALIDATION_FAILED)

    assert body["data"]["fields"] == [{"field": "refreshToken", "msg": "不能为空"}]


def test_me_without_token(client):
    response = client.get("/api/v1/users/me")

    _assert_error(response, ErrorCode.UNAUTHENTICATED)
    assert response.headers["WWW-Authenticate"] == "Bearer"


def test_me_with_expired_token(client, alice):
    issued = datetime.now(UTC) - timedelta(hours=1)
    token = create_access_token(alice.id, new_id(), get_settings(), issued)

    response = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})

    _assert_error(response, ErrorCode.TOKEN_EXPIRED)
    assert response.headers["WWW-Authenticate"] == 'Bearer error="invalid_token"'


def test_me_with_malformed_token(client):
    response = client.get("/api/v1/users/me", headers={"Authorization": "Bearer not-a-jwt"})

    _assert_error(response, ErrorCode.TOKEN_INVALID)


def test_me_for_disabled_user(client, alice, sync_db):
    access_token = _data(_login(client))["accessToken"]
    with sync_db() as db:
        db.execute(update(User).values(status="disabled"))
        db.commit()

    response = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {access_token}"})

    _assert_error(response, ErrorCode.TOKEN_INVALID)


def test_me_returns_camel_case_current_user(client, alice):
    access_token = _data(_login(client))["accessToken"]

    response = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {access_token}"})

    assert response.status_code == 200
    assert _data(response) == {
        "id": str(alice.id),
        "username": "alice",
        "displayName": "Alice",
        "email": None,
        "avatarUrl": None,
    }


def test_demo_accounts_lists_four_accounts_with_public_password(client):
    response = client.get("/api/v1/demo-accounts")

    assert response.status_code == 200
    assert _data(response) == {
        "password": get_settings().demo_password,
        "rows": [
            {"username": "alice", "displayName": "Alice"},
            {"username": "bob", "displayName": "Bob"},
            {"username": "carol", "displayName": "Carol"},
            {"username": "dave", "displayName": "Dave"},
        ],
    }
