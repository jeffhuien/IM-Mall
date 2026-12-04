"""Socket.IO 服务端（docs/design/P1-04 第 3 节）。

- 与 FastAPI 挂在同一个 ASGI 应用中，路径 /api/socket.io，只接受 websocket 传输。
- AsyncRedisManager 经 Redis 频道 im:socketio 跨进程广播，API 可以多进程运行。
- 只用个人房间 user:{userId} 与吊销用的 session:{sessionId}，不用会话房间：会话事件每次按成员表
  投递到成员的个人房间（3.1 节）。客户端不能自行加入房间。
- 连接在 access token 到期时由服务端断开（error 401001）；登录会话被吊销时经控制频道立即断开
  （error 401002）。
- 在线状态：连接、断开时更新 Redis 中的记录，每 20 秒为本进程的连接续期（presence.py）。

事件处理函数见 handlers.py。处理函数通过创建时传入的 FastAPI 应用读取 app.state 中的依赖。
"""

import asyncio
import logging
from collections.abc import Callable, Coroutine, Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import socketio
from fastapi import FastAPI

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.modules.realtime import presence
from app.modules.realtime.control import REVOKE_SESSION, ControlListener
from app.modules.realtime.schemas import error_event

logger = logging.getLogger("im_mall.realtime")

SOCKETIO_PATH = "api/socket.io"
SOCKETIO_CHANNEL = "im:socketio"
# 单个数据包最大 64 KB，远大于 2000 字消息的载荷，避免超大包。
MAX_PACKET_BYTES = 64 * 1024

TOKEN_EXPIRED_MSG = "登录已过期"
SESSION_REVOKED_MSG = "登录已失效，请重新登录"

# python-socketio 的断开原因 → 日志中的 reason。
_REASONS = {
    socketio.AsyncServer.reason.CLIENT_DISCONNECT: "client",
    socketio.AsyncServer.reason.SERVER_DISCONNECT: "server",
}


def user_room(user_id: UUID | str) -> str:
    return f"user:{user_id}"


def session_room(session_id: UUID | str) -> str:
    return f"session:{session_id}"


def _origin_checker(allowed: list[str]) -> Callable[[str, dict[str, Any]], bool]:
    """Socket.IO 握手的来源检查：放行 CORS_ALLOWED_ORIGINS 中的来源，以及同源请求。

    python-socketio 默认只放行同源；改为传入来源列表后就不再放行同源，Web 端（同源代理）会连不上，
    所以这里按它的默认规则（Host 与 X-Forwarded-Proto/Host 组成的地址）补上同源判断。
    """

    def check(origin: str, environ: dict[str, Any]) -> bool:
        if origin in allowed:
            return True
        host = environ.get("HTTP_HOST")
        if not host:
            return False
        scheme = environ.get("wsgi.url_scheme", "http")
        same_origins = {f"{scheme}://{host}"}
        if "HTTP_X_FORWARDED_PROTO" in environ or "HTTP_X_FORWARDED_HOST" in environ:
            forwarded_scheme = environ.get("HTTP_X_FORWARDED_PROTO", scheme).split(",")[0].strip()
            forwarded_host = environ.get("HTTP_X_FORWARDED_HOST", host).split(",")[0].strip()
            same_origins.add(f"{forwarded_scheme}://{forwarded_host}")
        return origin in same_origins

    return check


class RealtimeServer:
    """一个 API 进程中的 Socket.IO 服务：AsyncServer、各连接的过期定时器、控制频道订阅。"""

    def __init__(self, app: FastAPI, settings: Settings):
        self.app = app
        self.sio = socketio.AsyncServer(
            async_mode="asgi",
            transports=["websocket"],
            # None 为 python-socketio 的默认行为：只放行同源。
            cors_allowed_origins=(
                _origin_checker(settings.cors_allowed_origins)
                if settings.cors_allowed_origins
                else None
            ),
            max_http_buffer_size=MAX_PACKET_BYTES,
            client_manager=socketio.AsyncRedisManager(settings.redis_url, channel=SOCKETIO_CHANNEL),
            logger=False,
            engineio_logger=False,
        )
        self.control = ControlListener(settings.redis_url, self._on_control)
        self._timers: dict[str, asyncio.Task] = {}
        # 服务端主动断开的原因（token_expired / revoked），disconnect 回调里写日志用。
        self._kick_reasons: dict[str, str] = {}
        # 本进程的连接 sid → 用户 ID，定时为它们的在线记录续期（presence.py）。
        self._connections: dict[str, UUID] = {}
        # 后台任务（续期循环、延迟的离线通知）：保留引用，避免被回收；停止时一并取消。
        self._tasks: set[asyncio.Task] = set()
        # 最后一个连接断开后，等多久仍没有连接才通知好友离线；测试可以调小。
        self.offline_grace = presence.OFFLINE_GRACE_SECONDS

        # 延迟导入：handlers 依赖业务模块，本模块被 main 导入时不应产生循环。
        from app.modules.realtime import handlers

        handlers.register(self)

    # ---- 生命周期 ----

    def start(self) -> None:
        """在 lifespan 中调用：开始订阅控制频道，开始为本进程的连接续期在线记录。"""
        self.control.start()
        self.spawn(self._refresh_presence())

    async def stop(self) -> None:
        await self.control.stop()
        for task in [*self._timers.values(), *self._tasks]:
            task.cancel()
        self._timers.clear()
        self._tasks.clear()

    def spawn(self, coro: Coroutine[Any, Any, None]) -> None:
        """在后台运行一个任务，结束后自动移除引用。"""
        task = asyncio.create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ---- 连接管理 ----

    def track(self, sid: str, user_id: UUID) -> None:
        """连接建立时调用：之后定时为它续期在线记录。"""
        self._connections[sid] = user_id

    def start_expiry_timer(self, sid: str, expires_at: datetime) -> None:
        self._timers[sid] = asyncio.create_task(self._expire(sid, expires_at))

    def forget(self, sid: str) -> str | None:
        """连接断开时调用：取消定时器、停止续期，返回服务端主动断开的原因（如果有）。"""
        self._connections.pop(sid, None)
        timer = self._timers.pop(sid, None)
        if timer is not None and timer is not asyncio.current_task():
            timer.cancel()
        return self._kick_reasons.pop(sid, None)

    async def _refresh_presence(self) -> None:
        while True:
            await asyncio.sleep(presence.REFRESH_SECONDS)
            await self.app.state.presence.refresh(list(self._connections.items()))

    async def _expire(self, sid: str, expires_at: datetime) -> None:
        delay = (expires_at - datetime.now(UTC)).total_seconds()
        await asyncio.sleep(max(0.0, delay))
        await self.kick(sid, ErrorCode.TOKEN_EXPIRED, TOKEN_EXPIRED_MSG, "token_expired")

    async def kick(self, sid: str, code: ErrorCode, msg: str, reason: str) -> None:
        """向本进程的一个连接发送 error 事件，再断开它。

        ignore_queue=True：连接就在本进程，直接发送，不经 Redis 绕一圈；
        否则 error 可能晚于断开到达。
        """
        self._kick_reasons[sid] = reason
        try:
            await self.sio.emit("error", error_event(code, msg), to=sid, ignore_queue=True)
        finally:
            await self.sio.disconnect(sid, ignore_queue=True)

    async def _on_control(self, message: dict[str, Any]) -> None:
        kind = message.get("type")
        if kind != REVOKE_SESSION:
            logger.warning("realtime_control_unknown type=%s", kind)
            return
        session_id = str(message.get("sessionId", ""))
        # 只返回本进程中的连接；其他进程各自处理自己的。
        sids = [sid for sid, _ in self.sio.manager.get_participants("/", session_room(session_id))]
        for sid in sids:
            await self.kick(sid, ErrorCode.TOKEN_INVALID, SESSION_REVOKED_MSG, "revoked")
        logger.info(
            "realtime_control_received type=%s session_id=%s disconnected=%s",
            kind,
            session_id,
            len(sids),
        )

    @staticmethod
    def disconnect_reason(sio_reason: str) -> str:
        return _REASONS.get(sio_reason, "transport")


class SocketIOPublisher:
    """RealtimePublisher 的 Socket.IO 实现，经 AsyncRedisManager 到达所有进程。"""

    def __init__(self, sio: socketio.AsyncServer):
        self._sio = sio

    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        await self._sio.emit(event, data, to=user_room(user_id))

    async def to_users(
        self,
        user_ids: Sequence[UUID],
        event: str,
        data: dict[str, Any],
        *,
        skip_sid: str | None = None,
    ) -> None:
        # 房间列表一次 emit，同一个连接只收到一次（python-socketio 按连接去重）。
        await self._sio.emit(
            event, data, to=[user_room(uid) for uid in user_ids], skip_sid=skip_sid
        )
