"""RabbitMQ 测试环境（docs/design/P3-01 第 10 节）：随机前缀隔离，结束时删除创建的交换机与队列。"""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any
from uuid import uuid4

import aio_pika

from app.core.config import Settings, get_settings
from app.events.types import EventType
from app.worker.framework import Task
from app.worker.runner import Worker
from app.worker.topology import Names

WAIT = 5.0


async def eventually(check: Callable[[], Any], within: float = WAIT) -> None:
    """轮询直到条件成立；check 可以是协程函数。"""
    deadline = asyncio.get_running_loop().time() + within
    while True:
        result = check()
        if isinstance(result, Awaitable):
            result = await result
        if result:
            return
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("条件在超时前没有成立")
        await asyncio.sleep(0.05)


def make_task(
    name: str,
    handler,
    *,
    retry_delays: Sequence[float] = (0.1, 0.1),
    prefetch: int = 10,
    timeout: float = 5,
) -> Task:
    return Task(
        name=name,
        events=(EventType.OPS_PING,),
        handler=handler,
        retry_delays=tuple(retry_delays),
        prefetch=prefetch,
        timeout=timeout,
    )


class MqEnv:
    def __init__(self, tmp_path: Path):
        self.prefix = f"t{uuid4().hex[:12]}"
        self.names = Names(self.prefix)
        self.settings: Settings = get_settings().model_copy(
            update={
                "queue_enabled": True,
                "queue_prefix": self.prefix,
                "outbox_poll_seconds": 0.05,
                "worker_heartbeat_file": tmp_path / "worker.heartbeat",
            }
        )
        assert self.settings.rabbitmq_url is not None
        self.url = self.settings.rabbitmq_url.get_secret_value()
        self.tasks: dict[str, Task] = {}
        self.workers: list[Worker] = []
        self._connection: aio_pika.abc.AbstractRobustConnection | None = None

    async def connection(self) -> aio_pika.abc.AbstractRobustConnection:
        if self._connection is None:
            self._connection = await aio_pika.connect_robust(self.url)
        return self._connection

    async def worker(self, tasks: Sequence[Task], **kwargs) -> Worker:
        for task in tasks:
            self.tasks[task.name] = task
        # 调度器按当前时间投递清理任务，会往测试里混入事件；需要时显式传 scheduler=True。
        kwargs.setdefault("scheduler", False)
        worker = Worker(self.settings, tasks, **kwargs)
        self.workers.append(worker)
        await worker.start()
        return worker

    async def count(self, queue_name: str) -> int:
        channel = await (await self.connection()).channel()
        try:
            queue = await channel.declare_queue(queue_name, passive=True)
            return queue.declaration_result.message_count or 0
        finally:
            await channel.close()

    async def publish_raw(self, queue_name: str, body: bytes, **properties: Any) -> None:
        channel = await (await self.connection()).channel()
        try:
            await channel.default_exchange.publish(
                aio_pika.Message(body=body, **properties), routing_key=queue_name
            )
        finally:
            await channel.close()

    async def cleanup(self) -> None:
        for worker in self.workers:
            if worker.connection is not None and not worker.connection.is_closed:
                await worker.stop(grace=1)
        channel = await (await self.connection()).channel()
        for task in self.tasks.values():
            for name in self.names.all_queues(task):
                await channel.queue_delete(name)
        await channel.exchange_delete(self.names.events_exchange)
        await channel.close()
        await (await self.connection()).close()
