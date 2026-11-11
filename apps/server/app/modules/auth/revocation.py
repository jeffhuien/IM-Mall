"""access token 按登录会话吊销（docs/design/P1-01 2.9 节，ADR-007）。

access token 不落库，吊销登录会话时按 sid 在 Redis 中写一个标记，保留到该会话签发的 access token
全部自然过期（access token 的有效期）。resolve_user() 校验 JWT 后检查这个标记。

数据库是事实来源：调用方先提交 auth_sessions 的吊销，再调用 revoke_access()。Redis 故障时两边都退化
为引入 Redis 之前的行为（已签发的 access token 最长 15 分钟后自然失效），不让接口失败
（Redis 使用规范第 4 节：放行）。
"""

import logging
from collections.abc import Sequence
from uuid import UUID

from app.core.redis import Redis, RedisError
from app.modules.auth.models import RevokedReason
from app.modules.realtime.control import CONTROL_CHANNEL, revoke_session_message

logger = logging.getLogger("im_mall.auth")

KEY_PREFIX = "im:auth:revoked:"


def revoked_key(session_id: UUID) -> str:
    return f"{KEY_PREFIX}{session_id}"


def _ids(session_ids: Sequence[UUID]) -> str:
    return ",".join(str(session_id) for session_id in session_ids)


async def revoke_access(
    redis: Redis, session_ids: Sequence[UUID], ttl_seconds: int, *, reason: RevokedReason
) -> None:
    """对每个 sid 写入吊销标记（SET ... EX ttl_seconds），并在控制频道发布 revoke_session，
    由各 API 进程断开该会话的 Socket.IO 连接。

    写入失败只记录 ERROR 日志，不抛出：吊销已经提交到数据库，refresh token 已无法使用。
    """
    if not session_ids:
        return
    try:
        # 一次往返完成；不需要事务，标记与控制消息各自独立生效。
        async with redis.pipeline(transaction=False) as pipe:
            for session_id in session_ids:
                pipe.set(revoked_key(session_id), 1, ex=ttl_seconds)
                pipe.publish(CONTROL_CHANNEL, revoke_session_message(session_id))
            await pipe.execute()
    except RedisError as exc:
        logger.error(
            "auth_revoke_cache_failed session_ids=%s error=%s",
            _ids(session_ids),
            type(exc).__name__,
        )
        return
    logger.info("auth_access_revoked session_ids=%s reason=%s", _ids(session_ids), reason)


async def is_revoked(redis: Redis, session_id: UUID) -> bool:
    """Redis 不可用时按未吊销处理并记录 ERROR 日志，不让整个 API 因 Redis 故障而不可用。"""
    try:
        return await redis.exists(revoked_key(session_id)) > 0
    except RedisError as exc:
        logger.error("auth_revoke_check_failed error=%s", type(exc).__name__)
        return False
