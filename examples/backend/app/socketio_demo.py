import socketio
from fastapi import FastAPI

sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
)
fastapi_app = FastAPI(title="Socket.IO learning example")


@sio.event
async def connect(sid, environ, auth):
    return True


@sio.event
async def join_conversation(sid, data):
    room = str(data.get("conversation_id", "demo"))
    await sio.enter_room(sid, room)
    await sio.emit("conversation_joined", {"conversation_id": room}, to=sid)


@sio.event
async def chat_send(sid, data):
    room = str(data.get("conversation_id", "demo"))
    event = {
        "user_id": str(data.get("user_id", "guest")),
        "content": str(data.get("content", ""))[:1000],
        "conversation_id": room,
    }
    await sio.emit("chat_message", event, room=room)


@sio.event
async def disconnect(sid, reason=None):
    pass


app = socketio.ASGIApp(sio, other_asgi_app=fastapi_app)
