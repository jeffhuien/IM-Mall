"""MKSaas iframe 单点登录（docs/design/P1-06-商城入口与SSO.md）。

票据的格式、签名与端点的鉴权/配置在这里测；两端共同遵守的字节级约定用固定密钥和固定载荷断言，
商城的 TypeScript 验签实现按同一向量联调。
"""

import base64
import hashlib
import hmac
import json
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.ids import new_id
from app.main import create_app
from app.modules.integrations.mksaas import sso
from app.modules.users.models import User, UserStatus
from tests.helpers import bearer

pytestmark = pytest.mark.anyio

SECRET = "test-only-mall-sso-secret-at-least-32-characters"
NONCE = "nonce0123456789abcdef"
# 固定时间与 jti，保证票据内容是确定的，方便与商城侧共用同一个测试向量。
NOW = 1_800_000_000
JTI = "00112233445566778899aabbccddeeff"


def sso_settings(**overrides) -> Settings:
    values = {
        "mall_sso_enabled": True,
        "mall_sso_secret": SECRET,
    } | overrides
    return Settings(_env_file=None, **values)  # pyright: ignore[reportCallIssue]


def user_stub(**overrides) -> User:
    now = datetime(2026, 11, 4, 9, 16, 23, tzinfo=UTC)
    values = {
        "id": new_id(),
        "username": "alice",
        "email": None,
        "display_name": "Alice",
        "password_hash": "!",
        "status": UserStatus.ACTIVE,
        "created_at": now,
        "updated_at": now,
    } | overrides
    return User(**values)


def decode_ticket(ticket: str) -> tuple[dict[str, object], str]:
    version, body, signature = ticket.split(".")
    assert version == sso.TICKET_VERSION
    payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    return payload, signature


def expected_signature(secret: str, ticket: str) -> str:
    signed_part = ticket.rsplit(".", 1)[0]
    digest = hmac.new(secret.encode(), signed_part.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def test_ticket_contains_contract_fields_and_valid_signature():
    user = user_stub()
    issued = sso.issue_ticket(user, sso_settings(), NONCE, now=NOW, jti=JTI)

    payload, signature = decode_ticket(issued.ticket)
    assert payload == {
        "aud": "im-mall-sso",
        "email": "alice@demo.invalid",
        "exp": NOW + 60,
        "iat": NOW,
        "iss": "im-mall",
        "jti": JTI,
        "nonce": NONCE,
        "sub": str(user.id),
    }
    assert signature == expected_signature(SECRET, issued.ticket)
    assert issued.expires_in == 60


def test_ticket_uses_registered_email_when_present():
    user = user_stub(email="Alice@Example.com")
    issued = sso.issue_ticket(user, sso_settings(), NONCE, now=NOW, jti=JTI)
    payload, _ = decode_ticket(issued.ticket)
    assert payload["email"] == "alice@example.com"


def test_ticket_ttl_is_configurable_and_bounded():
    assert sso_settings(mall_sso_ticket_ttl_seconds=120).mall_sso_ticket_ttl_seconds == 120
    with pytest.raises(ValueError):
        sso_settings(mall_sso_ticket_ttl_seconds=10)
    with pytest.raises(ValueError):
        sso_settings(mall_sso_ticket_ttl_seconds=3600)


def test_issuing_requires_configuration():
    with pytest.raises(sso.MallSsoNotConfiguredError):
        sso.issue_ticket(user_stub(), sso_settings(mall_sso_enabled=False), NONCE)
    with pytest.raises(ValueError):
        sso_settings(mall_sso_secret="short")


@pytest.fixture
def sso_client(migrated_database):
    with TestClient(create_app(sso_settings())) as test_client:
        yield test_client


@pytest.mark.db
def test_endpoint_issues_ticket_for_current_user(sso_client, make_user):
    user = make_user("alice")
    response = sso_client.post(
        "/api/v1/integrations/mksaas/sso-tickets",
        json={"nonce": NONCE},
        headers=bearer(user),
    )
    assert response.status_code == 201
    assert response.headers["Cache-Control"] == "no-store"
    body = response.json()
    assert body["code"] == 0
    payload, _ = decode_ticket(body["data"]["ticket"])
    assert payload["sub"] == str(user.id)
    assert payload["nonce"] == NONCE
    assert body["data"]["expiresIn"] == 60


def test_endpoint_requires_login(client):
    response = client.post("/api/v1/integrations/mksaas/sso-tickets", json={"nonce": NONCE})
    assert response.status_code == 401
    assert response.json()["code"] == 401000


@pytest.mark.db
def test_endpoint_returns_503_when_not_configured(client, make_user):
    user = make_user("alice")
    response = client.post(
        "/api/v1/integrations/mksaas/sso-tickets",
        json={"nonce": NONCE},
        headers=bearer(user),
    )
    assert response.status_code == 503
    assert response.json()["code"] == 503000


@pytest.mark.db
def test_endpoint_rejects_bad_nonce(client, make_user):
    user = make_user("alice")
    response = client.post(
        "/api/v1/integrations/mksaas/sso-tickets",
        json={"nonce": "short"},
        headers=bearer(user),
    )
    assert response.status_code == 422
    assert response.json()["code"] == 422000
