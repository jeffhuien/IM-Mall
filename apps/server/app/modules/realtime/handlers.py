"""Socket.IO 事件处理（docs/design/P1-04 3.2～3.4 节）。

Socket.IO 事件不经过 FastAPI 的依赖注入：从 app.state 读取 settings、session_factory、redis、
rate_limiter、realtime，每个事件新开一个数据库会话（5.2 节）。
"""

import asyncio
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid4

from pydantic import ValidationError
from socketio.exceptions import ConnectionRefusedError as SocketConnectionRefused

from app.core.error_codes import ErrorCode
from app.core.errors import AppError, validation_fields
from app.core.request_context import request_id_var, user_id_var
from app.modules.auth.identity import AuthError, resolve_user
from app.modules.friends import service as friends
from app.modules.messages import service as messages
from app.modules.realtime.publisher import publish_to_users
from app.modules.realtime.schemas import SendMessageEvent, ack
from app.modules.realtime.server import TOKEN_EXPIRED_MSG, session_room, user_room
from app.modules.users.models import User

if TYPE_CHECKING:
    from app.modules.realtime.server import RealtimeServer

logger = logging.getLogger("im_mall.realtime")

EVENT_MESSAGE_CREATED = "message.created"
EVENT_PRESENCE_CHANGED = "presence.changed"


def _client_ip(environ: dict[str, Any]) -> str:
    # uvicorn 按 FORWARDED_ALLOW_IPS 已把 scope 的 client 换成 X-Forwarded-For 里的真实 IP。
    client = environ.get("asgi.scope", {}).get("client")
    return client[0] if client else environ.get("REMOTE_ADDR", "-")


def register(server: RealtimeServer) -> None:
    sio = server.sio
    state = server.app.state

    @sio.event
    async def connect(sid: str, environ: dict[str, Any], auth: Any = None) -> None:
        # 只从握手的 auth 载荷取令牌，不读 URL 查询参数和请求头（PRD 3.3：令牌不得出现在 URL 中）。
        token = auth.get("token") if isinstance(auth, dict) else None
        client_ip = _client_ip(environ)
        try:
            if not isinstance(token, str) or not token:
                raise AuthError(ErrorCode.UNAUTHENTICATED)
            async with state.session_factory() as db:
                user, claims = await resolve_user(token, db, state.redis, state.settings)
        except AuthError as exc:
            logger.info("socket_rejected code=%s client_ip=%s", int(exc.code), client_ip)
            # 必须用 python-socketio 自己的 ConnectionRefusedError，第二个参数才会作为
            # err.data（{code, msg}）发给客户端的 connect_error。
            raise SocketConnectionRefused(
                exc.code.default_msg, {"code": int(exc.code), "msg": exc.code.default_msg}
            ) from None

        await sio.save_session(
            sid,
            {
                "user_id": str(user.id),
                "session_id": str(claims.session_id),
                "expires_at": claims.expires_at,
                # 发消息时记入 messages.sender_ip。
                "client_ip": None if client_ip == "-" else client_ip,
            },
        )
        await sio.enter_room(sid, user_room(user.id))
        await sio.enter_room(sid, session_room(claims.session_id))
        server.start_expiry_timer(sid, claims.expires_at)
        server.track(sid, user.id)
        logger.info(
            "socket_connected sid=%s user_id=%s session_id=%s client_ip=%s",
            sid,
            user.id,
            claims.session_id,
            client_ip,
        )
        # 第一个连接：从离线变为在线，通知好友。
        if await state.presence.connected(user.id, sid):
            await announce_presence(server, user.id, online=True)

    @sio.event
    async def disconnect(sid: str, reason: str) -> None:
        kicked = server.forget(sid)
        session = await sio.get_session(sid)
        logger.info(
            "socket_disconnected sid=%s user_id=%s reason=%s",
            sid,
            session.get("user_id", "-"),
            kicked or server.disconnect_reason(reason),
        )
        # 最后一个连接断开：稍后再确认一次，仍没有连接才通知好友离线。
        if "user_id" in session:
            user_id = UUID(session["user_id"])
            if await state.presence.disconnected(user_id, sid):
                server.spawn(_announce_offline_later(server, user_id))

    # python-socketio 没有类型标注，pyright 推断 on() 可能返回 None。
    @sio.on("message.send")  # pyright: ignore[reportOptionalCall]
    async def message_send(sid: str, payload: Any = None, *_: Any) -> dict[str, Any]:
        request_id = uuid4().hex
        request_id_var.set(request_id)
        session = await sio.get_session(sid)
        user_id = UUID(session["user_id"])
        user_id_var.set(str(user_id))
        try:
            return await _send(server, sid, session, user_id, payload, request_id)
        except AppError as exc:
            return ack(exc.code, request_id, data=exc.data, msg=exc.msg)
        except Exception:
            # 不泄露内部信息（PRD 3.7）；连接保持。
            logger.exception("socket_event_failed sid=%s event=message.send", sid)
            return ack(ErrorCode.INTERNAL_ERROR, request_id)


async def announce_presence(server: RealtimeServer, user_id: UUID, *, online: bool) -> None:
    """向该用户的全部好友推送 presence.changed（P1-04 2.12 节）。"""
    state = server.app.state
    async with state.session_factory() as db:
        friend_ids = await friends.friend_ids(db, user_id)
    await publish_to_users(
        state.realtime,
        friend_ids,
        EVENT_PRESENCE_CHANGED,
        {"userId": str(user_id), "online": online},
    )
    logger.info(
        "presence_changed user_id=%s online=%s friend_count=%s",
        user_id,
        str(online).lower(),
        len(friend_ids),
    )


async def _announce_offline_later(server: RealtimeServer, user_id: UUID) -> None:
    """等一小段时间：令牌到期的重连通常在这期间完成，好友那边不会闪一下离线。"""
    await asyncio.sleep(server.offline_grace)
    if user_id not in await server.app.state.presence.online_among([user_id]):
        await announce_presence(server, user_id, online=False)


def _rejected(conversation_id: Any, sender_id: UUID, reason: str) -> None:
    logger.info(
        "message_rejected conversation_id=%s sender_id=%s reason=%s",
        conversation_id or "-",
        sender_id,
        reason,
    )


async def _send(
    server: RealtimeServer,
    sid: str,
    session: dict[str, Any],
    user_id: UUID,
    payload: Any,
    request_id: str,
) -> dict[str, Any]:
    # 1. 令牌已过期：定时器随后会断开连接，这里只会在触发前的极短时间内遇到。不执行任何业务。
    if datetime.now(UTC) >= session["expires_at"]:
        _rejected(None, user_id, "token_expired")
        return ack(ErrorCode.TOKEN_EXPIRED, request_id, msg=TOKEN_EXPIRED_MSG)

    state = server.app.state

    # 2. 载荷校验，失败时 data.fields 与 REST 相同（接口规范 5.3 节）。
    try:
        event = SendMessageEvent.model_validate(payload)
    except ValidationError as exc:
        conversation_id = payload.get("conversationId") if isinstance(payload, dict) else None
        _rejected(conversation_id, user_id, "invalid")
        return ack(
            ErrorCode.VALIDATION_FAILED,
            request_id,
            data={"fields": validation_fields(exc.errors(include_input=False))},
        )
    if fields := event.field_errors():
        _rejected(event.conversation_id, user_id, "invalid")
        return ack(ErrorCode.VALIDATION_FAILED, request_id, data={"fields": fields})

    # 3. 发送频率：在访问数据库之前检查，被限流的请求不占用数据库连接。Redis 不可用时放行。
    wait = await state.rate_limiter.hit_or_skip(
        messages.SEND_RATE_KEY_PREFIX, user_id, messages.SEND_LIMIT, messages.SEND_WINDOW_SECONDS
    )
    if wait is not None:
        _rejected(event.conversation_id, user_id, "rate_limited")
        return ack(
            ErrorCode.TOO_MANY_REQUESTS,
            request_id,
            data={"retryAfter": wait},
            msg="发送太频繁，请稍后再试",
        )

    # 4. 写入。
    async with state.session_factory() as db:
        user = await db.get(User, user_id)
        if user is None or not user.is_active:
            return ack(ErrorCode.TOKEN_INVALID, request_id)
        attachment = (
            messages.Attachment(
                type=event.type, file_id=event.file_id, width=event.width, height=event.height
            )
            if event.file_id is not None
            else None
        )
        result = await messages.send_message(
            db,
            user,
            event.conversation_id,
            event.client_message_id,
            event.content or "",
            datetime.now(UTC),
            attachment=attachment,
            storage=state.storage,
            sender_ip=session.get("client_ip"),
            outbox=state.outbox,
            mentions=event.mentions,
        )

    data = result.message.model_dump(mode="json", by_alias=True)
    # 5. 提交之后广播，跳过发送连接：发送连接只从 ack 拿到这条消息。重复的 ID 不再广播。
    if result.created:
        await publish_to_users(
            state.realtime, result.member_ids, EVENT_MESSAGE_CREATED, data, skip_sid=sid
        )
    return ack(ErrorCode.OK, request_id, data=data)
