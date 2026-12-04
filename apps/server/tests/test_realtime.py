"""Socket.IO：握手、message.send、令牌过期、会话吊销、投递与多进程。

对应 docs/design/P1-04 第 3 节与 8.1 节的用例。

连接层用真实服务测：live_server 在随机端口运行 create_asgi_app()，测试用 python-socketio 的
AsyncClient 连接；两个 live_server 共用同一个 Redis，模拟两个 API 进程。
"""

import asyncio
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
import socketio
from redis.asyncio import Redis
from sqlalchemy import func, select, update

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.db.ids import new_id
from app.modules.auth import service as auth_service
from app.modules.auth.captcha import KEY_PREFIX as CAPTCHA_KEY_PREFIX
from app.modules.auth.models import RevokedReason
from app.modules.auth.revocation import revoke_access
from app.modules.auth.tokens import create_access_token
from app.modules.conversations.models import ConversationType
from app.modules.messages import service as messages_service
from app.modules.messages.models import Message
from app.modules.realtime import handlers
from app.modules.realtime import presence as presence_module
from app.modules.realtime.presence import Presence
from app.modules.users.models import User
from tests.helpers import KNOWN_CAPTCHA
from tests.live_server import LiveServer
from tests.test_conversations import befriend
from tests.test_messages import make_conversation

pytestmark = [pytest.mark.db, pytest.mark.anyio]

SETTINGS = get_settings()
WAIT = 5.0


async def eventually(check: Callable[[], bool], within: float = WAIT) -> None:
    """轮询直到条件成立。事件来自服务线程，没有可以 await 的对象，只能轮询。"""
    deadline = asyncio.get_running_loop().time() + within
    while not check():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("条件在超时前没有成立")
        await asyncio.sleep(0.05)


def token_for(user: User, *, session_id: UUID | None = None, issued: datetime | None = None) -> str:
    return create_access_token(
        user.id, session_id or new_id(), SETTINGS, issued or datetime.now(UTC)
    )


class Client:
    """一个 Socket.IO 连接，记录收到的全部事件。"""

    def __init__(self, server: LiveServer, token: str | None = None, auth: Any = ...):
        self.server = server
        self.auth = {"token": token} if auth is ... else auth
        self.sio = socketio.AsyncClient(reconnection=False)
        self.events: list[tuple[str, Any]] = []
        self.refused: Any = None

        @self.sio.on("*")
        async def any_event(event: str, data: Any = None) -> None:
            self.events.append((event, data))

        @self.sio.event
        async def connect_error(data: Any) -> None:
            self.refused = data

    async def connect(
        self,
        url: str | None = None,
        transports: list[str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Client:
        await self.sio.connect(
            url or self.server.url,
            socketio_path="api/socket.io",
            transports=transports or ["websocket"],
            auth=self.auth,
            headers=headers or {},
            wait_timeout=WAIT,
        )
        return self

    async def refused_code(self, **kwargs) -> int:
        with pytest.raises(socketio.exceptions.ConnectionError):
            await self.connect(**kwargs)
        assert self.refused is not None
        return self.refused["data"]["code"]

    async def send(self, payload: Any) -> dict[str, Any]:
        return await self.sio.call("message.send", payload, timeout=WAIT)

    def received(self, event: str) -> list[Any]:
        return [data for name, data in self.events if name == event]

    @property
    def sid(self) -> str:
        sid = self.sio.get_sid()
        assert sid is not None
        return sid

    async def close(self) -> None:
        if self.sio.connected:
            await self.sio.disconnect()
        # 来源检查拒绝握手时没有建立连接，disconnect 不会关闭 python-engineio 的 aiohttp 会话。
        elif self.sio.eio.http and not self.sio.eio.http.closed:
            await self.sio.eio.http.close()


@pytest.fixture
async def clients():
    """创建的连接在测试结束时全部断开。"""
    created: list[Client] = []

    def make(server: LiveServer, token: str | None = None, auth: Any = ...) -> Client:
        client = Client(server, token, auth)
        created.append(client)
        return client

    yield make
    for client in created:
        await client.close()


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    people = {name: make_user(name) for name in ("alice", "bob", "carol", "dave")}
    befriend(sync_db, people["alice"], people["bob"])
    befriend(sync_db, people["alice"], people["carol"])
    return people


def payload(conversation_id: UUID | str, content: str = "hi", client_id: str | None = None):
    return {
        "conversationId": str(conversation_id),
        "clientMessageId": client_id or new_id().hex,
        "content": content,
    }


def message_count(sync_db, conversation_id: UUID) -> int:
    with sync_db() as db:
        return db.scalar(
            select(func.count())
            .select_from(Message)
            .where(Message.conversation_id == conversation_id)
        )


# ---- 握手 ----


async def test_handshake_rejections(live_server, clients, users, sync_db, redis_client):
    alice = users["alice"]
    expired = token_for(alice, issued=datetime.now(UTC) - timedelta(hours=1))
    revoked_sid = new_id()
    # 用测试自己的 Redis 客户端：服务端的客户端属于服务线程的事件循环，不能在这里使用。
    await revoke_access(redis_client, [revoked_sid], 900, reason=RevokedReason.LOGOUT)

    assert await clients(live_server, auth=None).refused_code() == ErrorCode.UNAUTHENTICATED
    assert await clients(live_server, auth={}).refused_code() == ErrorCode.UNAUTHENTICATED
    assert await clients(live_server, expired).refused_code() == ErrorCode.TOKEN_EXPIRED
    assert await clients(live_server, "not-a-jwt").refused_code() == ErrorCode.TOKEN_INVALID
    revoked = token_for(alice, session_id=revoked_sid)
    assert await clients(live_server, revoked).refused_code() == ErrorCode.TOKEN_INVALID
    # 令牌放在查询参数里不被接受。
    query = f"{live_server.url}?token={token_for(alice)}"
    assert await clients(live_server, auth=None).refused_code(url=query) == 401000

    with sync_db() as db:
        db.execute(update(User).where(User.id == alice.id).values(status="disabled"))
        db.commit()
    assert await clients(live_server, token_for(alice)).refused_code() == ErrorCode.TOKEN_INVALID


async def test_handshake_joins_only_personal_and_session_rooms(live_server, clients, users):
    alice = users["alice"]
    session_id = new_id()

    client = await clients(live_server, token_for(alice, session_id=session_id)).connect()

    rooms = set(live_server.realtime.sio.rooms(client.sid))
    assert rooms == {client.sid, f"user:{alice.id}", f"session:{session_id}"}


async def test_handshake_allows_whitelisted_and_same_origin(live_server_factory, clients, users):
    """CORS_ALLOWED_ORIGINS（docs/PRD/02-多端规划.md 第 4 节）：放行白名单和同源，拒绝其他来源。"""
    token = token_for(users["alice"])
    server = live_server_factory(
        SETTINGS.model_copy(update={"cors_allowed_origins": ["http://localhost:5174"]})
    )

    await clients(server, token).connect(headers={"Origin": "http://localhost:5174"})
    # Web 端经同源代理访问，配置白名单后仍然放行。
    await clients(server, token).connect(headers={"Origin": server.url})
    with pytest.raises(socketio.exceptions.ConnectionError):
        await clients(server, token).connect(headers={"Origin": "http://evil.example"})


async def test_handshake_rejects_cross_origin_by_default(live_server, clients, users):
    token = token_for(users["alice"])

    await clients(live_server, token).connect(headers={"Origin": live_server.url})
    with pytest.raises(socketio.exceptions.ConnectionError):
        await clients(live_server, token).connect(headers={"Origin": "http://localhost:5174"})


async def test_long_polling_is_rejected(live_server):
    """只接受 websocket：长轮询的握手请求直接返回 400。"""
    async with httpx.AsyncClient(base_url=live_server.url) as http:
        response = await http.get("/api/socket.io/", params={"EIO": "4", "transport": "polling"})

    assert response.status_code == 400


# ---- message.send ----


async def test_send_records_sender_ip(live_server, clients, users, sync_db):
    """messages.sender_ip 记录发送连接的客户端 IP；经代理时取 X-Forwarded-For；不出现在消息里。"""
    alice, bob = users["alice"], users["bob"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice, bob)
    direct = await clients(live_server, token_for(alice)).connect()
    # 测试服务从 127.0.0.1 收到连接，在 uvicorn 默认信任的代理地址内，等同生产环境经 Caddy 转发。
    proxied = await clients(live_server, token_for(bob)).connect(
        headers={"X-Forwarded-For": "203.0.113.7"}
    )

    first = await direct.send(payload(group, "直连", "ip-1"))
    second = await proxied.send(payload(group, "经代理", "ip-2"))

    assert first["code"] == 0 and second["code"] == 0
    assert "senderIp" not in first["data"] and "sender_ip" not in first["data"]
    with sync_db() as db:
        ips = dict(
            db.execute(
                select(Message.client_message_id, Message.sender_ip).where(
                    Message.conversation_id == group
                )
            ).all()
        )
    assert ips == {"ip-1": "127.0.0.1", "ip-2": "203.0.113.7"}


async def test_send_ack_and_broadcast(live_server, clients, users, sync_db):
    alice, bob, carol, dave = users["alice"], users["bob"], users["carol"], users["dave"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice, bob, carol)
    sender = await clients(live_server, token_for(alice)).connect()
    alice_other_tab = await clients(live_server, token_for(alice)).connect()
    bob_conn = await clients(live_server, token_for(bob)).connect()
    carol_conn = await clients(live_server, token_for(carol)).connect()
    dave_conn = await clients(live_server, token_for(dave)).connect()

    reply = await sender.send(payload(group, "  第一行\r\n第二行  ", "c-1"))

    assert reply["code"] == 0 and reply["msg"] == "ok" and reply["requestId"]
    message = reply["data"]
    assert message["seq"] == 1 and message["content"] == "第一行\n第二行"
    assert message["clientMessageId"] == "c-1"
    assert message["sender"]["username"] == "alice"
    for receiver in (alice_other_tab, bob_conn, carol_conn):
        await eventually(lambda r=receiver: len(r.received("message.created")) == 1)
        assert receiver.received("message.created") == [message]
    await asyncio.sleep(0.3)
    # 发送连接只从 ack 拿到这条消息；非成员收不到；同一连接不会收到两次。
    assert sender.received("message.created") == []
    assert dave_conn.received("message.created") == []
    assert len(bob_conn.received("message.created")) == 1

    # 重复的 clientMessageId：ack 原消息，不再广播。
    again = await sender.send(payload(group, "改了", "c-1"))
    assert again["code"] == 0 and again["data"] == message
    await asyncio.sleep(0.3)
    assert len(bob_conn.received("message.created")) == 1


async def test_send_errors(live_server, clients, users, sync_db, monkeypatch, caplog):
    alice, dave = users["alice"], users["dave"]
    direct = make_conversation(sync_db, ConversationType.DIRECT, alice, users["bob"])
    client = await clients(live_server, token_for(alice)).connect()

    invalid = await client.send({"conversationId": "x", "clientMessageId": "", "content": " "})
    assert invalid["code"] == ErrorCode.VALIDATION_FAILED
    assert [f["field"] for f in invalid["data"]["fields"]] == [
        "conversationId",
        "clientMessageId",
        "content",
    ]
    assert (await client.send(None))["code"] == ErrorCode.VALIDATION_FAILED

    outsider = await clients(live_server, token_for(dave)).connect()
    not_member = await outsider.send(payload(direct))
    assert not_member["code"] == ErrorCode.NOT_FOUND and not_member["msg"] == "会话不存在"

    async def broken(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(messages_service, "send_message", broken)
    with caplog.at_level(logging.ERROR, logger="im_mall.realtime"):
        failed = await client.send(payload(direct))
    assert failed["code"] == ErrorCode.INTERNAL_ERROR and failed["data"] is None
    assert "boom" not in str(failed)
    assert "socket_event_failed" in caplog.text
    # 连接不断开，之后仍可以发送。
    monkeypatch.undo()
    assert client.sio.connected
    assert (await client.send(payload(direct)))["code"] == 0


async def test_send_rate_limit(live_server, clients, users, sync_db):
    alice = users["alice"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice)
    client = await clients(live_server, token_for(alice)).connect()

    replies = [await client.send(payload(group, str(i))) for i in range(21)]

    assert [r["code"] for r in replies[:20]] == [0] * 20
    limited = replies[20]
    assert limited["code"] == ErrorCode.TOO_MANY_REQUESTS
    assert limited["msg"] == "发送太频繁，请稍后再试"
    assert 1 <= limited["data"]["retryAfter"] <= 10
    # 被限流的消息不写数据库。
    assert message_count(sync_db, group) == 20


async def test_send_is_allowed_when_rate_limit_redis_fails(live_server, users, sync_db, caplog):
    """限流时 Redis 不可用：放行并记录 rate_limit_skipped（Redis 使用规范第 4 节）。"""
    from redis.exceptions import ConnectionError as RedisConnectionError

    alice = users["alice"]
    group = make_conversation(sync_db, ConversationType.GROUP, alice)

    async def unavailable(*args, **kwargs):
        raise RedisConnectionError("down")

    limiter = live_server.app.state.rate_limiter
    limiter._hit = unavailable
    client = Client(live_server, token_for(alice))
    await client.connect()
    try:
        with caplog.at_level(logging.WARNING, logger="im_mall.rate_limit"):
            reply = await client.send(payload(group))
    finally:
        await client.close()

    assert reply["code"] == 0
    assert "rate_limit_skipped key=im:msg:send_rl" in caplog.text


# ---- 令牌过期与会话吊销 ----


async def test_connection_is_closed_when_token_expires(live_server, clients, users):
    alice = users["alice"]
    # 约 2 秒后过期（JWT 的 exp 精确到秒）。
    issued = datetime.now(UTC) - timedelta(seconds=SETTINGS.access_token_ttl_seconds - 2)
    client = await clients(live_server, token_for(alice, issued=issued)).connect()

    await eventually(lambda: not client.sio.connected, within=6)

    assert client.received("error") == [{"code": ErrorCode.TOKEN_EXPIRED, "msg": "登录已过期"}]


async def test_send_after_expiry_but_before_disconnect_is_rejected():
    """定时器触发前的极短时间内发送：ack 401001，不执行业务（直接调用处理逻辑）。"""
    session = {"expires_at": datetime.now(UTC) - timedelta(seconds=1)}

    reply = await handlers._send(None, "sid", session, new_id(), {}, "request-1")  # type: ignore[arg-type]

    assert reply["code"] == ErrorCode.TOKEN_EXPIRED and reply["requestId"] == "request-1"


async def _login(session_factory, user: User) -> tuple[str, str, UUID]:
    """新建一个真实的登录会话，返回 (access token, refresh token, 会话 ID)。"""
    async with session_factory() as db:
        auth_session, pair = await auth_service.start_session(
            db, user.id, SETTINGS, datetime.now(UTC)
        )
        await db.commit()
    return pair.access_token, pair.refresh_token, auth_session.id


async def test_logout_disconnects_only_that_session(live_server, clients, users, session_factory):
    alice = users["alice"]
    access, refresh, _ = await _login(session_factory, alice)
    other_access, _, _ = await _login(session_factory, alice)
    tab = await clients(live_server, access).connect()
    other_tab = await clients(live_server, other_access).connect()

    async with httpx.AsyncClient(base_url=live_server.url) as http:
        response = await http.post("/api/v1/auth/logout", json={"refreshToken": refresh})
    assert response.json()["code"] == 0

    await eventually(lambda: not tab.sio.connected)
    assert tab.received("error") == [
        {"code": ErrorCode.TOKEN_INVALID, "msg": "登录已失效，请重新登录"}
    ]
    # 用旧令牌重连被拒；同一用户的另一个登录会话不受影响。
    assert await clients(live_server, access).refused_code() == ErrorCode.TOKEN_INVALID
    await asyncio.sleep(0.3)
    assert other_tab.sio.connected


async def test_revocation_reaches_connections_on_other_processes(
    live_server_factory, clients, users, session_factory, redis_client
):
    alice = users["alice"]
    first, second = live_server_factory(), live_server_factory()
    access, refresh, session_id = await _login(session_factory, alice)
    on_first = await clients(first, access).connect()

    # 在另一个实例上退出（模拟另一个进程），本实例上的连接同样被断开。
    async with httpx.AsyncClient(base_url=second.url) as http:
        await http.post("/api/v1/auth/logout", json={"refreshToken": refresh})
    await eventually(lambda: not on_first.sio.connected)

    # 直接调用 revoke_access()（模拟重置密码脚本）同样生效。
    access2, _, session2 = await _login(session_factory, alice)
    again = await clients(second, access2).connect()
    await revoke_access(redis_client, [session2], 900, reason=RevokedReason.FORCED_LOGOUT)
    await eventually(lambda: not again.sio.connected)
    assert again.received("error")[0]["code"] == ErrorCode.TOKEN_INVALID
    assert session_id != session2


# ---- 投递 ----


async def test_new_conversations_reach_online_members(live_server, clients, users):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    alice_conn = await clients(live_server, token_for(alice)).connect()
    bob_conn = await clients(live_server, token_for(bob)).connect()
    carol_conn = await clients(live_server, token_for(carol)).connect()
    headers = {"Authorization": f"Bearer {token_for(alice)}"}

    async with httpx.AsyncClient(base_url=live_server.url, headers=headers) as http:
        group = (
            await http.post(
                "/api/v1/conversations",
                json={"type": "group", "title": "新群", "memberIds": [str(bob.id), str(carol.id)]},
            )
        ).json()["data"]
        direct = (
            await http.post("/api/v1/conversations", json={"type": "direct", "userId": str(bob.id)})
        ).json()["data"]

    # 群聊创建后其他成员收到 conversation.created，不重连就能收到第一条消息。
    await eventually(lambda: len(carol_conn.received("conversation.created")) == 1)
    assert carol_conn.received("conversation.created")[0]["id"] == group["id"]
    assert alice_conn.received("conversation.created") == []
    await alice_conn.send(payload(group["id"], "大家好"))
    await eventually(lambda: len(carol_conn.received("message.created")) == 1)
    # 新建私聊不通知对方；第一条消息照样送达。
    await alice_conn.send(payload(direct["id"], "私聊"))
    await eventually(lambda: len(bob_conn.received("message.created")) == 2)
    assert {m["conversationId"] for m in bob_conn.received("message.created")} == {
        group["id"],
        direct["id"],
    }


async def test_friend_events_reach_the_personal_room(live_server, clients, users):
    alice, dave = users["alice"], users["dave"]
    alice_conn = await clients(live_server, token_for(alice)).connect()
    dave_conn = await clients(live_server, token_for(dave)).connect()

    async with httpx.AsyncClient(base_url=live_server.url) as http:
        sent = (
            await http.post(
                "/api/v1/friend-requests",
                json={"toUserId": str(alice.id)},
                headers={"Authorization": f"Bearer {token_for(dave)}"},
            )
        ).json()["data"]
        await eventually(lambda: len(alice_conn.received("friend.request.created")) == 1)
        await http.patch(
            f"/api/v1/friend-requests/{sent['id']}",
            json={"status": "accepted"},
            headers={"Authorization": f"Bearer {token_for(alice)}"},
        )

    await eventually(lambda: len(dave_conn.received("friend.request.accepted")) == 1)
    assert dave_conn.received("friend.request.accepted")[0]["friend"]["username"] == "alice"


async def test_two_processes_deliver_to_each_other(
    live_server_factory, clients, users, sync_db, redis_client
):
    """PRD 第 8 节第 14 条：连在不同进程上的用户能实时收发，验证码在进程之间共享。"""
    alice, bob, dave = users["alice"], users["bob"], users["dave"]
    first, second = live_server_factory(), live_server_factory()
    direct = make_conversation(sync_db, ConversationType.DIRECT, alice, bob)
    alice_conn = await clients(first, token_for(alice)).connect()
    bob_conn = await clients(second, token_for(bob)).connect()

    reply = await alice_conn.send(payload(direct, "跨进程"))
    await eventually(lambda: bob_conn.received("message.created") == [reply["data"]])
    await bob_conn.send(payload(direct, "收到"))
    await eventually(lambda: len(alice_conn.received("message.created")) == 1)

    async with httpx.AsyncClient() as http:
        group = await http.post(
            f"{first.url}/api/v1/conversations",
            json={"type": "group", "title": "跨进程群", "memberIds": [str(bob.id)]},
            headers={"Authorization": f"Bearer {token_for(alice)}"},
        )
        assert group.status_code == 201
        await eventually(lambda: len(bob_conn.received("conversation.created")) == 1)

        await http.post(
            f"{second.url}/api/v1/friend-requests",
            json={"toUserId": str(alice.id)},
            headers={"Authorization": f"Bearer {token_for(dave)}"},
        )
        await eventually(lambda: len(alice_conn.received("friend.request.created")) == 1)

        # 图形验证码在实例 1 生成，在实例 2 登录时使用。
        created = await http.post(f"{first.url}/api/v1/captchas")
        captcha_id = created.json()["data"]["id"]
        await redis_client.set(f"{CAPTCHA_KEY_PREFIX}{captcha_id}", KNOWN_CAPTCHA, ex=120)
        login = await http.post(
            f"{second.url}/api/v1/auth/login",
            json={
                "username": "nobody",
                "password": "whatever-123",
                "captcha": {"id": captcha_id, "code": KNOWN_CAPTCHA},
            },
        )
    # 验证码通过后才会走到“账号不存在”。
    assert login.json()["code"] == ErrorCode.AUTH_ACCOUNT_NOT_FOUND


# ---- 在线状态 ----

PRESENCE = "presence.changed"


async def _friends_online(server: LiveServer, user: User) -> dict[str, bool]:
    async with httpx.AsyncClient(base_url=server.url) as http:
        response = await http.get(
            "/api/v1/friends", headers={"Authorization": f"Bearer {token_for(user)}"}
        )
    return {row["username"]: row["online"] for row in response.json()["data"]["rows"]}


async def test_presence_reaches_friends_and_friend_list(live_server, clients, users):
    alice, bob, dave = users["alice"], users["bob"], users["dave"]
    live_server.realtime.offline_grace = 0.2
    alice_conn = await clients(live_server, token_for(alice)).connect()
    dave_conn = await clients(live_server, token_for(dave)).connect()
    assert await _friends_online(live_server, alice) == {"bob": False, "carol": False}

    bob_conn = await clients(live_server, token_for(bob)).connect()

    # 好友收到上线通知，不是好友的人收不到；好友列表带上在线状态。
    online = {"userId": str(bob.id), "online": True}
    await eventually(lambda: alice_conn.received(PRESENCE) == [online])
    assert await _friends_online(live_server, alice) == {"bob": True, "carol": False}
    assert dave_conn.received(PRESENCE) == []

    await bob_conn.close()

    offline = {"userId": str(bob.id), "online": False}
    await eventually(lambda: alice_conn.received(PRESENCE) == [online, offline])
    assert await _friends_online(live_server, alice) == {"bob": False, "carol": False}


async def test_other_tabs_and_quick_reconnects_do_not_flap(live_server, clients, users):
    alice, bob = users["alice"], users["bob"]
    live_server.realtime.offline_grace = 1.0
    alice_conn = await clients(live_server, token_for(alice)).connect()
    first_tab = await clients(live_server, token_for(bob)).connect()
    await eventually(lambda: len(alice_conn.received(PRESENCE)) == 1)

    # 第二个标签页：已经在线，不再通知；关掉其中一个，仍然在线。
    second_tab = await clients(live_server, token_for(bob)).connect()
    await first_tab.close()
    # 最后一个连接断开后马上重连（如令牌到期）：宽限期内回来，好友看不到离线。
    await second_tab.close()
    await clients(live_server, token_for(bob)).connect()
    await asyncio.sleep(1.5)

    # 重连时可能再收到一次“在线”（取决于服务端先处理断开还是重连），但不会收到“离线”。
    assert all(e["online"] for e in alice_conn.received(PRESENCE))


async def test_presence_spans_processes(live_server_factory, clients, users):
    alice, bob = users["alice"], users["bob"]
    first, second = live_server_factory(), live_server_factory()
    first.realtime.offline_grace = second.realtime.offline_grace = 0.2
    alice_conn = await clients(first, token_for(alice)).connect()
    bob_first = await clients(first, token_for(bob)).connect()
    await eventually(lambda: len(alice_conn.received(PRESENCE)) == 1)

    # Bob 在另一个进程上还有连接：断开第一个连接不算离线。
    await clients(second, token_for(bob)).connect()
    await bob_first.close()
    await asyncio.sleep(0.6)

    assert [e["online"] for e in alice_conn.received(PRESENCE)] == [True]
    assert (await _friends_online(second, alice))["bob"] is True


async def test_presence_records_expire_without_refresh(redis_client, users, monkeypatch):
    """进程崩溃时不会移除自己的连接，记录在有效期后自然过期。"""
    monkeypatch.setattr(presence_module, "TTL_SECONDS", 0.3)
    store = Presence(redis_client)
    bob = users["bob"]

    assert await store.connected(bob.id, "sid-1") is True
    assert await store.connected(bob.id, "sid-2") is False  # 已经在线
    assert await store.online_among([bob.id, users["carol"].id]) == {bob.id}
    await asyncio.sleep(0.5)
    assert await store.online_among([bob.id]) == set()
    # 续期会把丢失的记录重新加入（如 Redis 重启后），连接还在就恢复在线。
    await store.refresh([("sid-1", bob.id)])
    assert await store.online_among([bob.id]) == {bob.id}


async def test_presence_degrades_when_redis_is_unavailable(caplog):
    dead = Presence(Redis.from_url("redis://127.0.0.1:1/0"))
    user_id = new_id()

    with caplog.at_level(logging.WARNING, logger="im_mall.presence"):
        assert await dead.connected(user_id, "sid") is False
        assert await dead.disconnected(user_id, "sid") is False
        assert await dead.online_among([user_id]) == set()
        await dead.refresh([("sid", user_id)])

    assert "presence_skipped op=connected" in caplog.text
    assert "presence_skipped op=refresh" in caplog.text


# ---- 应用 ----


async def test_asgi_app_lifespan_is_forwarded(live_server):
    state = live_server.app.state

    assert state.session_factory is not None and state.redis is not None
    # 事件属于服务线程的事件循环，这里只轮询状态，不 await 它。
    await eventually(live_server.realtime.control.subscribed.is_set)
    async with httpx.AsyncClient(base_url=live_server.url) as http:
        assert (await http.get("/api/health")).status_code == 200
        assert (await http.get("/api/ready")).json()["code"] == 0
