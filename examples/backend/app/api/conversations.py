"""Case for docs/learning/04: cache the host's conversation list with Cache-Aside."""

import json
import logging

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_session
from app.api.schemas import ConversationCreate
from app.models import Conversation, ConversationMember


logger = logging.getLogger("im_mall_examples.cache")
router = APIRouter(prefix="/api", tags=["conversations-cache"])


def _conversation_cache_key(user_id: str) -> str:
    return "conversation-list:" + user_id


@router.get("/me/conversations")
async def list_my_conversations(
    request: Request,
    x_demo_user: str = Header(default="alice", alias="X-Demo-User"),
    session: AsyncSession = Depends(get_session),
):
    redis: Redis = request.app.state.redis
    cache_available = True
    try:
        cached = await redis.get(_conversation_cache_key(x_demo_user))
    except RedisError:
        cached = None
        cache_available = False

    if cached is not None:
        return {"items": json.loads(cached), "cache": "hit"}

    rows = await session.scalars(
        select(Conversation)
        .join(ConversationMember)
        .where(ConversationMember.user_id == x_demo_user)
        .order_by(Conversation.created_at.desc())
    )
    items = [
        {
            "id": conversation.id,
            "type": conversation.type,
            "title": conversation.title,
            "created_at": conversation.created_at.isoformat(),
        }
        for conversation in rows.all()
    ]
    if cache_available:
        try:
            await redis.set(_conversation_cache_key(x_demo_user), json.dumps(items), ex=60)
        except RedisError:
            cache_available = False
    return {"items": items, "cache": "miss" if cache_available else "bypass"}


@router.post("/conversations")
async def create_conversation_case(
    payload: ConversationCreate,
    request: Request,
    x_demo_user: str = Header(default="alice", alias="X-Demo-User"),
    session: AsyncSession = Depends(get_session),
):
    member_ids = list(dict.fromkeys([x_demo_user, *payload.member_ids]))
    conversation = Conversation(
        type=payload.type,
        title=payload.title,
        created_by=x_demo_user,
        members=[
            ConversationMember(
                user_id=user_id,
                role="owner" if user_id == x_demo_user else "member",
            )
            for user_id in member_ids
        ],
    )
    session.add(conversation)
    await session.commit()
    try:
        await request.app.state.redis.delete(
            *[_conversation_cache_key(user_id) for user_id in member_ids]
        )
    except RedisError:
        logger.exception("conversation_cache_invalidation_failed conversation_id=%s", conversation.id)
    return {
        "id": conversation.id,
        "type": conversation.type,
        "title": conversation.title,
        "member_ids": member_ids,
    }


@router.post("/presence/{user_id}")
async def set_presence(user_id: str, request: Request):
    """TTL case: presence is ephemeral and is not stored in the message database."""
    try:
        await request.app.state.redis.set("presence:" + user_id, "online", ex=60)
        return {"user_id": user_id, "status": "online", "ttl_seconds": 60}
    except RedisError as exc:
        raise HTTPException(status_code=503, detail="Redis is unavailable") from exc
