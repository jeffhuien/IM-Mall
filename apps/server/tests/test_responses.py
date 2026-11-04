"""统一响应结构、错误码与 requestId（docs/engineering/接口规范.md 第 3、5 节）。"""

import re

import pytest
from fastapi.testclient import TestClient

from app.core.error_codes import ErrorCode
from app.main import create_app
from app.scripts.export_error_codes import OUTPUT, render_typescript


def _assert_envelope(response, code: ErrorCode) -> dict:
    body = response.json()
    assert set(body) == {"code", "data", "msg", "requestId"}
    assert response.status_code == code.http_status
    assert body["code"] == code
    assert body["msg"] == code.default_msg
    assert body["requestId"] == response.headers["X-Request-ID"]
    return body


def test_unknown_route(client):
    body = _assert_envelope(client.get("/api/does-not-exist"), ErrorCode.NOT_FOUND)

    assert body["data"] is None


def test_method_not_allowed_keeps_allow_header(client):
    response = client.delete("/api/health")

    _assert_envelope(response, ErrorCode.METHOD_NOT_ALLOWED)
    assert response.headers["Allow"] == "GET"


def test_malformed_json_is_bad_request(client):
    response = client.post(
        "/api/v1/auth/login", content=b"{bad", headers={"Content-Type": "application/json"}
    )

    assert response.status_code == 400
    assert response.json()["code"] == ErrorCode.BAD_REQUEST


def test_unexpected_exception_hides_details():
    app = create_app()

    @app.get("/api/boom")
    async def boom():
        raise RuntimeError("database password is hunter2")

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/api/boom", headers={"X-Request-ID": "trace-500"})

    body = _assert_envelope(response, ErrorCode.INTERNAL_ERROR)
    assert body["requestId"] == "trace-500"
    assert "hunter2" not in response.text


def test_valid_request_id_is_reused(client):
    response = client.get("/api/health", headers={"X-Request-ID": "trace-Abc_123"})

    assert response.headers["X-Request-ID"] == "trace-Abc_123"
    assert response.json()["requestId"] == "trace-Abc_123"


@pytest.mark.parametrize("incoming", ["has space", "x" * 65, "line\tbreak", "a;b=c", "../etc"])
def test_invalid_request_id_is_replaced(client, incoming):
    response = client.get("/api/health", headers={"X-Request-ID": incoming})

    assert re.fullmatch(r"[0-9a-f]{32}", response.headers["X-Request-ID"])


def test_error_code_prefix_is_the_http_status():
    for code in ErrorCode:
        if code is ErrorCode.OK:
            continue
        assert len(str(int(code))) == 6, code
        assert 400 <= code.http_status <= 599, code
        assert code.default_msg, code


def test_framework_status_maps_to_generic_code():
    assert ErrorCode.for_http_status(404) is ErrorCode.NOT_FOUND
    assert ErrorCode.for_http_status(418) is ErrorCode.BAD_REQUEST
    assert ErrorCode.for_http_status(504) is ErrorCode.INTERNAL_ERROR


def test_frontend_error_codes_are_up_to_date():
    # 失败时执行：cd apps/server && uv run python -m app.scripts.export_error_codes
    assert OUTPUT.read_bytes().decode("utf-8").replace("\r\n", "\n") == render_typescript()
