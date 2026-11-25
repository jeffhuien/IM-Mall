"""RabbitMQ 拓扑（docs/design/P3-01 第 5 节）：名字与声明。

- {prefix}.events：topic 交换机，路由键 = 事件类型。
- {prefix}.task.{task}：quorum 队列，按事件类型绑定；投递 DELIVERY_LIMIT 次仍未 ack 的消息
  （例如每次都让进程崩溃）由 broker 转入死信队列。
- {prefix}.task.{task}.retry.{n}s：classic 队列，队列级 TTL；过期后回到任务队列。每个间隔一个
  队列，过期顺序与入队顺序一致，不会被更长的延迟挡住。按间隔命名：改间隔就是新队列，不会因参数
  不同而声明失败。
- {prefix}.task.{task}.dead：classic 队列，存放失败的消息，等待人工处理（app.scripts.queue）。

声明是幂等的，worker 每次启动都执行。
"""

from collections.abc import Iterable
from typing import TYPE_CHECKING

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractExchange

if TYPE_CHECKING:
    from app.worker.framework import Task

DELIVERY_LIMIT = 5


def _delay_label(delay: float) -> str:
    return f"{delay:g}s"


class Names:
    def __init__(self, prefix: str):
        self.prefix = prefix

    @property
    def events_exchange(self) -> str:
        return f"{self.prefix}.events"

    def task_queue(self, task: str) -> str:
        return f"{self.prefix}.task.{task}"

    def retry_queue(self, task: str, delay: float) -> str:
        return f"{self.prefix}.task.{task}.retry.{_delay_label(delay)}"

    def dead_queue(self, task: str) -> str:
        return f"{self.prefix}.task.{task}.dead"

    def all_queues(self, task: Task) -> list[str]:
        return [
            self.task_queue(task.name),
            *(self.retry_queue(task.name, d) for d in task.retry_delays),
            self.dead_queue(task.name),
        ]


async def declare_exchange(channel: AbstractChannel, names: Names) -> AbstractExchange:
    return await channel.declare_exchange(
        names.events_exchange, aio_pika.ExchangeType.TOPIC, durable=True
    )


async def declare(channel: AbstractChannel, names: Names, tasks: Iterable[Task]) -> None:
    exchange = await declare_exchange(channel, names)
    for task in tasks:
        dead = names.dead_queue(task.name)
        main = names.task_queue(task.name)
        await channel.declare_queue(dead, durable=True)
        queue = await channel.declare_queue(
            main,
            durable=True,
            arguments={
                "x-queue-type": "quorum",
                "x-delivery-limit": DELIVERY_LIMIT,
                "x-dead-letter-exchange": "",
                "x-dead-letter-routing-key": dead,
            },
        )
        for event_type in task.events:
            await queue.bind(exchange, routing_key=event_type.value)
        for delay in task.retry_delays:
            await channel.declare_queue(
                names.retry_queue(task.name, delay),
                durable=True,
                arguments={
                    "x-message-ttl": round(delay * 1000),
                    "x-dead-letter-exchange": "",
                    "x-dead-letter-routing-key": main,
                },
            )
