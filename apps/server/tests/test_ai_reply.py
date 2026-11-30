"""AI 助手（docs/design/P3-06）：账号限制、私聊与邀请规则、ai_reply 任务。

模型用假的流式实现代替，不访问真实服务、不花钱。
"""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from langchain_core.messages import AIMessageChunk
from pydantic import SecretStr
from sqlalchemy import select, update

from app.core.config import get_settings
from app.core.redis import create_redis
from app.db.ids import new_id
from app.events.types import EventType, MessageCreated
from app.modules.ai import context as ai_context
from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.ai.context import ContextMessage, _Row, build_context
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.messages import service as messages
from app.modules.messages.models import Message, MessageMention, MessageType
from app.modules.users.models import User
from app.worker.framework import Event, TaskContext, WorkerDeps
from app.worker.tasks import ai_reply as ai_module
from app.worker.tasks.ai_reply import ai_reply
from tests.helpers import FakeRealtime, bearer
from tests.test_messages import make_conversation
from tests.test_uploads import befriend

pytestmark = [pytest.mark.db, pytest.mark.anyio]


# ---- 假模型 ----


class FakeModel:
    """按预设的文字分块流式返回；fail 为异常时在第一块之后抛出。"""

    def __init__(
        self,
        chunks: list[str],
        *,
        finish_reason: str = "stop",
        fail: Exception | None = None,
    ):
        self.chunks = chunks
        self.finish_reason = finish_reason
        self.fail = fail
        self.calls: list[list[Any]] = []
        self.bound_tools: list[Any] | None = None

    def bind_tools(self, tools: list[Any], **kwargs: Any) -> FakeModel:
        # 私聊走智能体（docs/design/P3-07），会先绑定工具。
        self.bound_tools = tools
        return self

    async def astream(self, messages: list[Any], **kwargs: Any):
        self.calls.append(messages)
        for index, piece in enumerate(self.chunks):
            yield AIMessageChunk(content=piece)
            if self.fail is not None and index == 0:
                raise self.fail
        yield AIMessageChunk(
            content="",
            usage_metadata={"input_tokens": 120, "output_tokens": 30, "total_tokens": 150},
            response_metadata={"finish_reason": self.finish_reason},
        )


class StatusError(Exception):
    def __init__(self, status_code: int):
        super().__init__(f"status {status_code}")
        self.status_code = status_code


# ---- 环境 ----


@pytest.fixture
def people(make_user, ai_assistant):
    return {name: make_user(name) for name in ("alice", "bob")} | {"bot": ai_assistant}


@pytest.fixture
def ai_settings():
    return get_settings().model_copy(
        update={
            "queue_enabled": True,
            "ai_api_key": SecretStr("test-key"),
            "ai_user_daily_limit": 20,
        }
    )


@pytest.fixture
async def run(session_factory, ai_settings, monkeypatch):
    """直接执行 ai_reply 的 handler；返回 (realtime, 运行函数)。"""
    realtime = FakeRealtime()
    redis = create_redis(get_settings())
    model_box: dict[str, Any] = {"model": FakeModel(["你好", "，我是 AI 助手。"])}
    monkeypatch.setattr(ai_module, "get_chat_model", lambda settings: model_box["model"])
    monkeypatch.setattr(ai_module, "DELTA_INTERVAL_SECONDS", 0)

    async def _run(message_id: UUID, *, attempt: int = 1, settings=None, event_id=None):
        async with session_factory() as db:
            message = await db.get(Message, message_id)
            assert message is not None
            payload = MessageCreated(
                message_id=message.id,
                conversation_id=message.conversation_id,
                sender_id=message.sender_id,
                type=message.type,
            )
        deps = WorkerDeps(
            settings=settings or ai_settings,
            session_factory=session_factory,
            redis=redis,
            realtime=realtime,
        )
        ctx = TaskContext(deps=deps, task=ai_reply, event_id=event_id or new_id())
        event = Event(
            id=ctx.event_id,
            type=EventType.MESSAGE_CREATED,
            occurred_at=datetime.now(UTC),
            request_id=None,
            payload=payload,
            attempt=attempt,
        )
        await ai_reply.handler(ctx, event)

    yield realtime, model_box, _run
    await redis.aclose()


async def send(session_factory, sender: User, conversation_id: UUID, text: str, mentions=None):
    async with session_factory() as db:
        result = await messages.send_message(
            db,
            sender,
            conversation_id,
            new_id().hex,
            text,
            datetime.now(UTC),
            mentions=mentions,
        )
    return result.message


def bot_messages(sync_db, conversation_id: UUID) -> list[Message]:
    with sync_db() as db:
        return list(
            db.scalars(
                select(Message)
                .where(
                    Message.conversation_id == conversation_id,
                    Message.sender_id == AI_ASSISTANT_ID,
                )
                .order_by(Message.seq)
            )
        )


def names(realtime: FakeRealtime, user_id: UUID) -> list[str]:
    return [event for uid, event, _ in realtime.events if uid == user_id]


# ---- 私聊 ----


async def test_direct_chat_streams_and_writes_one_reply(people, sync_db, session_factory, run):
    realtime, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    trigger = await send(session_factory, alice, chat, "你好")

    await run_task(trigger.id)

    replies = bot_messages(sync_db, chat)
    assert [m.content for m in replies] == ["你好，我是 AI 助手。"]
    assert replies[0].seq == trigger.seq + 1
    assert replies[0].client_message_id == f"ai:{trigger.id.hex}"
    assert names(realtime, alice.id) == [
        "ai.reply.started",
        "ai.reply.delta",
        "ai.reply.delta",
        "message.created",
    ]
    deltas = [d["text"] for uid, e, d in realtime.events if e == "ai.reply.delta"]
    assert deltas[-1] == "你好，我是 AI 助手。"
    # 发给模型的：系统提示 + 带名字的用户消息。
    sent = model_box["model"].calls[0]
    assert sent[0].type == "system"
    assert sent[1].content == "Alice：你好"

    # 同一条触发消息再处理一次（重复投递）：不会多出回复。
    await run_task(trigger.id)
    assert len(bot_messages(sync_db, chat)) == 1


async def test_does_not_reply_to_non_text_recalled_or_itself(people, sync_db, session_factory, run):
    realtime, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    recalled = await send(session_factory, alice, chat, "撤回这条")
    with sync_db() as db:
        row = db.get(Message, recalled.id)
        row.recalled_at = datetime.now(UTC)  # pyright: ignore[reportOptionalMemberAccess]
        row.recalled_by = alice.id  # pyright: ignore[reportOptionalMemberAccess]
        db.commit()
    await run_task(recalled.id)
    own = await send(session_factory, people["bot"], chat, "我自己说的")
    await run_task(own.id)
    assert model_box["model"].calls == []
    assert len(bot_messages(sync_db, chat)) == 1  # 只有它自己发的那条


async def test_disabled_without_key(people, sync_db, session_factory, run, ai_settings):
    _, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    trigger = await send(session_factory, alice, chat, "在吗")
    await run_task(trigger.id, settings=ai_settings.model_copy(update={"ai_api_key": None}))
    assert model_box["model"].calls == []
    assert bot_messages(sync_db, chat) == []


# ---- 群聊 ----


async def test_group_replies_only_when_mentioned(people, sync_db, session_factory, run):
    realtime, model_box, run_task = run
    alice, bob, bot = people["alice"], people["bob"], people["bot"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice, bob, bot)

    plain = await send(session_factory, alice, group, "大家好")
    to_bob = await send(session_factory, alice, group, "@Bob 在吗", mentions=[bob.id])
    await run_task(plain.id)
    await run_task(to_bob.id)
    assert model_box["model"].calls == []

    asked = await send(session_factory, alice, group, "@AI 助手 讲个笑话", mentions=[bot.id])
    await run_task(asked.id)
    replies = bot_messages(sync_db, group)
    assert [m.content for m in replies] == ["@Alice 你好，我是 AI 助手。"]
    # 回复 @提问人：登记为提及，提问人会看到高亮和“[有人@我]”，并由 notify 生成 @ 通知。
    with sync_db() as db:
        mentioned = list(
            db.scalars(
                select(MessageMention.user_id).where(MessageMention.message_id == replies[0].id)
            )
        )
    assert mentioned == [alice.id]
    deltas = [d["text"] for uid, e, d in realtime.events if e == "ai.reply.delta" and uid == bob.id]
    assert deltas[-1] == "@Alice 你好，我是 AI 助手。"
    # 所有成员都收到流式事件。
    assert "ai.reply.started" in names(realtime, bob.id)
    # 上下文包含之前的群消息。
    sent = model_box["model"].calls[0]
    assert [m.content for m in sent[1:]] == [
        "Alice：大家好\nAlice：@Bob 在吗\nAlice：@AI 助手 讲个笑话"
    ]


async def test_muted_bot_does_not_reply(people, sync_db, session_factory, run):
    _, model_box, run_task = run
    alice, bob, bot = people["alice"], people["bob"], people["bot"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice, bob, bot)
    with sync_db() as db:
        member = db.scalar(
            select(ConversationMember).where(
                ConversationMember.conversation_id == group,
                ConversationMember.user_id == bot.id,
            )
        )
        member.muted = True  # pyright: ignore[reportOptionalMemberAccess]
        db.commit()
    asked = await send(session_factory, alice, group, "@AI 助手 你好", mentions=[bot.id])
    await run_task(asked.id)
    assert model_box["model"].calls == []


# ---- 额度 ----


async def test_quota_reached_replies_fixed_text_without_model(
    people, sync_db, session_factory, run, ai_settings
):
    _, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    limited = ai_settings.model_copy(update={"ai_user_daily_limit": 1})

    first = await send(session_factory, alice, chat, "第一次")
    await run_task(first.id, settings=limited)
    second = await send(session_factory, alice, chat, "第二次")
    await run_task(second.id, settings=limited)

    assert len(model_box["model"].calls) == 1
    assert [m.content for m in bot_messages(sync_db, chat)][-1] == ai_module.TEXT_QUOTA_USER

    # 重试（attempt > 1）不再计数，也就不会因为重试被判为超限。
    third = await send(session_factory, alice, chat, "第三次")
    await run_task(third.id, settings=limited, attempt=2)
    assert len(model_box["model"].calls) == 2


async def test_global_quota(people, sync_db, session_factory, run, ai_settings):
    _, model_box, run_task = run
    alice, bob = people["alice"], people["bob"]
    limited = ai_settings.model_copy(update={"ai_global_daily_limit": 1})
    for user in (alice, bob):
        chat = make_conversation(sync_db, ConversationType.DIRECT, user, people["bot"])
        trigger = await send(session_factory, user, chat, "你好")
        await run_task(trigger.id, settings=limited)
    assert len(model_box["model"].calls) == 1
    bob_chat_reply = bot_messages(sync_db, chat)[-1].content  # pyright: ignore[reportPossiblyUnbound]
    assert bob_chat_reply == ai_module.TEXT_QUOTA_ALL


# ---- 失败与特殊结束 ----


async def test_retry_then_final_failure(people, sync_db, session_factory, run):
    realtime, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    trigger = await send(session_factory, alice, chat, "你好")
    model_box["model"] = FakeModel(["半截"], fail=TimeoutError())

    with pytest.raises(ai_module.AiReplyError):
        await run_task(trigger.id, attempt=1)
    assert "ai.reply.failed" in names(realtime, alice.id)
    assert bot_messages(sync_db, chat) == []

    # 最后一次（第 3 次）仍失败：回复固定文字，不抛出。
    await run_task(trigger.id, attempt=3)
    assert [m.content for m in bot_messages(sync_db, chat)] == [ai_module.TEXT_FAILED]


@pytest.mark.parametrize(
    ("status", "expected"),
    [(400, "这个问题我没法回答。"), (401, "暂时无法回答，请稍后再试。")],
)
async def test_fatal_errors_do_not_retry(people, sync_db, session_factory, run, status, expected):
    _, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    trigger = await send(session_factory, alice, chat, "你好")
    model_box["model"] = FakeModel(["x"], fail=StatusError(status))
    await run_task(trigger.id, attempt=1)
    assert [m.content for m in bot_messages(sync_db, chat)] == [expected]


async def test_length_and_content_filter(people, sync_db, session_factory, run):
    _, model_box, run_task = run
    alice = people["alice"]
    chat = make_conversation(sync_db, ConversationType.DIRECT, alice, people["bot"])
    long = await send(session_factory, alice, chat, "写长一点")
    model_box["model"] = FakeModel(["很长的回答"], finish_reason="length")
    await run_task(long.id)
    filtered = await send(session_factory, alice, chat, "敏感问题")
    model_box["model"] = FakeModel([""], finish_reason="content_filter")
    await run_task(filtered.id)
    assert [m.content for m in bot_messages(sync_db, chat)] == [
        "很长的回答" + ai_module.TRUNCATED_SUFFIX,
        ai_module.TEXT_REFUSED,
    ]


# ---- 上下文 ----


def row(sender: UUID, name: str, content: str, kind=MessageType.TEXT, file_name=None) -> _Row:
    return _Row(sender, name, kind, content, file_name)


def test_build_context_rules(monkeypatch):
    alice, bob = new_id(), new_id()
    rows = [
        row(AI_ASSISTANT_ID, "AI 助手", "开头的机器人消息被丢掉"),
        row(alice, "Alice", "看图"),
        row(alice, "Alice", "", MessageType.IMAGE),
        row(bob, "Bob", "", MessageType.FILE, "报告.pdf"),
        row(AI_ASSISTANT_ID, "AI 助手", "我看不到图片"),
        row(alice, "Alice", "好吧"),
    ]
    assert build_context(rows) == [
        ContextMessage("user", "Alice：看图\nAlice：[图片]\nBob：[文件] 报告.pdf"),
        ContextMessage("assistant", "我看不到图片"),
        ContextMessage("user", "Alice：好吧"),
    ]

    # 超长时从最早的开始丢，触发消息一定保留。
    monkeypatch.setattr(ai_context, "CONTEXT_CHARS", 12)
    assert build_context([row(alice, "Alice", "很早的一条消息"), row(alice, "Alice", "最新")]) == [
        ContextMessage("user", "Alice：最新")
    ]


# ---- 账号与规则 ----


def test_bot_account_restrictions(client, people, sync_db):
    alice = people["alice"]
    # 不能登录（按账号不存在处理）：登录需要验证码，这里只验证搜索、加好友、私聊、邀请。
    found = client.get(
        "/api/v1/users", params={"keyword": "ai_assistant"}, headers=bearer(alice)
    ).json()
    assert all(r["id"] != str(AI_ASSISTANT_ID) for r in found["data"]["rows"])

    request = client.post(
        "/api/v1/friend-requests",
        json={"toUserId": str(AI_ASSISTANT_ID), "message": ""},
        headers=bearer(alice),
    )
    assert request.status_code == 404

    # 不是好友也能和 AI 助手私聊。
    direct = client.post(
        "/api/v1/conversations",
        json={"type": "direct", "userId": str(AI_ASSISTANT_ID)},
        headers=bearer(alice),
    )
    assert direct.status_code == 201, direct.text
    members = {m["id"]: m for m in direct.json()["data"]["members"]}
    assert members[str(AI_ASSISTANT_ID)]["isBot"] is True
    assert members[str(alice.id)]["isBot"] is False
    assert direct.json()["data"]["canSend"] is True
    # 发过消息后出现在会话列表里，同样可以发送。
    conversation_id = direct.json()["data"]["id"]
    with sync_db() as db:
        db.add(
            Message(
                id=new_id(),
                conversation_id=UUID(conversation_id),
                seq=1,
                sender_id=alice.id,
                client_message_id="c1",
                type=MessageType.TEXT,
                content="你好",
                created_at=datetime.now(UTC),
            )
        )
        db.execute(
            update(Conversation)
            .where(Conversation.id == UUID(conversation_id))
            .values(last_seq=1, last_message_at=datetime.now(UTC))
        )
        db.commit()
    listed = client.get("/api/v1/conversations", headers=bearer(alice)).json()["data"]["rows"]
    assert [c["canSend"] for c in listed if c["id"] == conversation_id] == [True]


def test_invite_bot_and_role_rules(client, people, sync_db):
    alice, bob = people["alice"], people["bob"]
    befriend(sync_db, alice, bob)

    group = client.post(
        "/api/v1/conversations",
        json={"type": "group", "title": "测试群", "memberIds": [str(bob.id), str(AI_ASSISTANT_ID)]},
        headers=bearer(alice),
    )
    assert group.status_code == 201, group.text
    group_id = group.json()["data"]["id"]

    promote = client.patch(
        f"/api/v1/conversations/{group_id}/members/{AI_ASSISTANT_ID}",
        json={"role": "admin"},
        headers=bearer(alice),
    )
    assert promote.status_code == 422
    mute = client.patch(
        f"/api/v1/conversations/{group_id}/members/{AI_ASSISTANT_ID}",
        json={"muted": True},
        headers=bearer(alice),
    )
    assert mute.status_code == 200, mute.text
    removed = client.delete(
        f"/api/v1/conversations/{group_id}/members/{AI_ASSISTANT_ID}", headers=bearer(alice)
    )
    assert removed.status_code in (200, 204), removed.text


def test_features_show_assistant_only_when_enabled(client, monkeypatch):
    from app.modules.notifications import router as notifications_router

    assert client.get("/api/v1/features").json()["data"]["aiAssistant"] is None
    enabled = get_settings().model_copy(
        update={"queue_enabled": True, "ai_api_key": SecretStr("k")}
    )
    client.app.dependency_overrides[notifications_router.SettingsDep.__metadata__[0].dependency] = (  # pyright: ignore[reportAttributeAccessIssue]
        lambda: enabled
    )
    try:
        data = client.get("/api/v1/features").json()["data"]
    finally:
        client.app.dependency_overrides.clear()  # pyright: ignore[reportAttributeAccessIssue]
    assert data["aiAssistant"] == {"userId": str(AI_ASSISTANT_ID)}


def test_bot_cannot_log_in(client, people):
    from app.core.error_codes import ErrorCode
    from tests.helpers import known_captcha

    body = {"username": "ai_assistant", "password": "!", "captcha": known_captcha(client)}
    response = client.post("/api/v1/auth/login", json=body)
    assert response.json()["code"] == ErrorCode.AUTH_ACCOUNT_NOT_FOUND


async def test_bot_is_not_synced_to_mall(people, session_factory):
    from app.scripts.sync_mall_users import _select_users

    async with session_factory() as db:
        users = await _select_users(db, [])
    assert AI_ASSISTANT_ID not in {u.id for u in users}
    assert {u.username for u in users} == {"alice", "bob"}


def test_with_mention_keeps_within_limit():
    long = "字" * 3000
    result = ai_module._with_mention("@Alice ", long)
    assert result.startswith("@Alice ")
    assert result.endswith(ai_module.TRUNCATED_SUFFIX)
    assert len(result) == 2000
    assert ai_module._with_mention("", "原文") == "原文"


def test_notices_are_not_sent_to_model():
    """后端写的系统提示（额度用完等）不进上下文，模型不会照着说（2026-11-30 的问题）。"""
    from app.modules.ai.agent import AGENT_PROMPT
    from app.modules.ai.context import SYSTEM_PROMPT
    from app.modules.ai.notices import TEXT_FAILED, TEXT_QUOTA_USER, is_notice

    alice = new_id()
    rows = [
        row(alice, "Alice", "hi"),
        row(AI_ASSISTANT_ID, "AI 助手", TEXT_QUOTA_USER),
        row(alice, "Alice", "你是谁"),
        row(AI_ASSISTANT_ID, "AI 助手", "@Alice " + TEXT_FAILED),
        row(alice, "Alice", "在吗"),
        row(AI_ASSISTANT_ID, "AI 助手", "在的"),
        row(alice, "Alice", "hi"),
    ]
    assert build_context(rows) == [
        ContextMessage("user", "Alice：hi\nAlice：你是谁\nAlice：在吗"),
        ContextMessage("assistant", "在的"),
        ContextMessage("user", "Alice：hi"),
    ]
    # 用户自己发的同样文字不算系统提示；正文里只是提到也不算。
    assert build_context([row(alice, "Alice", TEXT_QUOTA_USER)])[0].text.endswith(TEXT_QUOTA_USER)
    assert not is_notice("他说：" + TEXT_QUOTA_USER)
    # 模型照着学出来的“次数用完”也不交给模型；正常聊到“次数”“额度”的不受影响。
    claimed = row(AI_ASSISTANT_ID, "AI 助手", "我在。不过今天提问次数已经用完了，明天再来吧。")
    normal = row(AI_ASSISTANT_ID, "AI 助手", "跑步的次数可以每周三次，信用卡额度可以申请提高。")
    assert build_context([row(alice, "Alice", "hi"), claimed, row(alice, "Alice", "hi")]) == [
        ContextMessage("user", "Alice：hi\nAlice：hi")
    ]
    assert build_context([row(alice, "Alice", "问"), normal])[-1].role == "assistant"
    # 两个系统提示词都告诉模型额度不归它管。
    assert "提问次数、额度由系统控制" in SYSTEM_PROMPT
    assert "提问次数、额度由系统控制" in AGENT_PROMPT
