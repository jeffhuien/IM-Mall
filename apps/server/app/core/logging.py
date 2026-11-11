"""日志配置，规则见 docs/engineering/日志规范.md。

只记录业务 ID、阶段和耗时；不得记录密码、令牌、SSO 票据或完整的消息正文。
"""

import json
import logging
import os
import re
import sys
from datetime import UTC, datetime
from logging.handlers import RotatingFileHandler
from typing import TextIO

from app.core.config import Settings
from app.core.request_context import request_id_var, user_id_var

# 本模块添加的 handler 都带这个名字前缀；重复配置时只替换它们，
# 不动其他 handler（如 pytest 的 caplog）。
_HANDLER_PREFIX = "im_mall."
_TEXT_FORMAT = (
    "%(asctime)s %(levelname)s %(name)s request_id=%(request_id)s user_id=%(user_id)s %(message)s"
)

# ---- 控制台颜色（ANSI 转义码） ----
_RESET = "\033[0m"
_BOLD = "\033[1m"
_DIM = "\033[2m"
_BLUE = "\033[34m"
_RED = "\033[31m"
_LEVEL_COLORS = {
    "DEBUG": "\033[36m",  # 青
    "INFO": "\033[32m",  # 绿
    "WARNING": "\033[33m",  # 黄
    "ERROR": "\033[31m",  # 红
    "CRITICAL": "\033[1;97;41m",  # 红底白字
}
# 业务日志的写法是“事件名 key=value ...”（日志规范第 3 节）：事件名加粗，key= 变暗，值保持正常亮度。
_EVENT = re.compile(r"^[a-z][a-z0-9_]*(?= |$)")
_FIELD = re.compile(r"(?<= )([a-z_][a-z0-9_]*=)(\S*)")
# 这些字段的值 ≥ 400 时标红：HTTP 状态码（status_code）与业务错误码（code，如 401001）。
_ERROR_CODE_KEYS = {"status_code=", "code="}


def _color_field(match: re.Match[str]) -> str:
    key, value = match.groups()
    if key in _ERROR_CODE_KEYS and value.isdigit() and int(value) >= 400:
        value = _RED + value + _RESET
    return _DIM + key + _RESET + value


class RequestContextFilter(logging.Filter):
    """给每条日志附加当前请求的 requestId 与用户 ID，业务代码不必手动传入。"""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_var.get()
        user_id = user_id_var.get()
        record.user_id = "-" if user_id is None else user_id
        return True


class JsonFormatter(logging.Formatter):
    """每条日志一行 JSON，便于以后接入日志收集（P4）。时间为 UTC。"""

    def format(self, record: logging.LogRecord) -> str:
        user_id = getattr(record, "user_id", "-")
        payload = {
            "time": datetime.fromtimestamp(record.created, UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", "-"),
            "user_id": None if user_id == "-" else user_id,
        }
        if record.exc_info:
            payload["exc_info"] = self.formatException(record.exc_info)
        if record.stack_info:
            payload["stack_info"] = self.formatStack(record.stack_info)
        return json.dumps(payload, ensure_ascii=False, default=str)


class ColorFormatter(logging.Formatter):
    """控制台用的彩色 text 格式，字段与 text 格式相同，只加颜色。

    级别按严重程度着色；时间、request_id、user_id 变暗；logger 名为蓝色；事件名加粗；
    WARNING 及以上的事件名也用级别颜色；status_code、code 的值 ≥ 400 时为红色；异常堆栈为红色。
    """

    def format(self, record: logging.LogRecord) -> str:
        color = _LEVEL_COLORS.get(record.levelname, "")
        message = _FIELD.sub(_color_field, record.getMessage())
        event_color = _BOLD + (color if record.levelno >= logging.WARNING else "")
        message = _EVENT.sub(lambda m: event_color + m.group(0) + _RESET, message, count=1)
        request_id = getattr(record, "request_id", "-")
        user_id = getattr(record, "user_id", "-")
        line = (
            f"{_DIM}{self.formatTime(record)}{_RESET} "
            f"{color}{record.levelname:<7}{_RESET} "
            f"{_BLUE}{record.name}{_RESET} "
            f"{_DIM}request_id={request_id} user_id={user_id}{_RESET} {message}"
        )
        if record.exc_info:
            line += f"\n{_RED}{self.formatException(record.exc_info)}{_RESET}"
        if record.stack_info:
            line += f"\n{self.formatStack(record.stack_info)}"
        return line


def _use_color(stream: TextIO) -> bool:
    """输出到终端时才加颜色；写文件、被管道收集（Docker、systemd）时不加。

    设置 NO_COLOR 环境变量可关闭（https://no-color.org）。
    """
    if os.environ.get("NO_COLOR") or not getattr(stream, "isatty", lambda: False)():
        return False
    if sys.platform == "win32":
        _enable_windows_ansi()
    return True


def _enable_windows_ansi() -> None:
    """Windows 控制台默认不解析 ANSI 转义码，为标准错误输出打开虚拟终端处理。失败时忽略。"""
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.GetStdHandle(-12)  # STD_ERROR_HANDLE
        mode = ctypes.c_uint32()
        if kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            # 0x0004：ENABLE_VIRTUAL_TERMINAL_PROCESSING
            kernel32.SetConsoleMode(handle, mode.value | 0x0004)
    except Exception:  # noqa: BLE001 - 只影响颜色，不能让日志配置失败
        pass


def _formatter(settings: Settings, *, color: bool = False) -> logging.Formatter:
    if settings.log_format == "json":
        return JsonFormatter()
    if color:
        return ColorFormatter()
    return logging.Formatter(_TEXT_FORMAT)


def _install(
    handler: logging.Handler, name: str, settings: Settings, *, color: bool = False
) -> None:
    handler.name = _HANDLER_PREFIX + name
    handler.setFormatter(_formatter(settings, color=color))
    handler.addFilter(RequestContextFilter())
    logging.getLogger().addHandler(handler)


def configure_logging(settings: Settings, stream: TextIO | None = None) -> None:
    """配置根 logger；可重复调用，每次替换上一次添加的 handler。stream 供测试捕获输出。"""
    root = logging.getLogger()
    for handler in list(root.handlers):
        if (handler.name or "").startswith(_HANDLER_PREFIX):
            root.removeHandler(handler)
            handler.close()
    root.setLevel(settings.log_level)

    console = stream or sys.stderr
    _install(logging.StreamHandler(console), "console", settings, color=_use_color(console))
    if settings.log_file is not None:
        settings.log_file.parent.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            settings.log_file,
            maxBytes=settings.log_file_max_mb * 1024 * 1024,
            backupCount=settings.log_file_backup_count,
            encoding="utf-8",
            delay=True,
        )
        _install(file_handler, "file", settings)

    # uvicorn 自带的日志改为交给根 logger，统一格式；访问日志由应用中间件输出（im_mall.http），
    # 关闭 uvicorn 自己的访问日志，避免一个请求记两条。
    for name in ("uvicorn", "uvicorn.error"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
    access_logger = logging.getLogger("uvicorn.access")
    access_logger.handlers.clear()
    access_logger.propagate = False
    access_logger.disabled = True

    # SQL 语句可能带业务数据，默认不输出；测试客户端的每个请求也不需要单独记录。
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)
