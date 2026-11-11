"""业务模块发送实时事件的唯一入口（PRD 4.2）。

只按个人房间投递（docs/design/P1-04 3.1 节）：会话事件每次按成员表算出成员，投递到各成员的
个人房间，不使用会话房间。事件在事务提交之后投递；投递失败不影响接口返回，数据已经提交，
对方重连或下次拉取时按 seq 补齐。
"""

import logging
from collections.abc import Sequence
from typing import Any, Protocol
from uuid import UUID

logger = logging.getLogger("im_mall.realtime")


class RealtimePublisher(Protocol):
    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        """向该用户的个人房间投递事件。用户不在线时直接丢弃。"""

    async def to_users(
        self,
        user_ids: Sequence[UUID],
        event: str,
        data: dict[str, Any],
        *,
        skip_sid: str | None = None,
    ) -> None:
        """向这些用户的个人房间投递同一个事件，每个连接只收到一次；skip_sid 为发送消息的连接。"""


class NoopPublisher:
    """不需要实时连接的场景（如 REST 测试）使用：只记 DEBUG 日志，不投递。"""

    async def to_user(self, user_id: UUID, event: str, data: dict[str, Any]) -> None:
        logger.debug("realtime_noop user_id=%s event=%s", user_id, event)

    async def to_users(
        self,
        user_ids: Sequence[UUID],
        event: str,
        data: dict[str, Any],
        *,
        skip_sid: str | None = None,
    ) -> None:
        logger.debug("realtime_noop user_count=%s event=%s", len(user_ids), event)


def _failed(target: str, event: str, exc: Exception) -> None:
    logger.warning(
        "realtime_publish_failed target=%s event=%s error=%s", target, event, type(exc).__name__
    )


async def publish(
    publisher: RealtimePublisher, user_id: UUID, event: str, data: dict[str, Any]
) -> None:
    """投递给一个用户并吞掉异常：只记 WARNING，不让已提交的操作返回失败。"""
    try:
        await publisher.to_user(user_id, event, data)
    except Exception as exc:
        _failed("user", event, exc)


async def publish_to_users(
    publisher: RealtimePublisher,
    user_ids: Sequence[UUID],
    event: str,
    data: dict[str, Any],
    *,
    skip_sid: str | None = None,
) -> None:
    """投递给多个用户并吞掉异常，规则同 publish()。user_ids 为空时什么也不做。"""
    if not user_ids:
        return
    try:
        await publisher.to_users(user_ids, event, data, skip_sid=skip_sid)
    except Exception as exc:
        _failed("users", event, exc)
