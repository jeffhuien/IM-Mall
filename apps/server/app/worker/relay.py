"""转发器（docs/design/P3-01 第 4 节）：把 outbox 中未发布的事件发到 RabbitMQ。

一轮：在一个事务里 FOR UPDATE SKIP LOCKED 取一批，逐条发布并等待 broker 确认，把已确认的标记为
已发布，提交。多个 worker 同时运行时各取不同的行。发布后、提交前崩溃会让这些事件再发一次，
由消费端幂等处理（至少一次投递）。
"""

import asyncio
import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractExchange
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.events.models import OutboxEvent
from app.events.types import Envelope, EventType

logger = logging.getLogger("im_mall.worker")

BACKOFF_MAX_SECONDS = 30.0
BACKLOG_CHECK_SECONDS = 60.0
BACKLOG_WARN_SECONDS = 300.0


@dataclass(frozen=True)
class Backlog:
    count: int
    oldest_seconds: float | None


async def outbox_backlog(db: AsyncSession, now: datetime | None = None) -> Backlog:
    """未发布事件的数量和最早一条的年龄（转发器积压提醒、queue status 共用）。"""
    count, oldest = (
        await db.execute(
            select(func.count(), func.min(OutboxEvent.created_at)).where(
                OutboxEvent.published_at.is_(None)
            )
        )
    ).one()
    if oldest is None:
        return Backlog(count, None)
    if oldest.tzinfo is None:
        oldest = oldest.replace(tzinfo=UTC)
    return Backlog(count, ((now or datetime.now(UTC)) - oldest).total_seconds())


def build_message(event: OutboxEvent) -> aio_pika.Message:
    envelope = Envelope(
        id=event.id,
        type=EventType(event.event_type),
        occurred_at=event.created_at,
        request_id=event.request_id,
        payload=event.payload,
    )
    return aio_pika.Message(
        body=envelope.model_dump_json(by_alias=True).encode(),
        content_type="application/json",
        message_id=str(event.id),
        type=event.event_type,
        timestamp=event.created_at,
        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
    )


class Relay:
    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        exchange: AbstractExchange,
        *,
        batch_size: int,
        poll_seconds: float,
    ):
        self.session_factory = session_factory
        self.exchange = exchange
        self.batch_size = batch_size
        self.poll_seconds = poll_seconds

    async def run_once(self) -> int:
        """转发一批，返回本批取到的条数；发布中途失败时先提交已确认的，再抛出异常。"""
        error: Exception | None = None
        published: list[UUID] = []
        async with self.session_factory() as db, db.begin():
            rows = (
                await db.scalars(
                    select(OutboxEvent)
                    .where(OutboxEvent.published_at.is_(None))
                    .order_by(OutboxEvent.id)
                    .limit(self.batch_size)
                    .with_for_update(skip_locked=True)
                )
            ).all()
            for row in rows:
                try:
                    # mandatory=False：没有队列绑定的事件类型被 broker 丢弃，也算已发布。
                    await self.exchange.publish(build_message(row), routing_key=row.event_type)
                except Exception as exc:
                    error = exc
                    break
                published.append(row.id)
            if published:
                await db.execute(
                    update(OutboxEvent)
                    .where(OutboxEvent.id.in_(published))
                    .values(published_at=datetime.now(UTC))
                )
        if published:
            logger.debug("outbox_published count=%d", len(published))
        if error is not None:
            raise error
        return len(rows)

    async def run(self) -> None:
        backoff = 1.0
        next_backlog_check = time.monotonic() + BACKLOG_CHECK_SECONDS
        while True:
            try:
                claimed = await self.run_once()
                backoff = 1.0
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "outbox_publish_failed error=%s retry_in=%s", type(exc).__name__, backoff
                )
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, BACKOFF_MAX_SECONDS)
                continue
            if time.monotonic() >= next_backlog_check:
                next_backlog_check = time.monotonic() + BACKLOG_CHECK_SECONDS
                await self._check_backlog()
            if claimed < self.batch_size:
                await asyncio.sleep(self.poll_seconds)

    async def _check_backlog(self) -> None:
        try:
            async with self.session_factory() as db:
                backlog = await outbox_backlog(db)
        except Exception as exc:
            logger.warning("outbox_backlog_check_failed error=%s", type(exc).__name__)
            return
        if backlog.oldest_seconds is not None and backlog.oldest_seconds > BACKLOG_WARN_SECONDS:
            logger.warning(
                "outbox_backlog count=%d oldest_seconds=%d",
                backlog.count,
                round(backlog.oldest_seconds),
            )
