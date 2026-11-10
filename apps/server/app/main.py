"""FastAPI 应用入口：`uvicorn app.main:app`。"""

import logging
import re
import time
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request

from app.api.router import api_router
from app.core.config import Settings, get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging
from app.core.redis import create_redis
from app.core.request_context import request_id_var, user_id_var
from app.db.session import create_engine, create_session_factory
from app.modules.auth.context import create_auth_context
from app.modules.realtime.publisher import NoopPublisher

logger = logging.getLogger("im_mall.http")

# 只沿用格式合规的 X-Request-ID，否则任意字符串会原样进入日志（日志注入）。
_REQUEST_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")
# 部署探针每隔几秒请求一次，访问日志降为 DEBUG，避免刷屏。
_PROBE_PATHS = frozenset({"/api/health", "/api/ready"})


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = create_engine(settings)
        app.state.settings = settings
        app.state.engine = engine
        app.state.session_factory = create_session_factory(engine)
        app.state.redis = create_redis(settings)
        app.state.auth = create_auth_context(settings, app.state.redis)
        # P1-04 换成 Socket.IO 实现。
        app.state.realtime = NoopPublisher()
        try:
            yield
        finally:
            await app.state.redis.aclose()
            await engine.dispose()

    app = FastAPI(
        title="IM Mall API",
        version="0.1.0",
        lifespan=lifespan,
        openapi_url="/api/openapi.json",
        docs_url=None if settings.is_production else "/api/docs",
        redoc_url=None,
    )

    @app.middleware("http")
    async def request_context_and_access_log(request: Request, call_next):
        incoming = request.headers.get("X-Request-ID", "")
        request_id = incoming if _REQUEST_ID.fullmatch(incoming) else uuid4().hex
        request.state.request_id = request_id
        request_id_var.set(request_id)
        started = time.perf_counter()
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            response.headers["X-Request-ID"] = request_id
            return response
        finally:
            # get_current_user 在下游任务中设置的 ContextVar 传不回这里，改从 request.state 读取。
            user_id_var.set(getattr(request.state, "user_id", None))
            path = request.url.path
            logger.log(
                logging.DEBUG if path in _PROBE_PATHS else logging.INFO,
                "http_request method=%s path=%s status_code=%s duration_ms=%d client_ip=%s",
                request.method,
                path,
                status_code,
                round((time.perf_counter() - started) * 1000),
                request.client.host if request.client else "-",
            )

    register_exception_handlers(app)
    app.include_router(api_router)
    return app


app = create_app()
