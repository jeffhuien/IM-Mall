from app.core.config import Settings


def test_health_does_not_touch_database(client):
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers["X-Request-ID"]


def test_unknown_route_uses_error_envelope(client):
    response = client.get("/api/does-not-exist")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "http_error"


def test_settings_reject_non_aiomysql_url():
    try:
        Settings(database_url="sqlite:///x.db", session_secret="x" * 32)
    except ValueError as exc:
        assert "mysql+aiomysql" in str(exc)
    else:
        raise AssertionError("non-aiomysql DATABASE_URL should be rejected")
