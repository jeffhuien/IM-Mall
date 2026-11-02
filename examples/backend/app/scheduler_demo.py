"""Case for docs/learning/07: requeue stale MKSaas user-sync jobs, not do the sync here."""

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import aio_pika
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.models import UserSyncJob
from app.queue_topology import USER_SYNC_ROUTING_KEY, declare_topology


logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("user-sync-reconciler")
MAX_SYNC_ATTEMPTS = 3


async def seed_case_job(sessions: async_sessionmaker) -> None:
    """Create one old failed record so the compensation case is visible on first run."""
    async with sessions() as session:
        existing = await session.scalar(
            select(UserSyncJob).where(
                UserSyncJob.host_user_id == "scheduler-case-user",
            )
        )
        if existing is None:
            session.add(
                UserSyncJob(
                    host_user_id="scheduler-case-user",
                    status="failed",
                    attempt=0,
                    last_error="simulated provider timeout",
                    updated_at=datetime.now(timezone.utc) - timedelta(minutes=10),
                )
            )
            await session.commit()


async def enqueue_stale_sync_jobs(sessions: async_sessionmaker) -> None:
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=5)
    async with sessions() as session:
        jobs = list(
            (
                await session.scalars(
                    select(UserSyncJob)
                    .where(
                        UserSyncJob.status.in_(["pending", "running", "failed"]),
                        UserSyncJob.updated_at < cutoff,
                        UserSyncJob.attempt < MAX_SYNC_ATTEMPTS,
                    )
                    .order_by(UserSyncJob.updated_at)
                    .limit(100)
                )
            ).all()
        )

    if not jobs:
        logger.info("reconciliation_complete queued=0")
        return

    connection = await aio_pika.connect_robust(settings.amqp_url)
    async with connection:
        channel = await connection.channel()
        exchange, _ = await declare_topology(channel)
        for job in jobs:
            idempotency_key = f"user-sync:{job.job_id}:attempt:{job.attempt + 1}"
            event = {
                "event_id": str(uuid4()),
                "type": "mksaas.user-sync.requested",
                "created_at": datetime.now(timezone.utc).isoformat(),
                "idempotency_key": idempotency_key,
                "payload": {
                    "job_id": job.job_id,
                    "host_user_id": job.host_user_id,
                    "attempt": job.attempt + 1,
                },
            }
            await exchange.publish(
                aio_pika.Message(
                    body=json.dumps(event).encode("utf-8"),
                    content_type="application/json",
                    delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                    message_id=idempotency_key,
                ),
                routing_key=USER_SYNC_ROUTING_KEY,
            )
            async with sessions() as session:
                current = await session.get(UserSyncJob, job.job_id)
                if current is not None and current.status in {"pending", "running", "failed"}:
                    current.status = "queued"
                    current.attempt += 1
                    current.updated_at = datetime.now(timezone.utc)
                    await session.commit()
            logger.info(
                "user_sync_job_enqueued job_id=%s host_user_id=%s attempt=%d",
                job.job_id,
                job.host_user_id,
                job.attempt + 1,
            )


async def main() -> None:
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    await seed_case_job(sessions)

    async def reconcile() -> None:
        await enqueue_stale_sync_jobs(sessions)

    scheduler = AsyncIOScheduler(timezone="UTC")
    scheduler.add_job(
        reconcile,
        IntervalTrigger(seconds=30),
        id="stale-mksaas-user-sync-reconciliation",
        replace_existing=True,
        max_instances=1,
    )
    scheduler.start()
    logger.info("scheduler_started interval_seconds=30")
    try:
        await reconcile()
        await asyncio.Event().wait()
    finally:
        scheduler.shutdown(wait=False)
        await engine.dispose()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
