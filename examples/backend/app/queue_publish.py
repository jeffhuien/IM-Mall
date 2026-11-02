import asyncio
import json
from datetime import datetime, timezone
from uuid import uuid4

import aio_pika

from app.config import settings
from app.queue_topology import OFFLINE_NOTIFICATION_ROUTING_KEY, declare_topology


async def main() -> None:
    connection = await aio_pika.connect_robust(settings.amqp_url)
    async with connection:
        channel = await connection.channel()
        exchange, _ = await declare_topology(channel)
        event = {
            "event_id": str(uuid4()),
            "type": "offline_notification.requested",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "payload": {
                "message_id": "msg-learn-001",
                "conversation_id": "demo",
                "recipient_user_id": "bob",
            },
            "idempotency_key": "offline-notification:msg-learn-001:bob",
        }
        await exchange.publish(
            aio_pika.Message(
                body=json.dumps(event).encode("utf-8"),
                content_type="application/json",
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                message_id=event["idempotency_key"],
            ),
            routing_key=OFFLINE_NOTIFICATION_ROUTING_KEY,
        )
        print("published offline-notification job", event["event_id"])


if __name__ == "__main__":
    asyncio.run(main())
