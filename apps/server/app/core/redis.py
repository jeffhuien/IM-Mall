"""Redis 客户端与不可用时的统一处理，规则见 docs/engineering/Redis使用规范.md。"""

import logging

from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError

__all__ = ["Redis", "RedisError", "create_redis", "redis_unavailable"]

logger = logging.getLogger("im_mall.redis")

# Redis 不可用时请求快速失败，而不是卡住（规范第 2 节）。
_TIMEOUT_SECONDS = 2


def create_redis(settings: Settings) -> Redis:
    """创建客户端；内部是连接池，全进程共用。首次执行命令时才建立连接。"""
    return Redis.from_url(
        settings.redis_url,
        decode_responses=True,
        socket_timeout=_TIMEOUT_SECONDS,
        socket_connect_timeout=_TIMEOUT_SECONDS,
    )


def redis_unavailable(operation: str, exc: Exception) -> AppError:
    """用于规范第 4 节中“拒绝”的用途：记录日志，返回 503000，由调用方抛出。"""
    logger.error("redis_unavailable operation=%s error=%s", operation, type(exc).__name__)
    return AppError(ErrorCode.SERVICE_UNAVAILABLE)
