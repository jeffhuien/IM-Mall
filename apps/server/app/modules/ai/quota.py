"""每日次数上限（docs/design/P3-06 4.2 节）：每人每天、全站每天，按北京时间的日期计数。

两个计数在一个 Lua 脚本里完成（Redis 使用规范 3.2 节：写入与设置过期必须是同一次往返）：
先加个人计数，超限就不再加全站计数。Redis 不可用时由调用方按超限处理（额度是成本保护）。
"""

from datetime import datetime, timedelta, timezone
from enum import StrEnum
from uuid import UUID

from app.core.redis import Redis

_BEIJING = timezone(timedelta(hours=8))

TTL_SECONDS = 2 * 24 * 3600

_SCRIPT = """
local function bump(key)
  local value = redis.call('INCR', key)
  if value == 1 then redis.call('EXPIRE', key, ARGV[3]) end
  return value
end
if bump(KEYS[1]) > tonumber(ARGV[1]) then return 'user' end
if bump(KEYS[2]) > tonumber(ARGV[2]) then return 'all' end
return 'ok'
"""


class QuotaResult(StrEnum):
    OK = "ok"
    USER = "user"
    ALL = "all"


def user_key(user_id: UUID, day: str) -> str:
    return f"im:ai:quota:user:{user_id}:{day}"


def all_key(day: str) -> str:
    return f"im:ai:quota:all:{day}"


async def consume(
    redis: Redis, user_id: UUID, now: datetime, *, user_limit: int, global_limit: int
) -> QuotaResult:
    """记一次触发并返回是否超限。Redis 出错时抛出原异常。"""
    day = now.astimezone(_BEIJING).date().isoformat()
    result = await redis.eval(
        _SCRIPT, 2, user_key(user_id, day), all_key(day), user_limit, global_limit, TTL_SECONDS
    )  # pyright: ignore[reportGeneralTypeIssues]
    return QuotaResult(result)
