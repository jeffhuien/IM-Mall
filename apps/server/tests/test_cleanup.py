"""定时清理（docs/design/P3-05）：清理规则、批次与上限、dry run、调度器的锁。

需要本地 MySQL、Redis 与 MinIO（测试桶 im-mall-files-test）。
"""

import io
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from minio import Minio
from minio.error import S3Error
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import func, select

from app.core.config import get_settings
from app.core.storage import Storage
from app.db.ids import new_id
from app.events.models import OutboxEvent, ProcessedEvent
from app.events.types import EventType
from app.modules.auth.models import AuthSession, ClientType, EmailVerificationCode, RefreshToken
from app.modules.conversations.models import ConversationType
from app.modules.files.models import File, FilePurpose, FileStatus
from app.modules.notifications.models import Notification, NotificationType
from app.worker.scheduler import Scheduler, lock_key
from app.worker.tasks import cleanup as cleanup_module
from app.worker.tasks.cleanup import id_floor, run_cleanup
from tests.test_messages import make_conversation

pytestmark = [pytest.mark.db, pytest.mark.anyio]

NOW = datetime(2026, 11, 26, 3, 0, tzinfo=UTC)  # 北京时间 11:00
DAY = timedelta(days=1)
BUCKET = "im-mall-files-test"


def id_at(at: datetime) -> UUID:
    """生成时间为 at 的 UUIDv7（随机部分取自 new_id）。"""
    ms = int(at.timestamp() * 1000)
    return UUID(int=(ms << 80) | (new_id().int & ((1 << 80) - 1)))


@pytest.fixture
def minio_client() -> Minio:
    endpoint = get_settings().storage_endpoint.removeprefix("http://")
    return Minio(
        endpoint,
        access_key=os.environ["STORAGE_ACCESS_KEY"],
        secret_key=os.environ["STORAGE_SECRET_KEY"],
        secure=False,
        region="us-east-1",
    )


@pytest.fixture
def people(make_user):
    return make_user("alice"), make_user("bob")


@pytest.fixture
def group(people, sync_db) -> UUID:
    return make_conversation(sync_db, ConversationType.GROUP, *people)


def add_notification(sync_db, people, group, created_at, *, row_id=None) -> UUID:
    alice, bob = people
    row_id = row_id or id_at(created_at)
    with sync_db() as db:
        db.add(
            Notification(
                id=row_id,
                user_id=bob.id,
                type=NotificationType.GROUP_INVITED,
                conversation_id=group,
                actor_id=alice.id,
                created_at=created_at,
            )
        )
        db.commit()
    return row_id


def remaining(sync_db, model) -> int:
    with sync_db() as db:
        return db.scalar(select(func.count()).select_from(model)) or 0


def test_id_floor_orders_like_uuid7():
    at = datetime(2026, 1, 1, tzinfo=UTC)
    assert str(id_at(at - timedelta(milliseconds=1))) < str(id_floor(at)) <= str(id_at(at))


async def test_each_rule_deletes_only_expired_rows(
    sync_db, session_factory, people, group, minio_client
):
    alice, _ = people
    with sync_db() as db:
        # outbox：已发布 8 天的删；已发布 6 天、8 天前写入但未发布的不删。
        for published in (NOW - 8 * DAY, NOW - 6 * DAY, None):
            db.add(
                OutboxEvent(
                    id=id_at(NOW - 9 * DAY),
                    event_type=EventType.OPS_PING.value,
                    payload={},
                    created_at=NOW - 9 * DAY,
                    published_at=published,
                )
            )
        # 已处理标记：31 天前的删，29 天前的不删。
        for days in (31, 29):
            db.add(ProcessedEvent(task="t", event_id=new_id(), processed_at=NOW - days * DAY))
        # 文件：创建 2 天的待使用删；创建 12 小时的待使用、创建 2 天但已使用的不删。
        for created, status in (
            (NOW - 2 * DAY, FileStatus.PENDING),
            (NOW - DAY / 2, FileStatus.PENDING),
            (NOW - 2 * DAY, FileStatus.ATTACHED),
        ):
            db.add(
                File(
                    id=id_at(created),
                    owner_id=alice.id,
                    purpose=FilePurpose.IMAGE,
                    conversation_id=group,
                    file_name="a.png",
                    content_type="image/png",
                    size=1,
                    status=status,
                    created_at=created,
                    attached_at=created if status == FileStatus.ATTACHED else None,
                )
            )
        # 验证码：过期 8 天的删，过期 6 天的不删。
        for days in (8, 6):
            expires = NOW - days * DAY
            db.add(
                EmailVerificationCode(
                    id=id_at(expires - timedelta(minutes=10)),
                    email="a@example.com",
                    purpose="register",
                    code_hash="0" * 64,
                    request_ip="127.0.0.1",
                    expires_at=expires,
                    created_at=expires - timedelta(minutes=10),
                )
            )
        session = AuthSession(
            id=new_id(),
            user_id=alice.id,
            client_type=ClientType.WEB,
            created_at=NOW - 20 * DAY,
            expires_at=NOW + 10 * DAY,
        )
        db.add(session)
        db.flush()
        # refresh token：过期 8 天的删，过期 6 天的不删；会话本身不删（Q5）。
        for days in (8, 6):
            expires = NOW - days * DAY
            db.add(
                RefreshToken(
                    id=id_at(expires - 7 * DAY),
                    session_id=session.id,
                    token_hash=new_id().hex * 2,
                    expires_at=expires,
                    rotated_at=expires - 7 * DAY,
                    created_at=expires - 7 * DAY,
                )
            )
        db.commit()
    # 通知：31 天的删，29 天的不删；主键早于截止时间但 created_at 不满足的也不删。
    add_notification(sync_db, people, group, NOW - 31 * DAY)
    add_notification(sync_db, people, group, NOW - 29 * DAY)
    add_notification(sync_db, people, group, NOW - 29 * DAY, row_id=id_at(NOW - 40 * DAY))
    # 待删除文件对应的临时对象。
    with sync_db() as db:
        old_pending = db.scalar(
            select(File.id).where(File.status == FileStatus.PENDING, File.created_at < NOW - DAY)
        )
    minio_client.put_object(BUCKET, f"tmp/{old_pending}", io.BytesIO(b"x"), 1)

    results = await run_cleanup(session_factory, Storage(get_settings()), NOW)

    assert {name: r.count for name, r in results.items()} == {
        "outbox": 1,
        "processed": 1,
        "notifications": 1,
        "pending_files": 1,
        "email_codes": 1,
        "refresh_tokens": 1,
        # AI 助手的检查点另有测试（tests/test_ai_agent.py）。
        "ai_checkpoints": 0,
        "ai_checkpoint_writes": 0,
    }
    assert not any(r.capped for r in results.values())
    assert remaining(sync_db, OutboxEvent) == 2
    assert remaining(sync_db, ProcessedEvent) == 1
    assert remaining(sync_db, Notification) == 2
    assert remaining(sync_db, File) == 2
    assert remaining(sync_db, EmailVerificationCode) == 1
    assert remaining(sync_db, RefreshToken) == 1
    assert remaining(sync_db, AuthSession) == 1
    with pytest.raises(S3Error):
        minio_client.stat_object(BUCKET, f"tmp/{old_pending}")

    # 再执行一次：什么都不删。
    again = await run_cleanup(session_factory, Storage(get_settings()), NOW)
    assert all(r.count == 0 for r in again.values())


async def test_batches_and_cap(sync_db, session_factory, people, group, monkeypatch):
    monkeypatch.setattr(cleanup_module, "BATCH_SIZE", 2)
    monkeypatch.setattr(cleanup_module, "MAX_BATCHES", 2)
    monkeypatch.setattr(cleanup_module, "BATCH_PAUSE_SECONDS", 0)
    for i in range(5):
        add_notification(sync_db, people, group, NOW - (40 + i) * DAY)

    first = await run_cleanup(session_factory, None, NOW)
    assert (first["notifications"].count, first["notifications"].capped) == (4, True)
    second = await run_cleanup(session_factory, None, NOW)
    assert (second["notifications"].count, second["notifications"].capped) == (1, False)
    assert remaining(sync_db, Notification) == 0


async def test_dry_run_counts_without_deleting(
    sync_db, session_factory, people, group, monkeypatch
):
    monkeypatch.setattr(cleanup_module, "BATCH_SIZE", 2)
    monkeypatch.setattr(cleanup_module, "MAX_BATCHES", 2)
    for i in range(5):
        add_notification(sync_db, people, group, NOW - (40 + i) * DAY)
    add_notification(sync_db, people, group, NOW - DAY)

    results = await run_cleanup(session_factory, None, NOW, dry_run=True)

    assert (results["notifications"].count, results["notifications"].capped) == (4, True)
    assert results["outbox"].count == 0
    assert remaining(sync_db, Notification) == 6


async def test_pending_file_removes_tmp_object_then_row(sync_db, session_factory, people, group):
    alice, _ = people

    class RecordingStorage:
        """真实的 Storage.remove_quietly 失败只记日志、不抛出；这里只记录被删除的对象名。"""

        def __init__(self):
            self.removed: list[str] = []

        async def remove_quietly(self, key: str) -> None:
            self.removed.append(key)

    with sync_db() as db:
        file_id = id_at(NOW - 2 * DAY)
        db.add(
            File(
                id=file_id,
                owner_id=alice.id,
                purpose=FilePurpose.AVATAR,
                file_name="a.png",
                content_type="image/png",
                size=1,
                created_at=NOW - 2 * DAY,
            )
        )
        db.commit()
    storage = RecordingStorage()

    results = await run_cleanup(session_factory, storage, NOW)  # type: ignore[arg-type]

    assert results["pending_files"].count == 1
    assert storage.removed == [f"tmp/{file_id}"]
    assert remaining(sync_db, File) == 0


# ---- 调度器 ----


def outbox_cleanups(sync_db) -> list[OutboxEvent]:
    with sync_db() as db:
        return list(
            db.scalars(
                select(OutboxEvent).where(OutboxEvent.event_type == EventType.OPS_CLEANUP.value)
            )
        )


def beijing(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 11, day, hour, minute, tzinfo=UTC) - timedelta(hours=8)


async def test_scheduler_runs_once_per_day_across_workers(sync_db, session_factory, redis_client):
    clock = [beijing(26, 3, 59)]
    a = Scheduler(session_factory, redis_client, clock=lambda: clock[0], worker_id="a")
    b = Scheduler(session_factory, redis_client, clock=lambda: clock[0], worker_id="b")

    # 04:00 之前不投递。
    assert not await a.tick()
    assert outbox_cleanups(sync_db) == []

    # 04:00 之后两个 worker 同时检查：只投递一次。
    clock[0] = beijing(26, 4, 0)
    assert [await a.tick(), await b.tick(), await a.tick()] == [True, False, False]
    events = outbox_cleanups(sync_db)
    assert len(events) == 1
    assert events[0].payload == {"trigger": "schedule", "dryRun": False}
    assert await redis_client.get(lock_key("2026-11-26")) == "a"
    assert 0 < await redis_client.ttl(lock_key("2026-11-26")) <= 3 * 24 * 3600

    # 当天晚些时候（例如 worker 重启）不再投递；第二天再投递一次。
    clock[0] = beijing(26, 23, 30)
    assert not await b.tick()
    clock[0] = beijing(27, 4, 1)
    assert await b.tick()
    assert len(outbox_cleanups(sync_db)) == 2


async def test_scheduler_catches_up_after_missing_four_oclock(
    sync_db, session_factory, redis_client
):
    scheduler = Scheduler(session_factory, redis_client, clock=lambda: beijing(26, 9, 30))
    assert await scheduler.tick()
    assert len(outbox_cleanups(sync_db)) == 1


async def test_scheduler_skips_when_redis_is_down(sync_db, session_factory):
    class DownRedis:
        async def set(self, *args, **kwargs):
            raise RedisConnectionError("down")

    scheduler = Scheduler(session_factory, DownRedis(), clock=lambda: beijing(26, 5))  # type: ignore[arg-type]
    assert not await scheduler.tick()
    assert outbox_cleanups(sync_db) == []


async def test_scheduler_releases_lock_when_outbox_write_fails(sync_db, redis_client):
    def broken_session_factory():
        raise RuntimeError("database down")

    scheduler = Scheduler(
        broken_session_factory,  # type: ignore[arg-type]
        redis_client,
        clock=lambda: beijing(26, 5),
    )
    assert not await scheduler.tick()
    assert await redis_client.get(lock_key("2026-11-26")) is None
