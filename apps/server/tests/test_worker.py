"""Outbox 与 worker（docs/design/P3-01 第 12 节）。"""

import asyncio
import json
from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import func, select

from app.core.config import get_settings
from app.core.request_context import request_id_var
from app.events.models import OutboxEvent, ProcessedEvent
from app.events.outbox import Outbox
from app.events.types import EventType, PingPayload
from app.scripts import queue as queue_cli
from app.worker.framework import Event, PermanentError, TaskContext
from app.worker.realtime import ExternalRealtimePublisher
from app.worker.relay import Relay
from app.worker.runner import Worker, WorkerConfigError
from app.worker.topology import declare, declare_exchange
from tests.mq import eventually, make_task
from tests.test_realtime import Client, token_for

pytestmark = [pytest.mark.db, pytest.mark.anyio]


async def add_pings(session_factory, count: int = 1, **payload) -> list[UUID]:
    async with session_factory() as db:
        ids = [
            Outbox(enabled=True).add(db, EventType.OPS_PING, PingPayload(**payload))
            for _ in range(count)
        ]
        await db.commit()
    return [i for i in ids if i is not None]


def processed(sync_db, task: str) -> set[UUID]:
    with sync_db() as db:
        return set(
            db.scalars(select(ProcessedEvent.event_id).where(ProcessedEvent.task == task)).all()
        )


def unpublished(sync_db) -> int:
    with sync_db() as db:
        return db.scalar(
            select(func.count()).select_from(OutboxEvent).where(OutboxEvent.published_at.is_(None))
        )


# ---- 写入 ----


async def test_outbox_add_follows_the_business_transaction(session_factory, sync_db):
    token = request_id_var.set("req-123")
    try:
        async with session_factory() as db:
            kept = Outbox(enabled=True).add(db, EventType.OPS_PING, {})
            await db.commit()
        async with session_factory() as db:
            Outbox(enabled=True).add(db, EventType.OPS_PING, {})
            await db.rollback()
        async with session_factory() as db:
            assert Outbox(enabled=False).add(db, EventType.OPS_PING, {}) is None
            await db.commit()
    finally:
        request_id_var.reset(token)

    with sync_db() as db:
        rows = db.scalars(select(OutboxEvent)).all()
    assert [r.id for r in rows] == [kept]
    assert rows[0].event_type == "ops.ping"
    assert rows[0].request_id == "req-123"
    assert rows[0].payload == {"failUntil": None}
    assert rows[0].published_at is None


async def test_worker_refuses_to_start_without_queue_settings():
    settings = get_settings()
    with pytest.raises(WorkerConfigError, match="QUEUE_ENABLED"):
        Worker(settings.model_copy(update={"queue_enabled": False}), [])
    with pytest.raises(WorkerConfigError, match="RABBITMQ_URL"):
        Worker(settings.model_copy(update={"queue_enabled": True, "rabbitmq_url": None}), [])


async def test_ping_command_requires_queue_enabled():
    settings = get_settings().model_copy(update={"queue_enabled": False})
    with pytest.raises(queue_cli.QueueCommandError):
        await queue_cli.ping(settings, None)


# ---- 转发 ----


async def noop(ctx: TaskContext, event: Event) -> None:
    pass


@pytest.mark.mq
async def test_relay_publishes_envelope_and_marks_published(mq, session_factory, sync_db):
    task = make_task("relay", noop)
    mq.tasks[task.name] = task
    channel = await (await mq.connection()).channel()
    await declare(channel, mq.names, [task])
    [event_id] = await add_pings(session_factory)

    relay = Relay(
        session_factory, await declare_exchange(channel, mq.names), batch_size=10, poll_seconds=1
    )
    assert await relay.run_once() == 1
    assert unpublished(sync_db) == 0

    queue = await channel.get_queue(mq.names.task_queue(task.name))
    message = await queue.get(no_ack=True)
    assert message.message_id == str(event_id)
    assert message.type == "ops.ping"
    assert message.content_type == "application/json"
    assert message.delivery_mode == 2
    body = json.loads(message.body)
    assert body["id"] == str(event_id)
    assert body["type"] == "ops.ping"
    assert body["payload"] == {"failUntil": None}
    assert body["occurredAt"].endswith("Z")
    await channel.close()


@pytest.mark.mq
async def test_two_relays_publish_each_event_once(mq, session_factory, sync_db):
    task = make_task("relays", noop)
    mq.tasks[task.name] = task
    channel = await (await mq.connection()).channel()
    await declare(channel, mq.names, [task])
    ids = await add_pings(session_factory, 40)

    async def drain(relay: Relay) -> None:
        while await relay.run_once():
            pass

    relays = [
        Relay(
            session_factory,
            await declare_exchange(await (await mq.connection()).channel(), mq.names),
            batch_size=5,
            poll_seconds=1,
        )
        for _ in range(2)
    ]
    await asyncio.gather(*(drain(r) for r in relays))
    assert unpublished(sync_db) == 0

    queue = await channel.get_queue(mq.names.task_queue(task.name))
    seen = []
    while (message := await queue.get(no_ack=True, fail=False)) is not None:
        seen.append(message.message_id)
    assert sorted(seen) == sorted(str(i) for i in ids)
    await channel.close()


class FlakyExchange:
    def __init__(self, fail_after: int):
        self.fail_after = fail_after
        self.published: list[str] = []

    async def publish(self, message, routing_key: str) -> None:
        if len(self.published) >= self.fail_after:
            raise ConnectionError("broker down")
        self.published.append(message.message_id)


async def test_relay_marks_only_confirmed_events_when_broker_fails(session_factory, sync_db):
    ids = await add_pings(session_factory, 5)
    exchange = FlakyExchange(fail_after=2)
    relay = Relay(session_factory, exchange, batch_size=10, poll_seconds=1)  # type: ignore[arg-type]
    with pytest.raises(ConnectionError):
        await relay.run_once()
    assert exchange.published == [str(i) for i in ids[:2]]
    assert unpublished(sync_db) == 3

    exchange.fail_after = 100
    assert await relay.run_once() == 3
    assert unpublished(sync_db) == 0


# ---- 消费 ----


@pytest.mark.mq
async def test_event_is_processed_once_and_after_commit_runs_after_commit(
    mq, session_factory, sync_db
):
    calls: list[int] = []
    seen_in_callback: list[bool] = []

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        calls.append(event.attempt)
        async with ctx.complete():
            pass

        async def callback() -> None:
            seen_in_callback.append(event.id in processed(sync_db, "once"))

        ctx.after_commit(callback)

    await mq.worker([make_task("once", handler)])
    [event_id] = await add_pings(session_factory)

    await eventually(lambda: seen_in_callback)
    assert calls == [1]
    assert seen_in_callback == [True]
    assert processed(sync_db, "once") == {event_id}
    assert await mq.count(mq.names.task_queue("once")) == 0


@pytest.mark.mq
async def test_duplicate_deliveries_have_a_single_effect(mq, session_factory, sync_db):
    committed: list[UUID] = []
    entered = asyncio.Event()

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        entered.set()
        await asyncio.sleep(0.2)  # 让两份副本同时处理
        async with ctx.complete():
            pass
        committed.append(event.id)

    task = make_task("dup", handler, prefetch=5)
    worker = await mq.worker([task], relay=False)
    [event_id] = await add_pings(session_factory)
    async with session_factory() as db:
        row = await db.get(OutboxEvent, event_id)
        assert row is not None
    from app.worker.relay import build_message

    exchange = await declare_exchange(await (await mq.connection()).channel(), mq.names)
    # 同一事件发三次：两次并发，一次在处理完之后。
    await exchange.publish(build_message(row), routing_key="ops.ping")
    await exchange.publish(build_message(row), routing_key="ops.ping")
    await eventually(lambda: committed)
    await asyncio.sleep(0.3)
    await exchange.publish(build_message(row), routing_key="ops.ping")
    await asyncio.sleep(0.3)

    assert committed == [event_id]
    assert processed(sync_db, "dup") == {event_id}
    assert await mq.count(mq.names.task_queue("dup")) == 0
    assert await mq.count(mq.names.dead_queue("dup")) == 0
    assert worker.consumers[0]._inflight == set()


@pytest.mark.mq
async def test_failure_is_retried_then_succeeds(mq, session_factory, sync_db):
    attempts: list[int] = []

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        attempts.append(event.attempt)
        if event.attempt == 1:
            raise RuntimeError("first try fails")

    await mq.worker([make_task("retry", handler)])
    [event_id] = await add_pings(session_factory)

    await eventually(lambda: processed(sync_db, "retry") == {event_id})
    assert attempts == [1, 2]
    assert await mq.count(mq.names.dead_queue("retry")) == 0


@pytest.mark.mq
async def test_timeout_counts_as_a_failure(mq, session_factory, sync_db):
    attempts: list[int] = []

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        attempts.append(event.attempt)
        if event.attempt == 1:
            await asyncio.sleep(5)

    await mq.worker([make_task("slow", handler, timeout=0.2)])
    [event_id] = await add_pings(session_factory)
    await eventually(lambda: processed(sync_db, "slow") == {event_id})
    assert attempts == [1, 2]


@pytest.mark.mq
async def test_persistent_failure_goes_to_dead_letters_and_replay_succeeds(
    mq, session_factory, sync_db
):
    broken = True
    attempts: list[int] = []

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        attempts.append(event.attempt)
        if broken:
            raise RuntimeError("still broken")

    task = make_task("dead", handler)
    await mq.worker([task])
    [event_id] = await add_pings(session_factory)

    dead_queue = mq.names.dead_queue("dead")
    await eventually(lambda: mq.count(dead_queue))
    assert attempts == [1, 2, 3]
    assert processed(sync_db, "dead") == set()

    letters = await queue_cli.dead_list(mq.settings, [task], None, 10)
    assert [(d.event_id, d.attempts, d.error) for d in letters] == [
        (str(event_id), 3, "RuntimeError: still broken")
    ]
    assert await mq.count(dead_queue) == 1  # list 不删除

    broken = False
    assert await queue_cli.dead_move(mq.settings, [task], "dead", None, replay=True) == 1
    await eventually(lambda: processed(sync_db, "dead") == {event_id})
    assert attempts == [1, 2, 3, 1]  # 重新投递后尝试次数从 1 开始
    assert await mq.count(dead_queue) == 0


@pytest.mark.mq
async def test_permanent_errors_and_malformed_messages_skip_retries(mq, session_factory):
    attempts: list[int] = []

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        attempts.append(event.attempt)
        raise PermanentError("bad data")

    task = make_task("perm", handler)
    await mq.worker([task])
    [event_id] = await add_pings(session_factory)
    await mq.publish_raw(mq.names.task_queue("perm"), b"not json", message_id="garbage")

    async def both_dead() -> bool:
        return await mq.count(mq.names.dead_queue("perm")) == 2

    await eventually(both_dead)
    assert attempts == [1]
    letters = {d.event_id: d for d in await queue_cli.dead_list(mq.settings, [task], "perm", 10)}
    assert letters[str(event_id)].error == "PermanentError: bad data"
    assert letters["garbage"].error.startswith("ValidationError")

    assert await queue_cli.dead_move(mq.settings, [task], "perm", ["garbage"], replay=False) == 1
    assert await mq.count(mq.names.dead_queue("perm")) == 1


@pytest.mark.mq
async def test_stopping_leaves_unfinished_messages_for_redelivery(mq, session_factory, sync_db):
    started = asyncio.Event()
    block = True
    attempts: list[int] = []

    async def handler(ctx: TaskContext, event: Event[PingPayload]) -> None:
        attempts.append(event.attempt)
        started.set()
        if block:
            await asyncio.sleep(30)

    task = make_task("stop", handler, timeout=60)
    first = await mq.worker([task])
    [event_id] = await add_pings(session_factory)
    await asyncio.wait_for(started.wait(), 5)
    await first.stop(grace=0.1)
    assert processed(sync_db, "stop") == set()

    block = False
    await mq.worker([task])
    await eventually(lambda: processed(sync_db, "stop") == {event_id})
    assert attempts == [1, 1]  # 未 ack 的消息原样重投，不算一次失败


@pytest.mark.mq
async def test_backlog_from_a_stopped_worker_is_processed_after_restart(
    mq, session_factory, sync_db
):
    task = make_task("backlog", noop)
    ids = await add_pings(session_factory, 3)  # worker 还没运行
    assert unpublished(sync_db) == 3
    await mq.worker([task])
    await eventually(lambda: processed(sync_db, "backlog") == set(ids))
    assert unpublished(sync_db) == 0


@pytest.mark.mq
async def test_queue_status_and_registered_ping_task(mq, session_factory, sync_db):
    from app.worker.framework import registered_tasks

    tasks = registered_tasks()
    await mq.worker(tasks)
    event_id = UUID(await queue_cli.ping(mq.settings, None))
    await eventually(lambda: processed(sync_db, "ping") == {event_id})

    lines = await queue_cli.status(mq.settings, tasks)
    assert lines[0].startswith("outbox unpublished=0")
    assert "task ping ready=0 retry_1s=0 retry_2s=0 dead=0" in lines
    assert mq.settings.worker_heartbeat_file.exists()


# ---- 实时推送 ----


async def test_worker_pushes_realtime_events_through_redis(live_server, make_user):
    alice, bob, carol = make_user("alice"), make_user("bob"), make_user("carol")
    clients = [Client(live_server, token_for(u)) for u in (alice, bob, carol)]
    # alice 开两个标签页：每个连接各收到一次。
    clients.append(Client(live_server, token_for(alice)))
    try:
        for client in clients:
            await client.connect()
        publisher = ExternalRealtimePublisher(get_settings().redis_url)
        await publisher.to_users([alice.id, bob.id, alice.id], "test.ping", {"n": 1})
        await publisher.to_user(carol.id, "test.ping", {"n": 2})

        await eventually(lambda: all(c.received("test.ping") for c in clients))
        await asyncio.sleep(0.2)
        assert [c.received("test.ping") for c in clients] == [
            [{"n": 1}],
            [{"n": 1}],
            [{"n": 2}],
            [{"n": 1}],
        ]
    finally:
        for client in clients:
            await client.close()


async def test_payload_time_round_trips_as_utc():
    payload = PingPayload(fail_until=datetime(2026, 11, 25, 8, 0, tzinfo=UTC))
    dumped = payload.model_dump(mode="json", by_alias=True)
    assert dumped == {"failUntil": "2026-11-25T08:00:00.000000Z"}
    assert PingPayload.model_validate(dumped).fail_until == payload.fail_until
