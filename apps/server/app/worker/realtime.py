"""worker 推送实时事件（docs/design/P3-01 7.2 节）。

worker 不持有客户端连接：经 Redis 频道 im:socketio 发给每个 API 进程，由它们投递给本进程中在
对应个人房间里的连接。与 API 的 SocketIOPublisher 实现同一个 RealtimePublisher 接口，业务代码在
两边写法一致。只在事务提交之后调用（TaskContext.after_commit）。
"""

from collections.abc import Sequence
from typing import Any
from uuid import UUID

import socketio

from app.modules.realtime.server import SOCKETIO_CHANNEL, user_room


class ExternalRealtimePublisher:
    def __init__(self, redis_url: str):
        self._manager = socketio.AsyncRedisManager(
            redis_url, channel=SOCKETIO_CHANNEL, write_only=True
        )

    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        await self._manager.emit(event, data, namespace="/", room=user_room(user_id))

    async def to_users(
        self,
        user_ids: Sequence[UUID],
        event: str,
        data: dict[str, Any],
        *,
        skip_sid: str | None = None,
    ) -> None:
        # 房间列表一次发出，同一个连接只收到一次（API 端按连接去重）。
        await self._manager.emit(
            event, data, namespace="/", room=[user_room(uid) for uid in user_ids]
        )
