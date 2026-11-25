"""消费一个任务队列（docs/design/P3-01 6.2、6.3 节）。

每条消息：解析 → 查是否处理过 → 执行 handler → 记录“已处理”并提交 → 执行提交后的回调 → ack。
失败时先把副本发到重试队列或死信队列，再 ack 原消息；两步之间崩溃会多一份副本，由幂等处理。
发副本本身失败（broker 出问题）时 nack 并重新入队。

aio-pika 的回调只负责为每条消息开一个任务就返回，所以同时处理的条数由 prefetch 决定；
停止时等这些任务结束。
"""

import asyncio
import logging
import time
from datetime import UTC, datetime
from typing import Any

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractIncomingMessage, AbstractQueue
from pydantic import ValidationError

from app.core.request_context import request_id_var
from app.events.models import ProcessedEvent
from app.events.types import Envelope
from app.worker.framework import (
    DuplicateEvent,
    Event,
    PermanentError,
    Task,
    TaskContext,
    WorkerDeps,
)
from app.worker.topology import Names

logger = logging.getLogger("im_mall.worker")

MAX_ERROR_LENGTH = 500
# 写进重试、死信副本头部的字段；dead replay 时清掉。
ATTEMPT_HEADER = "x-attempt"
LAST_ERROR_HEADER = "x-last-error"


def error_summary(exc: BaseException) -> str:
    text = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
    return text[:MAX_ERROR_LENGTH]


class Consumer:
    def __init__(self, deps: WorkerDeps, task: Task, names: Names, channel: AbstractChannel):
        self.deps = deps
        self.task = task
        self.names = names
        self.channel = channel
        self._queue: AbstractQueue | None = None
        self._consumer_tag: str | None = None
        self._inflight: set[asyncio.Task[None]] = set()

    async def start(self) -> None:
        await self.channel.set_qos(prefetch_count=self.task.prefetch)
        self._queue = await self.channel.get_queue(self.names.task_queue(self.task.name))
        self._consumer_tag = await self._queue.consume(self._on_message)

    async def stop(self, grace: float) -> None:
        """不再接收新消息，等进行中的处理最多 grace 秒；未完成的取消（不 ack，由 broker 重投）。"""
        if self._queue is not None and self._consumer_tag is not None:
            try:
                await self._queue.cancel(self._consumer_tag)
            except Exception as exc:
                logger.warning("worker_cancel_failed task=%s error=%s", self.task.name, exc)
        if self._inflight:
            _, pending = await asyncio.wait(self._inflight, timeout=grace)
            for running in pending:
                running.cancel()
            if pending:
                await asyncio.wait(pending)

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        running = asyncio.create_task(self.handle(message))
        self._inflight.add(running)
        running.add_done_callback(self._inflight.discard)

    async def handle(self, message: AbstractIncomingMessage) -> None:
        headers = message.headers or {}
        attempt = _int(headers.get(ATTEMPT_HEADER), 1)
        try:
            envelope = Envelope.model_validate_json(message.body)
            payload = envelope.parsed_payload()
        except (ValidationError, KeyError, ValueError) as exc:
            await self._fail(message, attempt, exc, permanent=True, event_id=message.message_id)
            return

        token = request_id_var.set(envelope.request_id or str(envelope.id))
        started = time.perf_counter()
        try:
            if await self._already_processed(envelope):
                self._log_duplicate(envelope)
                await message.ack()
                return
            ctx = TaskContext(deps=self.deps, task=self.task, event_id=envelope.id)
            event = Event(
                id=envelope.id,
                type=envelope.type,
                occurred_at=envelope.occurred_at,
                request_id=envelope.request_id,
                payload=payload,
                attempt=attempt,
            )
            try:
                await asyncio.wait_for(self._run(ctx, event), self.task.timeout)
            except DuplicateEvent:
                self._log_duplicate(envelope)
                await message.ack()
                return
            except PermanentError as exc:
                await self._fail(message, attempt, exc, permanent=True, event_id=str(envelope.id))
                return
            except Exception as exc:  # 包括超时
                await self._fail(message, attempt, exc, permanent=False, event_id=str(envelope.id))
                return
            await ctx.run_after_commit()
            await message.ack()
            logger.info(
                "task_done task=%s event_id=%s event_type=%s attempt=%d duration_ms=%d",
                self.task.name,
                envelope.id,
                envelope.type.value,
                attempt,
                round((time.perf_counter() - started) * 1000),
            )
        finally:
            request_id_var.reset(token)

    async def _run(self, ctx: TaskContext, event: Event[Any]) -> None:
        await self.task.handler(ctx, event)
        if not ctx.completed:
            async with ctx.complete():
                pass

    async def _already_processed(self, envelope: Envelope) -> bool:
        async with self.deps.session_factory() as db:
            found = await db.get(ProcessedEvent, (self.task.name, envelope.id))
            return found is not None

    def _log_duplicate(self, envelope: Envelope) -> None:
        logger.debug("task_duplicate task=%s event_id=%s", self.task.name, envelope.id)

    async def _fail(
        self,
        message: AbstractIncomingMessage,
        attempt: int,
        exc: BaseException,
        *,
        permanent: bool,
        event_id: str | None,
    ) -> None:
        summary = error_summary(exc)
        delays = self.task.retry_delays
        headers: dict[str, Any] = dict(message.headers or {})
        try:
            if not permanent and attempt <= len(delays):
                delay = delays[attempt - 1]
                headers[ATTEMPT_HEADER] = attempt + 1
                headers[LAST_ERROR_HEADER] = summary
                await self._publish_copy(
                    message, self.names.retry_queue(self.task.name, delay), headers
                )
                logger.warning(
                    "task_retry task=%s event_id=%s attempt=%d retry_in=%s error=%s",
                    self.task.name,
                    event_id,
                    attempt,
                    delay,
                    summary,
                )
            else:
                headers.update(
                    {
                        "x-task": self.task.name,
                        "x-attempts": attempt,
                        "x-error": summary,
                        "x-failed-at": datetime.now(UTC).isoformat(),
                    }
                )
                await self._publish_copy(message, self.names.dead_queue(self.task.name), headers)
                logger.error(
                    "task_dead task=%s event_id=%s attempts=%d error=%s",
                    self.task.name,
                    event_id,
                    attempt,
                    summary,
                )
        except Exception as publish_exc:
            logger.warning(
                "task_requeue task=%s event_id=%s error=%s",
                self.task.name,
                event_id,
                type(publish_exc).__name__,
            )
            await message.nack(requeue=True)
            return
        await message.ack()

    async def _publish_copy(
        self, message: AbstractIncomingMessage, queue_name: str, headers: dict[str, Any]
    ) -> None:
        copy = aio_pika.Message(
            body=message.body,
            headers=headers,
            content_type=message.content_type,
            message_id=message.message_id,
            type=message.type,
            timestamp=message.timestamp,
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        )
        await self.channel.default_exchange.publish(copy, routing_key=queue_name)


def _int(value: object, default: int) -> int:
    try:
        return int(value)  # type: ignore[arg-type]
    except TypeError, ValueError:
        return default
