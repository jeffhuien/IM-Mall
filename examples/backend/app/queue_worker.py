"""Case for docs/learning/05: idempotent notification and MKSaas user-sync jobs."""

import asyncio
import json
import logging
from datetime import datetime, timezone

import aio_pika
import httpx
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.models import ExternalUserMapping, UserSyncJob
from app.queue_topology import QUEUE_NAME, declare_topology


logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("host-background-worker")


async def process_sync_job(
    event: dict,
    *,
    http: httpx.AsyncClient,
    sessions: async_sessionmaker,
) -> None:
    payload = event["payload"]
    response = await http.post(
        settings.mksaas_mock_base_url.rstrip("/") + "/mock/users",
        json={
            "host_user_id": payload["host_user_id"],
            "display_name": payload["host_user_id"].title(),
        },
    )
    response.raise_for_status()
    provider_user_id = response.json()["provider_user_id"]

    async with sessions() as session:
        mapping = await session.get(ExternalUserMapping, payload["host_user_id"])
        if mapping is None:
            session.add(
                ExternalUserMapping(
                    host_user_id=payload["host_user_id"],
                    provider_user_id=provider_user_id,
                )
            )
        else:
            mapping.provider_user_id = provider_user_id
            mapping.synced_at = datetime.now(timezone.utc)

        job = await session.get(UserSyncJob, payload["job_id"])
        if job is not None:
            job.status = "succeeded"
            job.last_error = None
            job.updated_at = datetime.now(timezone.utc)
        await session.commit()


async def mark_sync_failed(event: dict, sessions: async_sessionmaker, error: Exception) -> None:
    job_id = event.get("payload", {}).get("job_id")
    if not job_id:
        return
    async with sessions() as session:
        job = await session.get(UserSyncJob, job_id)
        if job is not None:
            job.status = "failed"
            job.last_error = type(error).__name__
            job.updated_at = datetime.now(timezone.utc)
            await session.commit()


async def handle_event(event: dict, *, http: httpx.AsyncClient, sessions: async_sessionmaker) -> None:
    event_type = event.get("type")
    payload = event.get("payload", {})
    if event_type == "mksaas.user-sync.requested":
        try:
            await process_sync_job(event, http=http, sessions=sessions)
        except Exception as exc:
            await mark_sync_failed(event, sessions, exc)
            raise
        logger.info(
            "user_sync_completed job_id=%s host_user_id=%s idempotency_key=%s",
            payload.get("job_id"),
            payload.get("host_user_id"),
            event.get("idempotency_key"),
        )
        return

    if event_type == "offline_notification.requested":
        # Push delivery is intentionally omitted; this case demonstrates the
        # durable handoff and stable source-message idempotency key.
        logger.info(
            "offline_notification_received message_id=%s conversation_id=%s recipient_user_id=%s idempotency_key=%s",
            payload.get("message_id"),
            payload.get("conversation_id"),
            payload.get("recipient_user_id"),
            event.get("idempotency_key"),
        )
        return

    raise ValueError(f"unsupported job type: {event_type}")


async def main() -> None:
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    connection = await aio_pika.connect_robust(settings.amqp_url)
    try:
        async with connection:
            channel = await connection.channel()
            await channel.set_qos(prefetch_count=10)
            await declare_topology(channel)
            queue = await channel.get_queue(QUEUE_NAME)
            logger.info("worker_waiting queue=%s", QUEUE_NAME)
            async with httpx.AsyncClient(timeout=httpx.Timeout(5.0)) as http:
                async with queue.iterator() as iterator:
                    async for message in iterator:
                        try:
                            async with message.process(requeue=False):
                                event = json.loads(message.body.decode("utf-8"))
                                await handle_event(event, http=http, sessions=sessions)
                        except Exception:
                            # Rejected without requeue; the configured DLX keeps
                            # repeated failures visible for inspection.
                            logger.exception(
                                "job_failed message_id=%s",
                                message.message_id,
                            )
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
