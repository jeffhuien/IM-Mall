"""Use case for docs/learning/01 and docs/learning/02: persist one retry-safe IM message."""

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Message


async def save_message(
    session: AsyncSession,
    *,
    conversation_id: str,
    sender_id: str,
    client_message_id: str,
    body: str,
) -> Message:
    """Insert once by sender/client id; return the stored row on a retry."""
    message = Message(
        conversation_id=conversation_id,
        sender_id=sender_id,
        client_message_id=client_message_id,
        body=body,
    )
    session.add(message)
    try:
        await session.commit()
        await session.refresh(message)
        return message
    except IntegrityError:
        await session.rollback()
        existing = await session.scalar(
            select(Message).where(
                Message.sender_id == sender_id,
                Message.client_message_id == client_message_id,
            )
        )
        if existing is None:
            raise
        return existing
