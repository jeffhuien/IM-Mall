"""在后台线程中运行真实的 uvicorn 服务，供 Socket.IO 测试用客户端连接（docs/design/P1-04 8.1 节）。

每个 LiveServer 是一个独立的 create_asgi_app()：自己的 FastAPI、AsyncServer 与事件循环，
共用测试用的 MySQL 与 Redis。启动两个即可模拟两个 API 进程。
"""

import threading
import time

import uvicorn
from fastapi import FastAPI

from app.core.config import Settings
from app.main import create_asgi_app
from app.modules.realtime.server import RealtimeServer

_START_TIMEOUT = 15.0


class LiveServer:
    def __init__(self, settings: Settings | None = None):
        self.asgi_app = create_asgi_app(settings)
        config = uvicorn.Config(
            self.asgi_app,
            host="127.0.0.1",
            port=0,  # 随机端口
            lifespan="on",
            # 沿用应用自己的日志配置，不让 uvicorn 覆盖。
            log_config=None,
            access_log=False,
        )
        self._server = uvicorn.Server(config)
        self._thread = threading.Thread(target=self._server.run, daemon=True)
        self.port = 0

    @property
    def app(self) -> FastAPI:
        return self.asgi_app.other_asgi_app

    @property
    def realtime(self) -> RealtimeServer:
        return self.app.state.realtime_server

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> LiveServer:
        self._thread.start()
        deadline = time.monotonic() + _START_TIMEOUT
        while not self._server.started:
            if not self._thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("live server failed to start")
            time.sleep(0.02)
        self.port = self._server.servers[0].sockets[0].getsockname()[1]
        return self

    def stop(self) -> None:
        self._server.should_exit = True
        self._thread.join(timeout=_START_TIMEOUT)
