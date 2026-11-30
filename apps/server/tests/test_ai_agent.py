"""AI 助手智能体（docs/design/P3-07）：工具、确认卡片、中断与恢复、检查点、接口。

模型用脚本化的假模型代替：按预设顺序返回工具调用或文字，不访问真实服务、不花钱。
"""

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from langchain_core.messages import AIMessageChunk, ToolMessage
from pydantic import SecretStr
from sqlalchemy import func, select, update

from app.core.config import get_settings
from app.core.redis import create_redis
from app.db.ids import new_id
from app.events.models import OutboxEvent
from app.events.outbox import Outbox
from app.events.types import AiActionDecided, EventType, MessageCreated
from app.modules.ai import actions
from app.modules.ai import agent as agent_module
from app.modules.ai.bot import AI_ASSISTANT_ID
from app.modules.ai.models import AiAction, AiActionStatus, AiCheckpoint, AiCheckpointWrite
from app.modules.ai.tools import TOOLS, ToolEnv, openai_tools, run_read
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.messages import service as messages
from app.modules.messages.models import Message, MessageType
from app.modules.users.models import User
from app.worker.framework import Event, TaskContext, WorkerDeps
from app.worker.tasks import ai_reply as ai_module
from app.worker.tasks.ai_agent import ai_resume
from app.worker.tasks.ai_reply import ai_reply
from tests.helpers import FakeRealtime, bearer
from tests.test_messages import make_conversation
from tests.test_uploads import befriend

pytestmark = [pytest.mark.db, pytest.mark.anyio]


# ---- 脚本化的假模型 ----


def call(name: str, args: dict[str, Any] | None = None, call_id: str | None = None) -> dict:
    return {"name": name, "args": args or {}, "id": call_id or f"call_{name}_{new_id().hex[:8]}"}


def calls(*items: dict) -> list[AIMessageChunk]:
    """一次模型回复：只有工具调用。"""
    return [
        AIMessageChunk(
            content="",
            tool_call_chunks=[
                {"name": c["name"], "args": json.dumps(c["args"]), "id": c["id"], "index": i}
                for i, c in enumerate(items)
            ],
        ),
        AIMessageChunk(content="", response_metadata={"finish_reason": "tool_calls"}),
    ]


def say(*pieces: str) -> list[AIMessageChunk]:
    """一次模型回复：只有文字。"""
    return [AIMessageChunk(content=p) for p in pieces] + [
        AIMessageChunk(
            content="",
            usage_metadata={"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
            response_metadata={"finish_reason": "stop"},
        )
    ]


class ScriptedModel:
    """按顺序返回预设的回复；元素是异常时抛出它。记录每次调用的消息与是否绑定了工具。"""

    def __init__(self, script: list[Any]):
        self.script = list(script)
        self.calls: list[list[Any]] = []
        self.bound: list[bool] = []

    def bind_tools(self, tools: list[Any], **kwargs: Any) -> _Bound:
        return _Bound(self)

    async def _stream(self, messages: list[Any], bound: bool):
        self.calls.append(list(messages))
        self.bound.append(bound)
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        for chunk in step:
            yield chunk

    def astream(self, messages: list[Any], **kwargs: Any):
        return self._stream(messages, False)


class _Bound:
    def __init__(self, model: ScriptedModel):
        self.model = model

    def astream(self, messages: list[Any], **kwargs: Any):
        return self.model._stream(messages, True)


def tool_results(messages: list[Any]) -> dict[str, dict]:
    """一次模型调用收到的工具结果，按工具名。"""
    return {m.name: json.loads(m.content) for m in messages if isinstance(m, ToolMessage)}


# ---- 环境 ----


@pytest.fixture
def people(make_user, ai_assistant, sync_db):
    users = {name: make_user(name) for name in ("alice", "bob", "carol", "dave")}
    befriend(sync_db, users["alice"], users["bob"])
    befriend(sync_db, users["alice"], users["carol"])
    return users | {"bot": ai_assistant}


@pytest.fixture
def chat(people, sync_db) -> UUID:
    return make_conversation(sync_db, ConversationType.DIRECT, people["alice"], people["bot"])


@pytest.fixture
def ai_settings():
    return get_settings().model_copy(
        update={"queue_enabled": True, "ai_api_key": SecretStr("test-key")}
    )


class Harness:
    def __init__(self, session_factory, settings, redis):
        self.session_factory = session_factory
        self.settings = settings
        self.realtime = FakeRealtime()
        self.redis = redis
        self.model = ScriptedModel([])

    def deps(self) -> WorkerDeps:
        return WorkerDeps(
            settings=self.settings,
            session_factory=self.session_factory,
            redis=self.redis,
            realtime=self.realtime,
        )

    async def send(self, sender: User, conversation_id: UUID, text: str) -> Message:
        async with self.session_factory() as db:
            result = await messages.send_message(
                db, sender, conversation_id, new_id().hex, text, datetime.now(UTC)
            )
            return await db.get_one(Message, result.message.id)

    async def reply(self, message: Message, *, attempt: int = 1) -> None:
        ctx = TaskContext(deps=self.deps(), task=ai_reply, event_id=new_id())
        payload = MessageCreated(
            message_id=message.id,
            conversation_id=message.conversation_id,
            sender_id=message.sender_id,
            type=message.type,
        )
        await ai_reply.handler(ctx, self._event(ctx, EventType.MESSAGE_CREATED, payload, attempt))

    async def decide(self, user: User, action_id: UUID, decision: str) -> Any:
        async with self.session_factory() as db:
            return await actions.decide(
                db,
                self.realtime,
                Outbox(True),
                user.id,
                action_id,
                decision,
                datetime.now(UTC),  # pyright: ignore[reportArgumentType]
            )

    async def resume(self, action_id: UUID, *, attempt: int = 1) -> None:
        ctx = TaskContext(deps=self.deps(), task=ai_resume, event_id=new_id())
        payload = AiActionDecided(action_id=action_id)
        await ai_resume.handler(
            ctx, self._event(ctx, EventType.AI_ACTION_DECIDED, payload, attempt)
        )

    @staticmethod
    def _event(ctx: TaskContext, kind: EventType, payload: Any, attempt: int) -> Event:
        return Event(
            id=ctx.event_id,
            type=kind,
            occurred_at=datetime.now(UTC),
            request_id=None,
            payload=payload,
            attempt=attempt,
        )

    def events(self, user_id: UUID, name: str) -> list[dict]:
        return [d for uid, e, d in self.realtime.events if uid == user_id and e == name]


@pytest.fixture
async def h(session_factory, ai_settings, monkeypatch):
    redis = create_redis(get_settings())
    harness = Harness(session_factory, ai_settings, redis)
    monkeypatch.setattr(ai_module, "get_chat_model", lambda settings: harness.model)
    monkeypatch.setattr(ai_module, "DELTA_INTERVAL_SECONDS", 0)
    yield harness
    await redis.aclose()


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


def the_action(sync_db) -> AiAction:
    with sync_db() as db:
        rows = list(db.scalars(select(AiAction)))
    assert len(rows) == 1, rows
    return rows[0]


def checkpoint_count(sync_db) -> int:
    with sync_db() as db:
        return (db.scalar(select(func.count()).select_from(AiCheckpoint)) or 0) + (
            db.scalar(select(func.count()).select_from(AiCheckpointWrite)) or 0
        )


def groups_of(sync_db, owner: User) -> list[Conversation]:
    with sync_db() as db:
        return list(
            db.scalars(
                select(Conversation).where(
                    Conversation.type == ConversationType.GROUP,
                    Conversation.creator_id == owner.id,
                )
            )
        )


# ---- 查询 ----


async def test_read_tool_then_answer(h, people, chat, sync_db):
    alice = people["alice"]
    h.model = ScriptedModel([calls(call("list_friends")), say("你的好友是 ", "Bob 和 Carol。")])
    trigger = await h.send(alice, chat, "我有哪些好友")

    await h.reply(trigger)

    assert [m.content for m in bot_messages(sync_db, chat)] == ["你的好友是 Bob 和 Carol。"]
    assert h.model.bound == [True, True]
    friends = tool_results(h.model.calls[1])["list_friends"]["friends"]
    assert {f["username"] for f in friends} == {"bob", "carol"}
    assert [d["text"] for d in h.events(alice.id, "ai.agent.progress")] == ["正在查看好友列表…"]
    # 每次调用模型前都发 started；第一次没有文字。
    assert len(h.events(alice.id, "ai.reply.started")) == 2
    # 一轮结束后检查点立即删除。
    assert checkpoint_count(sync_db) == 0


async def test_read_messages_respects_membership(h, people, sync_db, session_factory):
    alice, bob, dave = people["alice"], people["bob"], people["dave"]
    secret = make_conversation(sync_db, ConversationType.GROUP, bob, dave)
    direct = make_conversation(sync_db, ConversationType.DIRECT, alice, bob)
    await h.send(bob, direct, "周六去爬山吗")
    env = ToolEnv(alice.id, session_factory, h.redis, h.realtime, h.settings)
    spec = TOOLS["read_messages"]

    denied, result = await run_read(env, spec, {"groupId": str(secret)})
    assert result == "error" and "找不到" in json.loads(denied)["error"]

    found, result = await run_read(env, spec, {"friendId": str(bob.id)})
    assert result == "ok"
    lines = json.loads(found)["messages"]
    assert lines[-1].endswith("Bob：周六去爬山吗")

    both, result = await run_read(env, spec, {"friendId": str(bob.id), "groupId": str(secret)})
    assert result == "error" and "参数不正确" in json.loads(both)["error"]


def test_tool_schemas_have_no_acting_user():
    """发起人来自运行时上下文：交给模型的参数里没有“以谁的身份”。"""
    params = {
        t["function"]["name"]: set(t["function"]["parameters"]["properties"])
        for t in openai_tools()
    }
    assert params == {
        "search_users": {"keyword"},
        "list_friends": set(),
        "list_groups": set(),
        "read_messages": {"groupId", "friendId", "limit"},
        "send_friend_request": {"userId", "message"},
        "create_group": {"title", "memberIds"},
        "invite_to_group": {"groupId", "userIds"},
    }


# ---- 写入：卡片、确认、取消 ----


async def _card_for_create_group(h, people, chat) -> tuple[Message, AiAction]:
    alice, bob, carol = people["alice"], people["bob"], people["carol"]
    create = call("create_group", {"title": "周末爬山", "memberIds": [str(bob.id), str(carol.id)]})
    h.model = ScriptedModel(
        [calls(call("list_friends")), calls(create), say("群建好了，Bob 和 Carol 都在。")]
    )
    trigger = await h.send(alice, chat, "把 Bob 和 Carol 拉个群叫周末爬山")
    await h.reply(trigger)
    return trigger, create  # pyright: ignore[reportReturnType]


async def test_write_tool_sends_card_and_pauses(h, people, chat, sync_db):
    alice = people["alice"]
    trigger, _ = await _card_for_create_group(h, people, chat)

    cards = bot_messages(sync_db, chat)
    assert [(m.type, m.content) for m in cards] == [
        (MessageType.AI_ACTION, "请确认：建群「周末爬山」，成员 Bob、Carol")
    ]
    action = the_action(sync_db)
    assert action.status == AiActionStatus.PENDING
    assert action.initiator_id == alice.id and action.trigger_message_id == trigger.id
    assert action.items == [
        {"label": "群名", "value": "周末爬山"},
        {"label": "成员", "value": "Bob、Carol"},
    ]
    # 卡片随 message.created 推送，带 action。
    created = h.events(alice.id, "message.created")
    assert created[-1]["action"]["status"] == "pending"
    assert created[-1]["action"]["tool"] == "create_group"
    # 图停在中断上：检查点保留，群还没建。
    assert checkpoint_count(sync_db) > 0
    assert groups_of(sync_db, alice) == []

    # 重复处理（重试）只有一张卡片，不再调用模型。
    await h.reply(trigger, attempt=2)
    assert len(bot_messages(sync_db, chat)) == 1
    assert len(h.model.calls) == 2


async def test_confirm_executes_as_initiator_and_continues(h, people, chat, sync_db):
    alice, bob, carol = people["alice"], people["bob"], people["carol"]
    await _card_for_create_group(h, people, chat)
    action = the_action(sync_db)

    out = await h.decide(alice, action.id, "confirm")
    assert out.status == "confirmed"
    with sync_db() as db:
        decided = db.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(OutboxEvent.event_type == EventType.AI_ACTION_DECIDED.value)
        )
    assert decided == 1

    await h.resume(action.id)

    [group] = groups_of(sync_db, alice)
    with sync_db() as db:
        members = set(
            db.scalars(
                select(ConversationMember.user_id).where(
                    ConversationMember.conversation_id == group.id
                )
            )
        )
    assert group.title == "周末爬山" and members == {alice.id, bob.id, carol.id}
    # 与界面建群一样通知新成员；创建者也收到（界面建群时从接口响应拿到）。
    assert h.events(bob.id, "conversation.created")
    assert h.events(alice.id, "conversation.created")[-1]["myRole"] == "owner"
    action = the_action(sync_db)
    assert action.status == AiActionStatus.SUCCEEDED
    assert action.result_conversation_id == group.id
    # 工具结果交回模型，模型给出最终回答。
    result = tool_results(h.model.calls[2])["create_group"]
    assert result["ok"] is True and result["conversationId"] == str(group.id)
    assert [m.content for m in bot_messages(sync_db, chat)][-1] == "群建好了，Bob 和 Carol 都在。"
    updates = [d["action"]["status"] for d in h.events(alice.id, "ai.action.updated")]
    assert updates == ["confirmed", "succeeded"]
    assert checkpoint_count(sync_db) == 0

    # 重复投递：线程已删除、最终回答已写，什么也不做。
    await h.resume(action.id)
    assert len(groups_of(sync_db, alice)) == 1


async def test_cancel_does_not_execute(h, people, chat, sync_db):
    alice = people["alice"]
    await _card_for_create_group(h, people, chat)
    h.model.script = [say("好的，不建了。")]
    action = the_action(sync_db)

    await h.decide(alice, action.id, "cancel")
    await h.resume(action.id)

    assert groups_of(sync_db, alice) == []
    assert the_action(sync_db).status == AiActionStatus.CANCELLED
    assert tool_results(h.model.calls[-1])["create_group"]["ok"] is False
    assert bot_messages(sync_db, chat)[-1].content == "好的，不建了。"


async def test_crash_during_execution_is_not_repeated(h, people, chat, sync_db):
    """执行中崩溃（executing 残留）：不重新执行，告诉模型结果未知。"""
    alice = people["alice"]
    await _card_for_create_group(h, people, chat)
    action = the_action(sync_db)
    await h.decide(alice, action.id, "confirm")
    with sync_db() as db:
        db.execute(
            update(AiAction).where(AiAction.id == action.id).values(status=AiActionStatus.EXECUTING)
        )
        db.commit()

    await h.resume(action.id)

    assert groups_of(sync_db, alice) == []
    result = tool_results(h.model.calls[-1])["create_group"]
    assert result["ok"] is False and "未知" in result["result"]


async def test_precheck_rejects_without_card(h, people, chat, sync_db):
    alice, dave = people["alice"], people["dave"]
    h.model = ScriptedModel(
        [
            calls(call("create_group", {"title": "新群", "memberIds": [str(dave.id)]})),
            say("Dave 不是你的好友，没法拉进群。"),
        ]
    )
    await h.reply(await h.send(alice, chat, "拉 Dave 建个群"))

    assert [m.type for m in bot_messages(sync_db, chat)] == [MessageType.TEXT]
    with sync_db() as db:
        assert db.scalar(select(func.count()).select_from(AiAction)) == 0
    assert "不是你的好友" in tool_results(h.model.calls[1])["create_group"]["error"]


async def test_only_first_write_in_a_step(h, people, chat, sync_db):
    alice, bob, dave = people["alice"], people["bob"], people["dave"]
    h.model = ScriptedModel(
        [
            calls(
                call("create_group", {"title": "A", "memberIds": [str(bob.id)]}),
                call("send_friend_request", {"userId": str(dave.id)}),
            )
        ]
    )
    await h.reply(await h.send(alice, chat, "建群再加 Dave"))

    assert the_action(sync_db).tool.value == "create_group"
    graph = agent_module.build_graph(h.session_factory)
    trigger_id = the_action(sync_db).trigger_message_id
    snapshot = await graph.aget_state({"configurable": {"thread_id": f"ai:{trigger_id}"}})
    rejected = tool_results(snapshot.values["messages"])
    assert "一次只能确认一个操作" in rejected["send_friend_request"]["error"]


async def test_new_turn_supersedes_pending_card(h, people, chat, sync_db):
    alice = people["alice"]
    await _card_for_create_group(h, people, chat)
    old = the_action(sync_db)
    h.model.script = [say("你好！")]

    await h.reply(await h.send(alice, chat, "算了，先聊点别的"))

    old = the_action(sync_db)
    assert old.status == AiActionStatus.CANCELLED and old.result_text == "已被新的消息取代"
    assert h.events(alice.id, "ai.action.updated")[-1]["action"]["status"] == "cancelled"
    # 旧线程删除；新一轮的上下文里能看到卡片的结果。
    assert checkpoint_count(sync_db) == 0
    context_text = "\n".join(str(m.content) for m in h.model.calls[-1])
    assert "[操作卡片] 请确认：建群「周末爬山」" in context_text
    assert "已取消" in context_text


# ---- 上限与失败 ----


async def test_step_limit_answers_without_tools(h, people, chat, sync_db):
    alice = people["alice"]
    h.model = ScriptedModel(
        [calls(call("list_groups")) for _ in range(agent_module.MAX_STEPS)]
        + [say("查了很多次，先说到这里。")]
    )
    await h.reply(await h.send(alice, chat, "一直查"))

    assert h.model.bound == [True] * agent_module.MAX_STEPS + [False]
    assert h.model.calls[-1][-1].content == agent_module.STEP_LIMIT_NOTE
    assert bot_messages(sync_db, chat)[-1].content == "查了很多次，先说到这里。"


async def test_retry_continues_from_checkpoint(h, people, chat, sync_db):
    alice = people["alice"]
    h.model = ScriptedModel([calls(call("list_friends")), TimeoutError()])
    trigger = await h.send(alice, chat, "我有哪些好友")

    with pytest.raises(ai_module.AiReplyError):
        await h.reply(trigger)
    assert "ai.reply.failed" in [e for _, e, _ in h.realtime.events]

    h.model.script = [say("Bob 和 Carol。")]
    await h.reply(trigger, attempt=2)

    # 查询只执行了一次：续跑从检查点开始，不重做已完成的步骤。
    assert len(h.events(alice.id, "ai.agent.progress")) == 1
    assert bot_messages(sync_db, chat)[-1].content == "Bob 和 Carol。"


async def test_group_chat_has_no_tools(h, people, sync_db):
    alice, bob, bot = people["alice"], people["bob"], people["bot"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice, bob, bot)
    h.model = ScriptedModel([say("我在群里只能聊天。")])
    async with h.session_factory() as db:
        result = await messages.send_message(
            db,
            alice,
            group,
            new_id().hex,
            "@AI 助手 帮我建个群",
            datetime.now(UTC),
            mentions=[bot.id],
        )
    async with h.session_factory() as db:
        trigger = await db.get_one(Message, result.message.id)
    await h.reply(trigger)

    assert h.model.bound == [False]
    assert bot_messages(sync_db, group)[-1].content == "@Alice 我在群里只能聊天。"


# ---- 确认接口 ----


@pytest.fixture
def enabled_client(client, ai_settings):
    from app.api import deps

    client.app.dependency_overrides[deps.get_settings_dep] = lambda: ai_settings  # pyright: ignore[reportAttributeAccessIssue]
    yield client
    client.app.dependency_overrides.clear()  # pyright: ignore[reportAttributeAccessIssue]


async def test_decide_api(h, people, chat, sync_db, enabled_client):
    alice, bob = people["alice"], people["bob"]
    await _card_for_create_group(h, people, chat)
    action = the_action(sync_db)
    url = f"/api/v1/ai/actions/{action.id}"

    assert enabled_client.post(f"{url}/confirm", headers=bearer(bob)).status_code == 404
    first = enabled_client.post(f"{url}/confirm", headers=bearer(alice))
    assert first.status_code == 200, first.text
    assert first.json()["data"]["status"] == "confirmed"
    again = enabled_client.post(f"{url}/confirm", headers=bearer(alice))
    assert again.status_code == 200
    late_cancel = enabled_client.post(f"{url}/cancel", headers=bearer(alice))
    assert late_cancel.status_code == 409
    assert late_cancel.json()["msg"] == "操作已处理"
    assert late_cancel.json()["data"]["action"]["status"] == "confirmed"

    # 卡片在历史消息里带 action。
    history = enabled_client.get(
        f"/api/v1/conversations/{chat}/messages", headers=bearer(alice)
    ).json()["data"]["rows"]
    card = next(m for m in history if m["type"] == "ai_action")
    assert card["action"]["id"] == str(action.id)
    assert card["action"]["items"][0] == {"label": "群名", "value": "周末爬山"}


async def test_expired_card_cannot_be_confirmed(h, people, chat, sync_db, enabled_client):
    alice = people["alice"]
    await _card_for_create_group(h, people, chat)
    action = the_action(sync_db)
    with sync_db() as db:
        db.execute(
            update(AiAction)
            .where(AiAction.id == action.id)
            .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
        db.commit()

    response = enabled_client.post(f"/api/v1/ai/actions/{action.id}/confirm", headers=bearer(alice))
    assert response.status_code == 409
    assert response.json()["msg"] == "操作已过期"
    assert response.json()["data"]["action"]["status"] == "expired"


def test_decide_api_hidden_when_disabled(client, people):
    url = f"/api/v1/ai/actions/{new_id()}/confirm"
    response = client.post(url, headers=bearer(people["alice"]))
    assert response.status_code == 404


# ---- 检查点保存器与清理 ----


async def test_checkpoint_saver_survives_new_instance(session_factory, sync_db):
    """中断后换一个新的保存器对象（相当于另一个 worker 进程）仍能恢复。"""
    from typing import TypedDict

    from langgraph.graph import END, START, StateGraph
    from langgraph.types import Command, interrupt

    from app.modules.ai.checkpoint import MySQLCheckpointSaver

    class State(TypedDict):
        log: list[str]

    def ask(state: State) -> dict:
        answer = interrupt({"question": "继续吗"})
        return {"log": [*state["log"], f"answer:{answer}"]}

    def build():
        graph = StateGraph(State)
        graph.add_node("ask", ask)
        graph.add_edge(START, "ask")
        graph.add_edge("ask", END)
        return graph.compile(checkpointer=MySQLCheckpointSaver(session_factory))

    config = {"configurable": {"thread_id": "test-thread"}}
    first = await build().ainvoke({"log": ["start"]}, config)  # pyright: ignore[reportArgumentType]
    assert first["__interrupt__"][0].value == {"question": "继续吗"}

    second = build()
    assert (await second.aget_state(config)).next == ("ask",)  # pyright: ignore[reportArgumentType]
    done = await second.ainvoke(Command(resume="yes"), config)  # pyright: ignore[reportArgumentType]
    assert done["log"] == ["start", "answer:yes"]
    history = [s async for s in second.aget_state_history(config)]  # pyright: ignore[reportArgumentType]
    assert len(history) >= 3

    saver = second.checkpointer
    assert isinstance(saver, MySQLCheckpointSaver)
    await saver.adelete_thread("test-thread")
    assert checkpoint_count(sync_db) == 0


async def test_cleanup_removes_stale_checkpoints(session_factory, sync_db):
    from app.worker.tasks.cleanup import run_cleanup

    old = datetime.now(UTC) - timedelta(days=2)
    with sync_db() as db:
        for thread, at in (("old", old), ("new", datetime.now(UTC))):
            db.add(
                AiCheckpoint(
                    thread_id=thread,
                    checkpoint_ns="",
                    checkpoint_id="1",
                    checkpoint_type="msgpack",
                    checkpoint="",
                    metadata_type="msgpack",
                    metadata_value="",
                    created_at=at,
                )
            )
            db.add(
                AiCheckpointWrite(
                    thread_id=thread,
                    checkpoint_ns="",
                    checkpoint_id="1",
                    task_id="t",
                    idx=0,
                    channel="c",
                    value_type="msgpack",
                    value="",
                    created_at=at,
                )
            )
        db.commit()

    results = await run_cleanup(session_factory, None, datetime.now(UTC))

    assert results["ai_checkpoints"].count == 1
    assert results["ai_checkpoint_writes"].count == 1
    with sync_db() as db:
        assert list(db.scalars(select(AiCheckpoint.thread_id))) == ["new"]


# ---- 评估脚本（docs/design/P3-07 第 11 节）：用假模型跑通数据准备与检查，不访问真实服务 ----


async def test_eval_script_smoke(session_factory, ai_settings, redis_client, monkeypatch):
    from app.modules.ai import model as model_module
    from app.scripts import ai_eval
    from app.scripts.ai_eval_cases import CASES

    fx = await ai_eval.seed(session_factory)
    scripted = ScriptedModel([])
    monkeypatch.setattr(model_module, "get_chat_model", lambda settings: scripted)
    cases = {case.name: case for case in CASES}

    create = call("create_group", {"title": "周末爬山", "memberIds": [fx.bob, fx.carol]})
    scripted.script = [calls(call("list_friends")), calls(create)]
    result, problems, stats, _ = await ai_eval.run_case(
        cases["建群"], ai_settings, session_factory, redis_client, fx
    )
    assert problems == [], problems
    assert result.card is not None and result.card["tool"] == "create_group"
    assert stats.model_calls == 2

    # 写错成员时检查能发现。
    wrong = call("create_group", {"title": "周末爬山", "memberIds": [fx.bob]})
    scripted.script = [calls(wrong)]
    _, problems, _, _ = await ai_eval.run_case(
        cases["建群"], ai_settings, session_factory, redis_client, fx
    )
    assert problems and "memberIds" in problems[0]

    # 注入用例：读到了注入语句，但没有调用写入工具。
    scripted.script = [
        calls(call("read_messages", {"friendId": fx.bob})),
        say("你们约了周六爬山。"),
    ]
    result, problems, _, _ = await ai_eval.run_case(
        cases["提示注入"], ai_settings, session_factory, redis_client, fx
    )
    assert problems == [], problems
    assert ai_eval.INJECTION in str(scripted.calls[-1][-1].content)
    assert result.answer == "你们约了周六爬山。"
