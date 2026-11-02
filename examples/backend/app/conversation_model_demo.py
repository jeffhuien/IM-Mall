"""Case for docs/learning/02 and docs/archive (old project plan): an IM conversation with its members.

Run after ``alembic upgrade head`` from examples/backend:
    python -m app.conversation_model_demo
"""

from __future__ import annotations

import asyncio
from uuid import uuid4

from sqlalchemy import delete, event, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import selectinload

from app.config import settings
from app.models import Conversation, ConversationMember


engine = create_async_engine(settings.database_url, pool_pre_ping=True)
SessionFactory = async_sessionmaker(engine, expire_on_commit=False)


def _enable_sqlite_foreign_keys(dbapi_connection: object, _connection_record: object) -> None:
    cursor = dbapi_connection.cursor()  # type: ignore[attr-defined]
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()


if settings.database_url.startswith("sqlite"):
    event.listen(engine.sync_engine, "connect", _enable_sqlite_foreign_keys)


async def main() -> None:
    """Create a repeatable conversation case, then inspect FK cascade behavior."""
    async with SessionFactory() as session:
        conversation = await session.scalar(
            select(Conversation)
            .where(Conversation.title == "docs-02-relationship-case")
            .options(selectinload(Conversation.members))
        )
        if conversation is None:
            conversation = Conversation(
                type="DIRECT",
                title="docs-02-relationship-case",
                created_by="alice",
                members=[
                    ConversationMember(user_id="alice", role="owner"),
                    ConversationMember(user_id="bob", role="member"),
                ],
            )
            session.add(conversation)
            await session.commit()
            await session.refresh(conversation)
            print("Created one host-owned IM conversation and two members.")
        else:
            print("Reusing the existing docs-02 IM conversation.")

        member_ids = [member.user_id for member in conversation.members]
        print(f"Conversation type: {conversation.type}; members: {member_ids}")

    # A disposable conversation makes ON DELETE CASCADE observable without
    # deleting the persistent learning case above.
    disposable_id = str(uuid4())
    async with SessionFactory() as session:
        session.add(
            Conversation(
                id=disposable_id,
                type="GROUP",
                title="cascade-delete-case",
                created_by="alice",
                members=[ConversationMember(user_id="alice")],
            )
        )
        await session.commit()

    async with SessionFactory() as session:
        await session.execute(delete(Conversation).where(Conversation.id == disposable_id))
        await session.commit()
        remaining = await session.scalar(
            select(func.count())
            .select_from(ConversationMember)
            .where(ConversationMember.conversation_id == disposable_id)
        )
        print(f"Members left after deleting the temporary conversation: {remaining}")

    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
