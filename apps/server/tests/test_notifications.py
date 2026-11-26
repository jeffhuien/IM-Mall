"""通知中心（docs/design/P3-04 第 7 节）：群管理写事件、notify 任务、通知接口、会话已读联动。"""

from datetime import UTC, datetime
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import get_settings
from app.core.redis import create_redis
from app.db.ids import new_id
from app.events.models import OutboxEvent
from app.events.types import Envelope
from app.main import create_app
from app.modules.messages import service as messages
from app.modules.messages.recall import recall_message
from app.modules.notifications.models import Notification
from app.modules.realtime.publisher import NoopPublisher
from app.modules.users.models import User
from app.worker.framework import DuplicateEvent, Event, TaskContext, WorkerDeps
from app.worker.tasks.notify import notify
from tests.helpers import FakeRealtime, bearer
from tests.mq import eventually
from tests.test_uploads import befriend

pytestmark = [pytest.mark.db, pytest.mark.anyio]


@pytest.fixture
def people(make_user, sync_db) -> dict[str, User]:
    users = {name: make_user(name) for name in ("alice", "bob", "carol", "dave")}
    for name in ("bob", "carol", "dave"):
        befriend(sync_db, users["alice"], users[name])
    return users


@pytest.fixture
def api():
    """开启队列的应用：群管理与发消息写 outbox；实时事件记录在 fake 里。"""
    settings = get_settings().model_copy(update={"queue_enabled": True})
    with TestClient(create_app(settings)) as client:
        client.app.state.realtime = FakeRealtime()
        yield client


def ok(response, status: int = 200):
    assert response.status_code == status, response.text
    return response.json()["data"]


def create_group(api, owner: User, *members: User) -> str:
    return ok(
        api.post(
            "/api/v1/conversations",
            json={"type": "group", "title": "周末爬山", "memberIds": [str(m.id) for m in members]},
            headers=bearer(owner),
        ),
        201,
    )["id"]


def patch_member(api, actor: User, group: str, target: User, **body) -> None:
    ok(
        api.patch(
            f"/api/v1/conversations/{group}/members/{target.id}", json=body, headers=bearer(actor)
        )
    )


def outbox(sync_db) -> list[OutboxEvent]:
    with sync_db() as db:
        return list(db.scalars(select(OutboxEvent).order_by(OutboxEvent.id)))


def notifications_of(sync_db, user: User) -> list[Notification]:
    with sync_db() as db:
        return list(
            db.scalars(
                select(Notification)
                .where(Notification.user_id == user.id)
                .order_by(Notification.id)
            )
        )


@pytest.fixture
async def run_notify(session_factory):
    """把 outbox 中的事件逐条交给 notify 的 handler（不经过 RabbitMQ），提交后执行推送。"""
    redis = create_redis(get_settings())
    realtime = FakeRealtime()
    deps = WorkerDeps(
        settings=get_settings(), session_factory=session_factory, redis=redis, realtime=realtime
    )

    async def _run(rows: list[OutboxEvent]) -> None:
        for row in rows:
            envelope = Envelope(
                id=row.id,
                type=row.event_type,
                occurred_at=row.created_at,
                request_id=row.request_id,
                payload=row.payload,
            )
            ctx = TaskContext(deps=deps, task=notify, event_id=row.id)
            event = Event(
                id=row.id,
                type=envelope.type,
                occurred_at=envelope.occurred_at,
                request_id=None,
                payload=envelope.parsed_payload(),
                attempt=1,
            )
            await notify.handler(ctx, event)
            if not ctx.completed:
                async with ctx.complete():
                    pass
            await ctx.run_after_commit()

    _run.realtime = realtime  # type: ignore[attr-defined]
    yield _run
    await redis.aclose()


async def send(session_factory, sender: User, group: str, content: str, mentions=None):
    from app.events.outbox import Outbox

    async with session_factory() as db:
        me = await db.get(User, sender.id)
        assert me is not None
        return await messages.send_message(
            db,
            me,
            UUID(group),
            new_id().hex,
            content,
            datetime.now(UTC),
            outbox=Outbox(enabled=True),
            mentions=mentions,
        )


# ---- 群管理写事件 ----


async def test_group_operations_write_events(api, people, sync_db):
    alice, bob, carol, dave = (people[n] for n in ("alice", "bob", "carol", "dave"))
    group = create_group(api, alice, bob, carol)
    ok(
        api.post(
            f"/api/v1/conversations/{group}/members",
            json={"userIds": [str(dave.id)]},
            headers=bearer(alice),
        ),
        201,
    )
    patch_member(api, alice, group, bob, role="admin")
    patch_member(api, alice, group, bob, role="admin")  # 没有变化：不写
    patch_member(api, alice, group, carol, muted=True)
    patch_member(api, alice, group, carol, role="admin")  # 升管理员时自动解除禁言，只通知角色
    patch_member(api, alice, group, carol, role="member", muted=True)  # 降级同时禁言：两项都有
    ok(api.delete(f"/api/v1/conversations/{group}/members/{carol.id}", headers=bearer(alice)))
    ok(
        api.delete(f"/api/v1/conversations/{group}/members/{dave.id}", headers=bearer(dave))
    )  # 退群：不写
    patch_member(api, alice, group, bob, role="owner")  # 转让：只通知新群主

    events = [(e.event_type, e.payload) for e in outbox(sync_db)]
    g = group
    assert events == [
        (
            "group.members_added",
            {
                "conversationId": g,
                "operatorId": str(alice.id),
                "userIds": [str(bob.id), str(carol.id)],
            },
        ),
        (
            "group.members_added",
            {"conversationId": g, "operatorId": str(alice.id), "userIds": [str(dave.id)]},
        ),
        (
            "group.member_updated",
            {
                "conversationId": g,
                "operatorId": str(alice.id),
                "userId": str(bob.id),
                "role": "admin",
                "muted": None,
            },
        ),
        (
            "group.member_updated",
            {
                "conversationId": g,
                "operatorId": str(alice.id),
                "userId": str(carol.id),
                "role": None,
                "muted": True,
            },
        ),
        (
            "group.member_updated",
            {
                "conversationId": g,
                "operatorId": str(alice.id),
                "userId": str(carol.id),
                "role": "admin",
                "muted": None,
            },
        ),
        (
            "group.member_updated",
            {
                "conversationId": g,
                "operatorId": str(alice.id),
                "userId": str(carol.id),
                "role": "member",
                "muted": True,
            },
        ),
        (
            "group.member_removed",
            {"conversationId": g, "operatorId": str(alice.id), "userId": str(carol.id)},
        ),
        (
            "group.member_updated",
            {
                "conversationId": g,
                "operatorId": str(alice.id),
                "userId": str(bob.id),
                "role": "owner",
                "muted": None,
            },
        ),
    ]


async def test_no_events_when_queue_is_disabled(client, people, sync_db):
    group = create_group(client, people["alice"], people["bob"])
    patch_member(client, people["alice"], group, people["bob"], role="admin")
    assert outbox(sync_db) == []


# ---- notify 任务 ----


async def test_notify_creates_one_notification_per_change(
    api, people, sync_db, session_factory, run_notify
):
    alice, bob, carol = people["alice"], people["bob"], people["carol"]
    group = create_group(api, alice, bob, carol)
    patch_member(api, alice, group, bob, role="admin")
    patch_member(api, alice, group, bob, role="member", muted=True)
    patch_member(api, alice, group, bob, muted=False)
    mention = await send(session_factory, alice, group, "@Bob @Carol 出发", [bob.id, carol.id])
    await send(session_factory, alice, group, "没有提及")
    recalled = await send(session_factory, alice, group, "@Bob 撤回", [bob.id])
    async with session_factory() as db:
        await recall_message(
            db, NoopPublisher(), alice.id, UUID(group), recalled.message.id, datetime.now(UTC)
        )
    ok(api.delete(f"/api/v1/conversations/{group}/members/{carol.id}", headers=bearer(alice)))

    await run_notify(outbox(sync_db))

    assert [(n.type, n.actor_id, n.message_id) for n in notifications_of(sync_db, bob)] == [
        ("group_invited", alice.id, None),
        ("group_admin_set", alice.id, None),
        ("group_admin_unset", alice.id, None),
        ("group_muted", alice.id, None),
        ("group_unmuted", alice.id, None),
        ("mention", alice.id, mention.message.id),
    ]
    assert [n.type for n in notifications_of(sync_db, carol)] == [
        "group_invited",
        "mention",
        "group_removed",
    ]
    assert notifications_of(sync_db, alice) == []

    pushed = [
        (uid, data["notification"]["type"], data["unreadCount"])
        for uid, _, data in run_notify.realtime.events
    ]
    assert pushed[0] == (bob.id, "group_invited", 1)
    assert (carol.id, "group_removed", 3) in pushed


async def test_notify_is_idempotent(api, people, sync_db, run_notify):
    create_group(api, people["alice"], people["bob"])
    rows = outbox(sync_db)
    await run_notify(rows)
    with pytest.raises(DuplicateEvent):
        await run_notify(rows)
    assert len(notifications_of(sync_db, people["bob"])) == 1


# ---- 接口 ----


async def test_list_read_and_read_all(api, people, sync_db, session_factory, run_notify):
    alice, bob, carol = people["alice"], people["bob"], people["carol"]
    group = create_group(api, alice, bob, carol)
    for _ in range(3):
        patch_member(api, alice, group, bob, muted=True)
        patch_member(api, alice, group, bob, muted=False)
    message = await send(session_factory, alice, group, "@Bob 看这里\n第二行", [bob.id])
    await run_notify(outbox(sync_db))

    assert ok(api.get("/api/v1/notifications/unread-count", headers=bearer(bob))) == {"count": 8}
    first = ok(api.get("/api/v1/notifications?limit=5", headers=bearer(bob)))
    assert first["hasMore"] is True and len(first["rows"]) == 5
    top = first["rows"][0]
    assert top["type"] == "mention"
    assert top["conversation"] == {"id": group, "title": "周末爬山"}
    assert top["actor"]["id"] == str(alice.id)
    assert top["message"] == {
        "id": str(message.message.id),
        "seq": message.message.seq,
        "preview": "@Bob 看这里 第二行",
        "recalled": False,
    }
    second = ok(
        api.get(f"/api/v1/notifications?limit=5&cursor={first['nextCursor']}", headers=bearer(bob))
    )
    assert second["hasMore"] is False and [r["type"] for r in second["rows"]][-1] == "group_invited"
    assert len({r["id"] for r in first["rows"] + second["rows"]}) == 8

    # 逐条已读（幂等）；别人的通知 404。
    assert ok(api.post(f"/api/v1/notifications/{top['id']}/read", headers=bearer(bob))) == {
        "unreadCount": 7
    }
    assert ok(api.post(f"/api/v1/notifications/{top['id']}/read", headers=bearer(bob))) == {
        "unreadCount": 7
    }
    assert (
        api.post(f"/api/v1/notifications/{top['id']}/read", headers=bearer(carol)).status_code
        == 404
    )
    fake: FakeRealtime = api.app.state.realtime
    assert (bob.id, "notification.read", {"ids": [top["id"]], "unreadCount": 7}) in fake.events

    assert ok(api.post("/api/v1/notifications/read-all", headers=bearer(bob))) == {"unreadCount": 0}
    assert (bob.id, "notification.read", {"ids": None, "unreadCount": 0}) in fake.events
    assert ok(api.get("/api/v1/notifications/unread-count", headers=bearer(bob))) == {"count": 0}

    # 撤回后预览为空。
    async with session_factory() as db:
        await recall_message(
            db, NoopPublisher(), alice.id, UUID(group), message.message.id, datetime.now(UTC)
        )
    again = ok(api.get("/api/v1/notifications?limit=1", headers=bearer(bob)))["rows"][0]
    assert again["message"]["preview"] == "" and again["message"]["recalled"] is True


async def test_reading_the_conversation_reads_its_mentions(
    api, people, sync_db, session_factory, run_notify
):
    alice, bob = people["alice"], people["bob"]
    group = create_group(api, alice, bob)
    first = await send(session_factory, alice, group, "@Bob 1", [bob.id])
    second = await send(session_factory, alice, group, "@Bob 2", [bob.id])
    await run_notify(outbox(sync_db))
    assert ok(api.get("/api/v1/notifications/unread-count", headers=bearer(bob))) == {"count": 3}

    ok(
        api.post(
            f"/api/v1/conversations/{group}/read",
            json={"seq": first.message.seq},
            headers=bearer(bob),
        )
    )
    read = {n.message_id: n.read_at is not None for n in notifications_of(sync_db, bob)}
    assert read == {None: False, first.message.id: True, second.message.id: False}
    fake: FakeRealtime = api.app.state.realtime
    mention_id = next(
        str(n.id) for n in notifications_of(sync_db, bob) if n.message_id == first.message.id
    )
    assert (bob.id, "notification.read", {"ids": [mention_id], "unreadCount": 2}) in fake.events


def test_features_follow_queue_setting(client, api):
    assert ok(client.get("/api/v1/features")) == {"notifications": False, "aiAssistant": None}
    assert ok(api.get("/api/v1/features")) == {"notifications": True, "aiAssistant": None}


# ---- 端到端：worker 停止期间的事件在恢复后生成一次 ----


@pytest.mark.mq
async def test_end_to_end_backlog(mq, api, people, sync_db):
    alice, bob = people["alice"], people["bob"]
    create_group(api, alice, bob)  # worker 还没运行
    await mq.worker([notify])
    await eventually(lambda: len(notifications_of(sync_db, bob)) == 1, within=10)
    assert notifications_of(sync_db, bob)[0].type == "group_invited"
