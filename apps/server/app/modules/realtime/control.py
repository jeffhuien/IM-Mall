"""进程间控制频道 im:realtime:control（docs/design/P1-04 3.7 节）。

AsyncRedisManager 的广播只能把事件发给客户端，不能让其他进程执行服务端操作（如断开某个连接），
这类操作走这个频道。消息为 JSON，P1 只有 revoke_session 一种；未知的 type 记录 WARNING 后忽略。

发布方只需要一个 Redis 客户端（auth.revocation，包括在 API 进程之外运行的重置密码脚本）。
订阅方是每个 API 进程在 lifespan 中启动的 ControlListener。本模块是叶子模块，不依赖业务模块。
"""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any
from uuid import UUID

from redis.asyncio import Redis
from redis.exceptions import RedisError

logger = logging.getLogger("im_mall.realtime")

CONTROL_CHANNEL = "im:realtime:control"
REVOKE_SESSION = "revoke_session"

# 订阅断开后的重试间隔（秒），指数退避，最长 30 秒。
_BACKOFF_START = 1.0
_BACKOFF_MAX = 30.0

Handler = Callable[[dict[str, Any]], Awaitable[None]]


def revoke_session_message(session_id: UUID) -> str:
    """断开该登录会话的全部 Socket.IO 连接，无论连在哪个进程上。"""
    return json.dumps({"type": REVOKE_SESSION, "sessionId": str(session_id)})


class ControlListener:
    """订阅控制频道，把每条消息交给 handler；断线时按指数退避重新订阅。

    使用独立的 Redis 连接，不设读超时：订阅连接大部分时间都在等消息。
    """

    def __init__(self, redis_url: str, handler: Handler):
        self._redis_url = redis_url
        self._handler = handler
        self._task: asyncio.Task | None = None
        # 已订阅时置位，测试与启动流程据此确认“控制频道已订阅”。
        self.subscribed = asyncio.Event()

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="realtime-control-listener")

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run(self) -> None:
        backoff = _BACKOFF_START
        while True:
            client = Redis.from_url(
                self._redis_url, decode_responses=True, socket_connect_timeout=2
            )
            pubsub = client.pubsub(ignore_subscribe_messages=True)
            try:
                await pubsub.subscribe(CONTROL_CHANNEL)
                self.subscribed.set()
                backoff = _BACKOFF_START
                while True:
                    message = await pubsub.get_message(timeout=30.0)
                    if message is not None:
                        await self._dispatch(message.get("data"))
            except asyncio.CancelledError:
                raise
            except (RedisError, OSError) as exc:
                self.subscribed.clear()
                logger.warning("realtime_control_failed error=%s", type(exc).__name__)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, _BACKOFF_MAX)
            finally:
                await pubsub.aclose()
                await client.aclose()

    async def _dispatch(self, raw: Any) -> None:
        try:
            message = json.loads(raw)
            if not isinstance(message, dict):
                raise ValueError("control message must be an object")
        except (TypeError, ValueError) as exc:
            logger.warning("realtime_control_invalid error=%s", type(exc).__name__)
            return
        try:
            await self._handler(message)
        except Exception:
            # 处理失败不能让订阅任务退出，否则之后的控制消息都收不到。
            logger.exception("realtime_control_handler_failed type=%s", message.get("type"))
