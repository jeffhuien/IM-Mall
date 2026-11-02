"""Case for docs/learning/06: persisted chat over WebSocket and status updates over SSE."""

import asyncio
import json
from datetime import datetime, timezone

from fastapi import APIRouter, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from pydantic import ValidationError
from sqlalchemy import select

from app.api.schemas import MessageCreate, MessageRead
from app.models import UserSyncJob
from app.services.messages import save_message


router = APIRouter(tags=["realtime"])


@router.get("/events")
async def event_stream(
    request: Request,
    user_id: str = Query(default="alice", min_length=1, max_length=120),
):
    """SSE sends the latest user-sync state; browser commands remain HTTP."""

    async def generate():
        event_id = 0
        while not await request.is_disconnected():
            async with request.app.state.sessions() as session:
                job = await session.scalar(
                    select(UserSyncJob)
                    .where(UserSyncJob.host_user_id == user_id)
                    .order_by(UserSyncJob.updated_at.desc())
                    .limit(1)
                )
            data = json.dumps(
                {
                    "user_id": user_id,
                    "job_id": job.job_id if job else None,
                    "status": job.status if job else "idle",
                    "attempt": job.attempt if job else 0,
                    "at": datetime.now(timezone.utc).isoformat(),
                }
            )
            yield f"id: {event_id}\nevent: user-sync-status\ndata: {data}\n\n"
            event_id += 1
            await asyncio.sleep(3)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class ConnectionManager:
    """Single-process conversation rooms for the learning case."""

    def __init__(self):
        self.rooms: dict[str, set[WebSocket]] = {}

    async def connect(self, room: str, websocket: WebSocket) -> None:
        await websocket.accept()
        self.rooms.setdefault(room, set()).add(websocket)

    def disconnect(self, room: str, websocket: WebSocket) -> None:
        sockets = self.rooms.get(room)
        if sockets is None:
            return
        sockets.discard(websocket)
        if not sockets:
            self.rooms.pop(room, None)

    async def broadcast(self, room: str, event: dict) -> None:
        for websocket in list(self.rooms.get(room, set())):
            try:
                await websocket.send_json(event)
            except (WebSocketDisconnect, RuntimeError, OSError):
                self.disconnect(room, websocket)


manager = ConnectionManager()


def _as_message_event(message) -> dict:
    return MessageRead.model_validate(message).model_dump(mode="json")


@router.websocket("/ws/im")
async def im_socket(
    websocket: WebSocket,
    conversation_id: str = "demo",
    user_id: str = "alice",
):
    await manager.connect(conversation_id, websocket)
    try:
        while True:
            raw = await websocket.receive_json()
            if raw.get("type") != "chat.send":
                await websocket.send_json({"type": "error", "message": "unsupported event"})
                continue
            try:
                payload = MessageCreate.model_validate(
                    {
                        "conversation_id": conversation_id,
                        "client_message_id": raw.get("client_message_id"),
                        "body": raw.get("body"),
                    }
                )
            except ValidationError as exc:
                await websocket.send_json({"type": "error", "message": str(exc)})
                continue

            async with websocket.app.state.sessions() as session:
                message = await save_message(
                    session,
                    conversation_id=conversation_id,
                    sender_id=user_id,
                    client_message_id=payload.client_message_id,
                    body=payload.body,
                )
            await manager.broadcast(
                conversation_id,
                {"type": "chat.message", "data": _as_message_event(message)},
            )
    except WebSocketDisconnect:
        pass
    finally:
        manager.disconnect(conversation_id, websocket)
