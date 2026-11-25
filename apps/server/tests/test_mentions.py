"""@提及（docs/design/P3-03 第 5 节）：发送时过滤与写入、消息中的 mentions、会话的 mentionedMe。"""

from datetime import datetime
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from app.db.ids import new_id
from app.modules.conversations.models import ConversationMember
from app.modules.messages import service
from app.modules.messages.models import MessageMention
from app.modules.messages.recall import recall_message
from app.modules.realtime.publisher import NoopPublisher
from app.modules.realtime.schemas import SendMessageEvent
from app.modules.users.models import User
from tests import test_messages as messages_tests
from tests.helpers import bearer
from tests.test_messages import T0

pytestmark = [pytest.mark.db, pytest.mark.anyio]

# Alice、Bob、Carol、Dave；Alice 与 Bob 的私聊，Alice、Bob、Carol 的群聊（Dave 不在群里）。
users = messages_tests.users
chats = messages_tests.chats


@pytest.fixture
def send(session_factory):
    async def _send(
        sender: User,
        conversation_id: UUID,
        mentions: list[UUID] | None = None,
        content: str = "hi",
        client_id: str | None = None,
        now: datetime = T0,
    ) -> service.SendResult:
        async with session_factory() as db:
            me = await db.get(User, sender.id)
            assert me is not None
            return await service.send_message(
                db,
                me,
                conversation_id,
                client_id or new_id().hex,
                content,
                now,
                mentions=mentions,
            )

    return _send


def stored(sync_db) -> list[tuple[UUID, UUID, UUID, int]]:
    with sync_db() as db:
        return [
            (m.message_id, m.user_id, m.conversation_id, m.seq)
            for m in db.scalars(select(MessageMention).order_by(MessageMention.user_id))
        ]


def mentioned_me(client, user: User) -> dict[str, bool]:
    rows = client.get("/api/v1/conversations", headers=bearer(user)).json()["data"]["rows"]
    return {row["id"]: row["mentionedMe"] for row in rows}


def mark_read(client, user: User, conversation_id: UUID, seq: int) -> None:
    response = client.post(
        f"/api/v1/conversations/{conversation_id}/read", json={"seq": seq}, headers=bearer(user)
    )
    assert response.status_code == 200, response.text


# ---- 载荷 ----


def event(**fields) -> SendMessageEvent:
    return SendMessageEvent.model_validate(
        {"conversationId": str(new_id()), "clientMessageId": "c1", **fields}
    )


def test_payload_rules():
    ok = event(content="@Bob hi", mentions=[str(new_id())])
    assert ok.field_errors() == []
    assert event(content="hi").mentions is None

    image = event(type="image", fileId=str(new_id()), width=1, height=1, mentions=[str(new_id())])
    assert {"field": "mentions", "msg": "只有文字消息可以 @成员"} in image.field_errors()

    with pytest.raises(ValidationError) as too_many:
        event(content="hi", mentions=[str(new_id()) for _ in range(21)])
    assert too_many.value.errors()[0]["type"] == "too_long"
    with pytest.raises(ValidationError):
        event(content="hi", mentions=["bob"])


# ---- 发送 ----


async def test_group_mentions_are_filtered_and_stored(send, users, chats, sync_db):
    alice, bob, carol, dave = (users[n] for n in ("alice", "bob", "carol", "dave"))
    result = await send(
        alice, chats["group"], [carol.id, bob.id, alice.id, dave.id, bob.id], "@Carol @Bob"
    )

    expected = sorted([bob.id, carol.id])
    assert result.message.mentions == expected
    assert sorted(stored(sync_db)) == sorted(
        (result.message.id, uid, chats["group"], result.message.seq) for uid in expected
    )


async def test_direct_chats_ignore_mentions(send, users, chats, sync_db):
    result = await send(users["alice"], chats["direct"], [users["bob"].id])
    assert result.message.mentions == []
    assert stored(sync_db) == []


async def test_retry_does_not_duplicate_mentions(send, users, chats, sync_db):
    alice, bob = users["alice"], users["bob"]
    first = await send(alice, chats["group"], [bob.id], client_id="same")
    again = await send(alice, chats["group"], [bob.id], client_id="same")
    assert again.created is False
    assert again.message.mentions == first.message.mentions == [bob.id]
    assert len(stored(sync_db)) == 1


async def test_removed_members_are_not_mentioned(send, users, chats, sync_db):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    with sync_db() as db:
        db.execute(
            ConversationMember.__table__.delete().where(
                ConversationMember.conversation_id == chats["group"],
                ConversationMember.user_id == carol.id,
            )
        )
        db.commit()
    result = await send(alice, chats["group"], [bob.id, carol.id])
    assert result.message.mentions == [bob.id]


# ---- 读取 ----


async def test_history_returns_mentions_and_hides_them_after_recall(
    client, send, session_factory, users, chats
):
    alice, bob = users["alice"], users["bob"]
    kept = await send(alice, chats["group"], [bob.id], "@Bob 1")
    recalled = await send(alice, chats["group"], [bob.id], "@Bob 2")
    await send(alice, chats["group"], None, "plain")
    async with session_factory() as db:
        await recall_message(db, NoopPublisher(), alice.id, chats["group"], recalled.message.id, T0)

    rows = client.get(
        f"/api/v1/conversations/{chats['group']}/messages", headers=bearer(bob)
    ).json()["data"]["rows"]
    assert {row["seq"]: row["mentions"] for row in rows} == {
        kept.message.seq: [str(bob.id)],
        recalled.message.seq: [],
        kept.message.seq + 2: [],
    }


async def test_mentioned_me_follows_reads_and_recalls(client, send, session_factory, users, chats):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    group = str(chats["group"])

    first = await send(alice, chats["group"], [bob.id], "@Bob")
    assert mentioned_me(client, bob)[group] is True
    assert mentioned_me(client, carol)[group] is False
    assert mentioned_me(client, alice)[group] is False
    detail = client.get(f"/api/v1/conversations/{group}", headers=bearer(bob)).json()["data"]
    assert detail["mentionedMe"] is True

    # 读到那条消息后清除；之后没有提及 Bob 的新消息不会让它重新出现。
    mark_read(client, bob, chats["group"], first.message.seq)
    await send(alice, chats["group"], [carol.id], "@Carol")
    assert mentioned_me(client, bob)[group] is False
    assert mentioned_me(client, carol)[group] is True

    # 未读的提及被撤回后清除。
    second = await send(alice, chats["group"], [bob.id], "@Bob again")
    assert mentioned_me(client, bob)[group] is True
    async with session_factory() as db:
        await recall_message(db, NoopPublisher(), alice.id, chats["group"], second.message.id, T0)
    assert mentioned_me(client, bob)[group] is False
