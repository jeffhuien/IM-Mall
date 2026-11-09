"""业务模块发送实时事件的唯一入口（PRD 4.2）。

P1-05 之前接入 NoopPublisher；P1-05 换成 Socket.IO 实现，业务代码不变。
事件在事务提交之后投递；投递失败不影响接口返回，数据已经提交，对方下次拉取时仍能看到。
"""

import logging
from typing import Any, Protocol
from uuid import UUID

logger = logging.getLogger("im_mall.realtime")


class RealtimePublisher(Protocol):
    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        """向该用户的个人房间投递事件。用户不在线时直接丢弃。"""


class NoopPublisher:
    """P1-05 之前使用：只记 DEBUG 日志，不投递。"""

    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        logger.debug("realtime_noop user_id=%s event=%s", user_id, event)


async def publish(
    publisher: RealtimePublisher, user_id: UUID, event: str, data: dict[str, Any]
) -> None:
    """投递并吞掉异常：只记 WARNING，不让已提交的操作返回失败。"""
    try:
        await publisher.to_user(user_id, event, data)
    except Exception as exc:
        logger.warning(
            "realtime_publish_failed user_id=%s event=%s error=%s",
            user_id,
            event,
            type(exc).__name__,
        )
