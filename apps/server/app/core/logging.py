"""日志配置，规则见 docs/engineering/日志规范.md。

只记录业务 ID、阶段和耗时；不得记录密码、令牌、SSO 票据或完整的消息正文。
"""

import json
import logging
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


def _formatter(settings: Settings) -> logging.Formatter:
    if settings.log_format == "json":
        return JsonFormatter()
    return logging.Formatter(_TEXT_FORMAT)


def _install(handler: logging.Handler, name: str, settings: Settings) -> None:
    handler.name = _HANDLER_PREFIX + name
    handler.setFormatter(_formatter(settings))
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

    _install(logging.StreamHandler(stream or sys.stderr), "console", settings)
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
