"""异步任务运维命令（docs/design/P3-01 第 9 节）：`uv run python -m app.scripts.queue <子命令>`。

  status                                  未发布事件；各任务队列、重试队列、死信队列的消息数
  dead list [--task T] [--limit N]        列出死信（读完放回队列，不删除）
  dead replay --task T (--id ID ... | --all)  重新发到任务队列，尝试次数清零
  dead drop --task T --id ID ...          删除死信
  ping [--fail-for 秒]                     写一条 ops.ping 事件，用来验收转发、重试和死信
  cleanup [--dry-run]                     立即触发一次清理（P3-05）；--dry-run 只统计

读取死信用 basic.get 逐条取出，处理完后不需要的 nack 放回原队列。
"""

import argparse
import asyncio
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractIncomingMessage

from app.core.config import Settings, get_settings
from app.core.redis import create_redis
from app.db.session import create_engine, create_session_factory
from app.events.outbox import Outbox
from app.events.types import CleanupPayload, EventType, PingPayload
from app.worker.consumer import ATTEMPT_HEADER, LAST_ERROR_HEADER
from app.worker.framework import Task, registered_tasks
from app.worker.relay import outbox_backlog
from app.worker.scheduler import lock_key, today
from app.worker.topology import Names

# 重新投递时清掉的头部：尝试次数从 1 开始。
_FAILURE_HEADERS = (
    ATTEMPT_HEADER,
    LAST_ERROR_HEADER,
    "x-task",
    "x-attempts",
    "x-error",
    "x-failed-at",
    "x-death",
    "x-first-death-exchange",
    "x-first-death-queue",
    "x-first-death-reason",
    "x-last-death-exchange",
    "x-last-death-queue",
    "x-last-death-reason",
    "x-delivery-count",
)


class QueueCommandError(Exception):
    """可预期的失败，打印后以非零状态退出。"""


@dataclass(frozen=True)
class DeadLetter:
    event_id: str | None
    event_type: str | None
    task: str
    attempts: Any
    failed_at: Any
    error: str


def describe(task: str, message: AbstractIncomingMessage) -> DeadLetter:
    headers = message.headers or {}
    error = headers.get("x-error")
    if error is None:
        # broker 转入的死信（投递次数超过 x-delivery-limit）：没有框架写的错误摘要。
        reason = headers.get("x-first-death-reason") or headers.get("x-last-death-reason")
        error = f"broker: {_text(reason) or 'unknown'}"
    return DeadLetter(
        event_id=message.message_id,
        event_type=message.type,
        task=task,
        attempts=headers.get("x-attempts", "-"),
        failed_at=headers.get("x-failed-at", "-"),
        error=_text(error),
    )


def _text(value: object) -> str:
    if isinstance(value, bytes):
        return value.decode(errors="replace")
    return "" if value is None else str(value)


def _find_task(tasks: Sequence[Task], name: str) -> Task:
    for task in tasks:
        if task.name == name:
            return task
    raise QueueCommandError(f"没有这个任务：{name}（可选：{', '.join(t.name for t in tasks)}）")


def _rabbitmq_url(settings: Settings) -> str:
    if settings.rabbitmq_url is None:
        raise QueueCommandError("缺少 RABBITMQ_URL")
    return settings.rabbitmq_url.get_secret_value()


async def _message_count(channel: AbstractChannel, name: str) -> int | None:
    try:
        queue = await channel.declare_queue(name, passive=True)
    except aio_pika.exceptions.ChannelClosed:
        return None
    return queue.declaration_result.message_count


async def status(settings: Settings, tasks: Sequence[Task]) -> list[str]:
    lines: list[str] = []
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            backlog = await outbox_backlog(db)
    finally:
        await engine.dispose()
    oldest = "-" if backlog.oldest_seconds is None else f"{round(backlog.oldest_seconds)}s"
    lines.append(f"outbox unpublished={backlog.count} oldest={oldest}")
    lines.append(await _cleanup_status(settings))

    names = Names(settings.queue_prefix)
    connection = await aio_pika.connect(_rabbitmq_url(settings))
    try:
        for task in tasks:
            counts: list[str] = []
            for label, name in (
                ("ready", names.task_queue(task.name)),
                *((f"retry_{d:g}s", names.retry_queue(task.name, d)) for d in task.retry_delays),
                ("dead", names.dead_queue(task.name)),
            ):
                # 被动声明不存在的队列会关闭 channel，每个队列单独开一个。
                channel = await connection.channel()
                count = await _message_count(channel, name)
                if not channel.is_closed:
                    await channel.close()
                counts.append(f"{label}={'missing' if count is None else count}")
            lines.append(f"task {task.name} " + " ".join(counts))
    finally:
        await connection.close()
    return lines


async def _take_all(channel: AbstractChannel, queue_name: str, limit: int):
    queue = await channel.get_queue(queue_name)
    taken: list[AbstractIncomingMessage] = []
    while len(taken) < limit:
        message = await queue.get(no_ack=False, fail=False)
        if message is None:
            break
        taken.append(message)
    return taken


async def dead_list(
    settings: Settings, tasks: Sequence[Task], task_name: str | None, limit: int
) -> list[DeadLetter]:
    selected = [_find_task(tasks, task_name)] if task_name else list(tasks)
    names = Names(settings.queue_prefix)
    result: list[DeadLetter] = []
    connection = await aio_pika.connect(_rabbitmq_url(settings))
    try:
        channel = await connection.channel()
        for task in selected:
            messages = await _take_all(channel, names.dead_queue(task.name), limit)
            result.extend(describe(task.name, m) for m in messages)
            for message in messages:
                await message.nack(requeue=True)
    finally:
        await connection.close()
    return result


async def dead_move(
    settings: Settings,
    tasks: Sequence[Task],
    task_name: str,
    ids: Sequence[str] | None,
    *,
    replay: bool,
    limit: int = 10_000,
) -> int:
    """replay=True 重新发到任务队列；False 删除。ids 为 None 表示全部。返回处理的条数。"""
    task = _find_task(tasks, task_name)
    names = Names(settings.queue_prefix)
    wanted = set(ids) if ids is not None else None
    handled = 0
    connection = await aio_pika.connect(_rabbitmq_url(settings))
    try:
        channel = await connection.channel()
        messages = await _take_all(channel, names.dead_queue(task.name), limit)
        for message in messages:
            if wanted is not None and message.message_id not in wanted:
                await message.nack(requeue=True)
                continue
            if replay:
                headers = {
                    k: v for k, v in (message.headers or {}).items() if k not in _FAILURE_HEADERS
                }
                await channel.default_exchange.publish(
                    aio_pika.Message(
                        body=message.body,
                        headers=headers,
                        content_type=message.content_type,
                        message_id=message.message_id,
                        type=message.type,
                        timestamp=message.timestamp,
                        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                    ),
                    routing_key=names.task_queue(task.name),
                )
            await message.ack()
            handled += 1
    finally:
        await connection.close()
    return handled


async def _cleanup_status(settings: Settings) -> str:
    day = today(datetime.now(UTC))
    redis = create_redis(settings)
    try:
        scheduled = "yes" if await redis.exists(lock_key(day)) else "no"
    except Exception as exc:
        scheduled = f"unknown（Redis：{type(exc).__name__}）"
    finally:
        await redis.aclose()
    return f"cleanup day={day} scheduled={scheduled}"


async def cleanup(settings: Settings, dry_run: bool) -> str:
    """立即写一条 ops.cleanup（trigger=manual）：不占用当天的锁，不影响定时清理。"""
    if not settings.queue_enabled:
        raise QueueCommandError("QUEUE_ENABLED=false：没有启用异步任务，不写 outbox")
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            event_id = Outbox(enabled=True).add(
                db, EventType.OPS_CLEANUP, CleanupPayload(trigger="manual", dry_run=dry_run)
            )
            await db.commit()
    finally:
        await engine.dispose()
    return str(event_id)


async def ping(settings: Settings, fail_for: float | None) -> str:
    if not settings.queue_enabled:
        raise QueueCommandError("QUEUE_ENABLED=false：没有启用异步任务，不写 outbox")
    now = datetime.now(UTC)
    payload = PingPayload(
        fail_until=now + timedelta(seconds=fail_for) if fail_for is not None else None
    )
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            event_id = Outbox(enabled=True).add(db, EventType.OPS_PING, payload, now=now)
            await db.commit()
    finally:
        await engine.dispose()
    return str(event_id)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m app.scripts.queue", description="异步任务运维命令"
    )
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status", help="积压与各队列的消息数")

    dead = sub.add_parser("dead", help="死信")
    dead_sub = dead.add_subparsers(dest="dead_command", required=True)
    listing = dead_sub.add_parser("list", help="列出死信（不删除）")
    listing.add_argument("--task")
    listing.add_argument("--limit", type=int, default=50)
    replay = dead_sub.add_parser("replay", help="重新投递到任务队列")
    replay.add_argument("--task", required=True)
    group = replay.add_mutually_exclusive_group(required=True)
    group.add_argument("--id", nargs="+", dest="ids")
    group.add_argument("--all", action="store_true")
    drop = dead_sub.add_parser("drop", help="删除死信")
    drop.add_argument("--task", required=True)
    drop.add_argument("--id", nargs="+", dest="ids", required=True)

    ping_parser = sub.add_parser("ping", help="写一条 ops.ping 事件")
    ping_parser.add_argument("--fail-for", type=float, help="这么多秒内 ping 任务一直失败")
    cleanup_parser = sub.add_parser("cleanup", help="立即触发一次清理（结果看 worker 日志）")
    cleanup_parser.add_argument("--dry-run", action="store_true", help="只统计，不删除")
    return parser


async def _run(args: argparse.Namespace, settings: Settings) -> None:
    tasks = registered_tasks()
    if args.command == "status":
        for line in await status(settings, tasks):
            print(line)
    elif args.command == "ping":
        print(f"ops.ping written: event_id={await ping(settings, args.fail_for)}")
    elif args.command == "cleanup":
        event_id = await cleanup(settings, args.dry_run)
        print(f"ops.cleanup written: event_id={event_id} dry_run={str(args.dry_run).lower()}")
    elif args.dead_command == "list":
        letters = await dead_list(settings, tasks, args.task, args.limit)
        if not letters:
            print("no dead letters")
        for d in letters:
            print(
                f"{d.task} event_id={d.event_id} type={d.event_type} attempts={d.attempts} "
                f"failed_at={d.failed_at} error={d.error}"
            )
    else:
        replaying = args.dead_command == "replay"
        ids = None if replaying and args.all else args.ids
        count = await dead_move(settings, tasks, args.task, ids, replay=replaying)
        print(f"{'replayed' if replaying else 'dropped'}={count}")


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        asyncio.run(_run(args, get_settings()))
    except QueueCommandError as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
