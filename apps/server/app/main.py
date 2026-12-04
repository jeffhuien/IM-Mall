"""应用入口：`uvicorn app.main:app`。

app 是 Socket.IO 与 FastAPI 合在一起的 ASGI 应用：/api/socket.io 交给 Socket.IO，其余交给 FastAPI。
REST 测试直接用 create_app() 返回的 FastAPI 应用；实时通信测试用 create_asgi_app() 启动真实服务。
"""

import asyncio
import logging
import re
import time
from contextlib import asynccontextmanager, suppress
from uuid import uuid4

import socketio
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from app.api.router import api_router
from app.core.config import Settings, get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging
from app.core.rate_limit import SlidingWindowLimiter
from app.core.redis import create_redis
from app.core.request_context import request_id_var, user_id_var
from app.core.storage import Storage
from app.db.session import create_engine, create_session_factory
from app.events.outbox import Outbox
from app.modules.auth.context import create_auth_context
from app.modules.integrations.mksaas.worker import run_mall_sync
from app.modules.realtime.presence import Presence
from app.modules.realtime.server import SOCKETIO_PATH, RealtimeServer, SocketIOPublisher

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
        app.state.rate_limiter = SlidingWindowLimiter(app.state.redis)
        app.state.presence = Presence(app.state.redis)
        # 文件存储（docs/design/P2-01）：未开启时为 None，上传接口返回 503000，其余功能不受影响。
        # 创建客户端不连接 MinIO，MinIO 不可用也不影响启动。
        app.state.storage = Storage(settings) if settings.storage_enabled else None
        app.state.auth = create_auth_context(settings, app.state.redis)
        # 业务事务里写 outbox 事件（docs/design/P3-01）；QUEUE_ENABLED=false 时不写。
        app.state.outbox = Outbox(settings.queue_enabled)
        # 业务模块经它投递实时事件（经 Redis 到达所有进程）；测试可以替换为记录调用的假实现。
        app.state.realtime = SocketIOPublisher(realtime.sio)
        realtime.start()
        # 用户表同步的后台补偿任务；未开启时完全不启动（测试与不带商城的部署）。
        mall_sync_task = (
            asyncio.create_task(run_mall_sync(app)) if settings.mall_sync_enabled else None
        )
        app.state.mall_sync_task = mall_sync_task
        try:
            yield
        finally:
            if mall_sync_task is not None:
                mall_sync_task.cancel()
                with suppress(asyncio.CancelledError):
                    await mall_sync_task
            await realtime.stop()
            await app.state.redis.aclose()
            await engine.dispose()

    app = FastAPI(
        title="IM Mall API",
        version="0.1.0",
        lifespan=lifespan,
        openapi_url=None if settings.is_production else "/api/openapi.json",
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

    # 桌面端等不同源的客户端（docs/PRD/02-多端规划.md 第 4 节）。
    # 后添加的中间件在外层，错误响应也带 CORS 头。认证用 Bearer 令牌，不用 Cookie，
    # 所以不开启 allow_credentials。Socket.IO 的来源检查见 RealtimeServer。
    if settings.cors_allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_allowed_origins,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    register_exception_handlers(app)
    app.include_router(api_router)
    # Socket.IO 服务与事件处理；挂载由 create_asgi_app() 完成。lifespan 中开始订阅控制频道。
    realtime = RealtimeServer(app, settings)
    app.state.sio = realtime.sio
    app.state.realtime_server = realtime
    return app


def create_asgi_app(settings: Settings | None = None) -> socketio.ASGIApp:
    """Socket.IO 与 FastAPI 合在一起：/api/socket.io 交给 Socket.IO，其余请求交给 FastAPI。

    没有给 ASGIApp 设置 on_startup/on_shutdown，lifespan 事件转发给 FastAPI。
    """
    fastapi_app = create_app(settings)
    return socketio.ASGIApp(
        fastapi_app.state.sio, other_asgi_app=fastapi_app, socketio_path=SOCKETIO_PATH
    )


app = create_asgi_app()
