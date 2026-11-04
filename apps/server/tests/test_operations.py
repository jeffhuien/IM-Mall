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
