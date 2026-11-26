"""调度器（docs/design/P3-05 第 2 节）：每天北京时间 04:00 后投递一次清理任务。

每个 worker 都运行一个，每 60 秒检查一次；用 Redis 锁 im:ops:cleanup:{日期} 保证多个 worker
同一天只投递一次。投递就是写一条 outbox 事件，删除由队列中的 cleanup 任务执行。
worker 在 04:00 时没有运行、之后才启动的，当天仍会补一次。
"""

import asyncio
import logging
import os
import socket
from collections.abc import Callable
from datetime import UTC, datetime, time, timedelta, timezone

from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.redis import Redis
from app.events.outbox import Outbox
from app.events.types import CleanupPayload, EventType

logger = logging.getLogger("im_mall.worker")

# 固定 UTC+8（中国不使用夏令时），不依赖容器里的时区数据。
BEIJING = timezone(timedelta(hours=8), "Asia/Shanghai")
RUN_AT = time(4, 0)
CHECK_SECONDS = 60.0
LOCK_TTL_SECONDS = 3 * 24 * 3600


def lock_key(day: str) -> str:
    """Redis 使用规范 3.1 节登记的键：当天的清理已投递。"""
    return f"im:ops:cleanup:{day}"


def today(now: datetime) -> str:
    """北京时间的日期，如 2026-11-26。"""
    return now.astimezone(BEIJING).date().isoformat()


class Scheduler:
    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        redis: Redis,
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        worker_id: str | None = None,
    ):
        self.session_factory = session_factory
        self.redis = redis
        self.clock = clock
        self.worker_id = worker_id or f"{socket.gethostname()}:{os.getpid()}"
        self.outbox = Outbox(enabled=True)

    async def tick(self) -> bool:
        """检查一次；本次投递了清理任务时返回 True。"""
        now = self.clock()
        if now.astimezone(BEIJING).time() < RUN_AT:
            return False
        key = lock_key(today(now))
        try:
            acquired = await self.redis.set(key, self.worker_id, nx=True, ex=LOCK_TTL_SECONDS)
        except RedisError as exc:
            # 没有锁就不能投递，否则多个 worker 都会投递；下一轮再试。
            logger.warning("cleanup_schedule_skipped reason=redis error=%s", type(exc).__name__)
            return False
        if not acquired:
            return False
        try:
            async with self.session_factory() as db:
                event_id = self.outbox.add(
                    db, EventType.OPS_CLEANUP, CleanupPayload(trigger="schedule"), now=now
                )
                await db.commit()
        except Exception as exc:
            # 没写进去：释放锁，下一轮重试。
            logger.warning("cleanup_schedule_failed error=%s", type(exc).__name__)
            try:
                await self.redis.delete(key)
            except RedisError:
                logger.warning("cleanup_lock_release_failed day=%s", today(now))
            return False
        logger.info("cleanup_scheduled day=%s event_id=%s", today(now), event_id)
        return True

    async def run(self) -> None:
        while True:
            try:
                await self.tick()
            except Exception as exc:
                logger.warning("cleanup_schedule_error error=%s", type(exc).__name__)
            await asyncio.sleep(CHECK_SECONDS)
