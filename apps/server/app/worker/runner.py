"""worker 的启动与停止（docs/design/P3-01 7.1 节）。

启动：连接 MySQL、Redis、RabbitMQ（connect_robust：断线自动重连并恢复消费）→ 声明拓扑 →
各任务的消费者 → 转发器 → 心跳。停止：先停止接收新消息，等进行中的处理，再停转发器、关连接。
"""

import asyncio
import logging
from collections.abc import Sequence
from contextlib import suppress
from pathlib import Path

import aio_pika
from aio_pika.abc import AbstractRobustConnection

from app.core.config import Settings
from app.core.redis import create_redis
from app.core.storage import Storage
from app.db.session import create_engine, create_session_factory
from app.worker.consumer import Consumer
from app.worker.framework import Task, WorkerDeps, registered_tasks
from app.worker.realtime import ExternalRealtimePublisher
from app.worker.relay import Relay
from app.worker.scheduler import Scheduler
from app.worker.topology import Names, declare, declare_exchange

logger = logging.getLogger("im_mall.worker")

HEARTBEAT_SECONDS = 10.0
# 小于 compose 的 stop_grace_period（30 秒），与 API 的优雅退出时间一致。
STOP_GRACE_SECONDS = 20.0


class WorkerConfigError(Exception):
    """配置不允许启动 worker。"""


def check_settings(settings: Settings) -> str:
    if not settings.queue_enabled:
        raise WorkerConfigError("QUEUE_ENABLED=false：没有启用异步任务，worker 不启动")
    if settings.rabbitmq_url is None:
        raise WorkerConfigError("缺少 RABBITMQ_URL")
    return settings.rabbitmq_url.get_secret_value()


class Worker:
    def __init__(
        self,
        settings: Settings,
        tasks: Sequence[Task] | None = None,
        *,
        relay: bool = True,
        heartbeat: bool = True,
        scheduler: bool = True,
    ):
        self.settings = settings
        self.rabbitmq_url = check_settings(settings)
        self.tasks = list(tasks) if tasks is not None else registered_tasks()
        self.names = Names(settings.queue_prefix)
        self.with_relay = relay
        self.with_heartbeat = heartbeat
        self.with_scheduler = scheduler
        self.engine = create_engine(settings)
        self.deps = WorkerDeps(
            settings=settings,
            session_factory=create_session_factory(self.engine),
            redis=create_redis(settings),
            realtime=ExternalRealtimePublisher(settings.redis_url),
            storage=Storage(settings) if settings.storage_enabled else None,
        )
        self.connection: AbstractRobustConnection | None = None
        self.consumers: list[Consumer] = []
        self._background: list[asyncio.Task[None]] = []

    async def start(self) -> None:
        self.connection = await aio_pika.connect_robust(self.rabbitmq_url)
        setup = await self.connection.channel()
        await declare(setup, self.names, self.tasks)
        await setup.close()

        # 每个任务一个 channel，各自的 prefetch 互不影响；channel 默认开启 publisher confirms。
        for task in self.tasks:
            consumer = Consumer(self.deps, task, self.names, await self.connection.channel())
            await consumer.start()
            self.consumers.append(consumer)

        if self.with_relay:
            relay_channel = await self.connection.channel()
            relay = Relay(
                self.deps.session_factory,
                await declare_exchange(relay_channel, self.names),
                batch_size=self.settings.outbox_batch_size,
                poll_seconds=self.settings.outbox_poll_seconds,
            )
            self._background.append(asyncio.create_task(relay.run()))
        if self.with_scheduler:
            # 定时清理（P3-05）：每个 worker 都运行，Redis 锁保证每天只投递一次。
            scheduler = Scheduler(self.deps.session_factory, self.deps.redis)
            self._background.append(asyncio.create_task(scheduler.run()))
        if self.with_heartbeat:
            self._background.append(
                asyncio.create_task(_heartbeat(self.settings.worker_heartbeat_file))
            )
        logger.info(
            "worker_started tasks=%s prefix=%s relay=%s scheduler=%s",
            ",".join(t.name for t in self.tasks),
            self.names.prefix,
            self.with_relay,
            self.with_scheduler,
        )

    async def stop(self, grace: float = STOP_GRACE_SECONDS) -> None:
        await asyncio.gather(*(c.stop(grace) for c in self.consumers))
        for running in self._background:
            running.cancel()
        for running in self._background:
            with suppress(asyncio.CancelledError):
                await running
        if self.connection is not None:
            await self.connection.close()
        await self.deps.redis.aclose()
        await self.engine.dispose()
        logger.info("worker_stopped")


async def _heartbeat(path: Path) -> None:
    while True:
        try:
            await asyncio.to_thread(path.touch)
        except OSError as exc:
            logger.warning("worker_heartbeat_failed error=%s", type(exc).__name__)
        await asyncio.sleep(HEARTBEAT_SECONDS)
