import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import Settings

VALID_URL = "mysql+aiomysql://u:p@127.0.0.1:3306/db"


def test_health_does_not_touch_database(client):
    response = client.get("/api/health")

    assert response.status_code == 200
    body = response.json()
    assert body == {
        "code": 0,
        "data": {"status": "ok"},
        "msg": "ok",
        "requestId": response.headers["X-Request-ID"],
    }


def test_settings_reject_non_aiomysql_url():
    try:
        Settings(database_url="sqlite:///x.db", jwt_secret=SecretStr("x" * 32))
    except ValueError as exc:
        assert "mysql+aiomysql" in str(exc)
    else:
        raise AssertionError("non-aiomysql DATABASE_URL should be rejected")


def test_settings_reject_short_jwt_secret():
    with pytest.raises(ValidationError, match="jwt_secret"):
        Settings(database_url=VALID_URL, jwt_secret=SecretStr("x" * 31))


@pytest.mark.db
def test_ready_checks_database_and_redis(client):
    response = client.get("/api/ready")

    assert response.status_code == 200
    assert response.json()["data"] == {"status": "ready", "database": "ok", "redis": "ok"}


@pytest.mark.db
def test_ready_returns_503_when_redis_is_unavailable():
    from fastapi.testclient import TestClient

    from app.core.config import get_settings
    from app.main import create_app

    settings = get_settings().model_copy(update={"redis_url": "redis://127.0.0.1:1/0"})
    with TestClient(create_app(settings)) as dead_client:
        response = dead_client.get("/api/ready")

    assert response.status_code == 503
    body = response.json()
    assert body["code"] == 503000
    assert body["msg"] == "依赖服务不可用：Redis"
    assert body["data"] == {"database": "ok", "redis": "unavailable"}


def test_settings_reject_non_redis_url():
    with pytest.raises(ValidationError, match="REDIS_URL"):
        Settings(database_url=VALID_URL, jwt_secret=SecretStr("x" * 32), redis_url="http://x")
