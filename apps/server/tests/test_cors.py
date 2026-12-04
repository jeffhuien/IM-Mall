"""REST 的 CORS 白名单（CORS_ALLOWED_ORIGINS，docs/PRD/02-多端规划.md 第 4 节）。

Socket.IO 握手的来源检查需要真实服务，见 test_realtime.py。
"""

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings, get_settings
from app.main import create_app

DESKTOP = "http://localhost:5174"
OTHER = "http://evil.example"
PREFLIGHT = {
    "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "authorization,content-type",
}


@pytest.fixture
def cors_client():
    settings = get_settings().model_copy(update={"cors_allowed_origins": [DESKTOP]})
    with TestClient(create_app(settings)) as test_client:
        yield test_client


def test_origins_are_read_from_comma_separated_env(monkeypatch):
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", f" {DESKTOP}/ , https://app.example,")

    settings = Settings(_env_file=None)  # pyright: ignore[reportCallIssue]
    assert settings.cors_allowed_origins == [DESKTOP, "https://app.example"]


def test_origins_default_to_empty():
    assert get_settings().cors_allowed_origins == []


def test_wildcard_origin_is_rejected(monkeypatch):
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "*")

    with pytest.raises(ValidationError, match="CORS_ALLOWED_ORIGINS"):
        Settings(_env_file=None)  # pyright: ignore[reportCallIssue]


def test_no_cors_headers_when_not_configured(client):
    response = client.get("/api/health", headers={"Origin": DESKTOP})

    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers
    preflight = client.options("/api/v1/auth/login", headers={"Origin": DESKTOP, **PREFLIGHT})
    assert "access-control-allow-origin" not in preflight.headers


def test_allowed_origin_preflight_and_request(cors_client):
    preflight = cors_client.options("/api/v1/auth/login", headers={"Origin": DESKTOP, **PREFLIGHT})

    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == DESKTOP
    assert "POST" in preflight.headers["access-control-allow-methods"]
    allowed_headers = preflight.headers["access-control-allow-headers"].lower()
    assert "authorization" in allowed_headers
    # Bearer 令牌，不用 Cookie。
    assert "access-control-allow-credentials" not in preflight.headers

    response = cors_client.get("/api/health", headers={"Origin": DESKTOP})
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == DESKTOP


def test_error_responses_carry_cors_headers(cors_client):
    """错误响应也要带 CORS 头，否则桌面端读不到错误码。"""
    response = cors_client.get("/api/does-not-exist", headers={"Origin": DESKTOP})

    assert response.status_code == 404
    assert response.headers["access-control-allow-origin"] == DESKTOP


def test_other_origin_is_not_allowed(cors_client):
    preflight = cors_client.options("/api/v1/auth/login", headers={"Origin": OTHER, **PREFLIGHT})

    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in preflight.headers

    response = cors_client.get("/api/health", headers={"Origin": OTHER})
    assert "access-control-allow-origin" not in response.headers
