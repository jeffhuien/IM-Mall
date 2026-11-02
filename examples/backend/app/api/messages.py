"""Case for docs/learning/01 and docs/learning/02: REST message lifecycle and retry safety."""

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_session
from app.api.schemas import MessageCreate, MessageRead
from app.models import Message
from app.services.messages import save_message


router = APIRouter(prefix="/api/conversations", tags=["messages"])


@router.get("/{conversation_id}/messages", response_model=list[MessageRead])
async def list_messages(
    conversation_id: str,
    limit: int = Query(default=50, ge=1, le=100),
    session: AsyncSession = Depends(get_session),
):
    rows = await session.scalars(
        select(Message)
        .where(Message.conversation_id == conversation_id)
        .order_by(Message.created_at.desc())
        .limit(limit)
    )
    return list(reversed(rows.all()))


@router.post("/{conversation_id}/messages", response_model=MessageRead)
async def post_message(
    conversation_id: str,
    payload: MessageCreate,
    x_demo_user: str = Header(default="alice", alias="X-Demo-User"),
    session: AsyncSession = Depends(get_session),
):
    # docs/learning/01 path: middleware -> schema validation -> dependency -> route -> use case.
    if conversation_id != payload.conversation_id:
        raise HTTPException(
            status_code=400,
            detail="conversation_id does not match request body",
        )
    return await save_message(
        session,
        conversation_id=conversation_id,
        sender_id=x_demo_user,
        client_message_id=payload.client_message_id,
        body=payload.body,
    )
