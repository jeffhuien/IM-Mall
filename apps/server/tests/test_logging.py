"""日志：requestId 与 user_id 自动附加、text 与 json 两种格式、文件输出。

规则见 docs/engineering/日志规范.md。
"""

import io
import json
import logging
import re

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.logging import configure_logging
from app.main import create_app
from tests.helpers import known_captcha

probe_logger = logging.getLogger("im_mall.test_probe")


def _app_with_probe():
    app = create_app()

    @app.get("/api/log-probe")
    async def log_probe():
        probe_logger.info("probe_event detail=x")
        return {"ok": True}

    return app


@pytest.fixture
def capture():
    """把日志输出改到内存，测试结束后恢复默认配置。返回 (配置函数, 读取输出的函数)。"""
    stream = io.StringIO()

    def configure(**overrides):
        configure_logging(get_settings().model_copy(update=overrides), stream=stream)

    yield configure, stream.getvalue
    configure_logging(get_settings())


def _lines(output: str, needle: str) -> list[str]:
    return [line for line in output.splitlines() if needle in line]


def test_text_logs_carry_request_id(capture):
    configure, output = capture
    with TestClient(_app_with_probe()) as client:
        configure(log_format="text")
        client.get("/api/log-probe", headers={"X-Request-ID": "trace-text"})

    (probe,) = _lines(output(), "probe_event")
    assert "request_id=trace-text user_id=-" in probe
    (access,) = _lines(output(), "http_request")
    assert "request_id=trace-text" in access
    assert "path=/api/log-probe status_code=200" in access


def test_json_logs_are_one_object_per_line(capture):
    configure, output = capture
    with TestClient(_app_with_probe()) as client:
        configure(log_format="json")
        client.get("/api/log-probe", headers={"X-Request-ID": "trace-json"})

    records = [json.loads(line) for line in output().splitlines()]
    probe = next(record for record in records if record["message"].startswith("probe_event"))
    assert probe["request_id"] == "trace-json"
    assert probe["user_id"] is None
    assert probe["level"] == "INFO"
    assert probe["logger"] == "im_mall.test_probe"
    assert probe["time"].endswith("Z")


def test_unhandled_exception_is_logged_with_stack_and_request_id(capture):
    configure, output = capture
    app = create_app()

    @app.get("/api/boom")
    async def boom():
        raise RuntimeError("boom-detail")

    with TestClient(app, raise_server_exceptions=False) as client:
        configure(log_format="json")
        client.get("/api/boom", headers={"X-Request-ID": "trace-boom"})

    records = [json.loads(line) for line in output().splitlines()]
    error = next(record for record in records if record["message"].startswith("unhandled_error"))
    assert error["request_id"] == "trace-boom"
    assert "RuntimeError: boom-detail" in error["exc_info"]


def test_probe_paths_are_logged_at_debug(capture):
    configure, output = capture
    with TestClient(create_app()) as client:
        configure(log_level="INFO")
        client.get("/api/health")
        configure(log_level="DEBUG")
        client.get("/api/health", headers={"X-Request-ID": "trace-debug"})

    (access,) = _lines(output(), "path=/api/health")
    assert "DEBUG" in access
    assert "request_id=trace-debug" in access


def test_log_file_receives_the_same_records(capture, tmp_path):
    configure, _ = capture
    log_file = tmp_path / "logs" / "server.log"
    with TestClient(_app_with_probe()) as client:
        configure(log_file=log_file)
        client.get("/api/log-probe", headers={"X-Request-ID": "trace-file"})
    configure()  # 关闭文件 handler，Windows 上才能读取并清理临时目录

    assert "request_id=trace-file" in log_file.read_text(encoding="utf-8")


class _Terminal(io.StringIO):
    """假装是终端的输出流。"""

    def isatty(self) -> bool:
        return True


def _console_output(
    stream: io.StringIO,
    message: str = "probe_event conversation_id=c1 seq=3",
    level: int = logging.WARNING,
    **overrides,
) -> str:
    configure_logging(get_settings().model_copy(update=overrides), stream=stream)
    try:
        probe_logger.log(level, message)
    finally:
        configure_logging(get_settings())
    return stream.getvalue()


def test_terminal_output_is_colored_with_the_same_fields(monkeypatch):
    monkeypatch.delenv("NO_COLOR", raising=False)

    output = _console_output(_Terminal(), log_format="text")

    assert "\033[33mWARNING" in output  # 级别按严重程度着色
    assert "\033[1m\033[33mprobe_event" in output  # WARNING 的事件名加粗并用级别颜色
    assert "\033[2mconversation_id=\033[0mc1" in output  # key 变暗，值保持原样
    plain = re.sub(r"\033\[[0-9;]*m", "", output)
    expected = "WARNING im_mall.test_probe request_id=- user_id=- probe_event conversation_id=c1"
    assert expected in plain


@pytest.mark.parametrize(
    ("message", "red"),
    [
        ("http_request path=/x status_code=400 duration_ms=3", "400"),
        ("http_request path=/x status_code=500 duration_ms=3", "500"),
        ("socket_rejected code=401001 client_ip=127.0.0.1", "401001"),
    ],
)
def test_error_codes_are_red(monkeypatch, message, red):
    monkeypatch.delenv("NO_COLOR", raising=False)

    output = _console_output(_Terminal(), message, logging.INFO, log_format="text")

    assert f"\033[31m{red}\033[0m" in output


def test_success_status_code_is_not_red(monkeypatch):
    monkeypatch.delenv("NO_COLOR", raising=False)
    message = "http_request path=/x status_code=200 duration_ms=3"

    output = _console_output(_Terminal(), message, logging.INFO, log_format="text")

    assert "\033[2mstatus_code=\033[0m200 " in output


def test_no_color_when_not_a_terminal_or_no_color_is_set(monkeypatch):
    monkeypatch.delenv("NO_COLOR", raising=False)
    assert "\033[" not in _console_output(io.StringIO(), log_format="text")

    monkeypatch.setenv("NO_COLOR", "1")
    assert "\033[" not in _console_output(_Terminal(), log_format="text")


def test_uvicorn_access_log_is_replaced_by_application_access_log():
    configure_logging(get_settings())

    assert logging.getLogger("uvicorn.access").disabled
    assert logging.getLogger("uvicorn.error").propagate


@pytest.mark.db
def test_authenticated_request_logs_user_id_and_never_the_password(capture, create_user):
    configure, output = capture
    user = create_user("alice", "s3cret-password-xyz")
    with TestClient(create_app()) as client:
        configure(log_format="text")
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "alice",
                "password": "s3cret-password-xyz",
                "captcha": known_captcha(client),
            },
            headers={"X-Request-ID": "trace-login"},
        )
        tokens = login.json()["data"]
        client.get(
            "/api/v1/users/me",
            headers={
                "Authorization": f"Bearer {tokens['accessToken']}",
                "X-Request-ID": "trace-me",
            },
        )

    logs = output()
    (login_event,) = _lines(logs, "auth_login_succeeded")
    assert "request_id=trace-login" in login_event
    (me_access,) = _lines(logs, "path=/api/v1/users/me")
    assert f"request_id=trace-me user_id={user.id}" in me_access
    for secret in ("s3cret-password-xyz", tokens["accessToken"], tokens["refreshToken"]):
        assert secret not in logs
