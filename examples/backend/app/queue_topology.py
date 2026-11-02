import aio_pika

EXCHANGE_NAME = "backend.jobs"
QUEUE_NAME = "backend.jobs"
DEAD_EXCHANGE_NAME = "backend.dead"
DEAD_QUEUE_NAME = "backend.jobs.dead"
OFFLINE_NOTIFICATION_ROUTING_KEY = "offline-notification.requested"
USER_SYNC_ROUTING_KEY = "mksaas.user-sync.requested"
DEAD_ROUTING_KEY = "job.failed"


async def declare_topology(channel: aio_pika.abc.AbstractChannel):
    exchange = await channel.declare_exchange(
        EXCHANGE_NAME,
        aio_pika.ExchangeType.DIRECT,
        durable=True,
    )
    dead_exchange = await channel.declare_exchange(
        DEAD_EXCHANGE_NAME,
        aio_pika.ExchangeType.DIRECT,
        durable=True,
    )
    dead_queue = await channel.declare_queue(DEAD_QUEUE_NAME, durable=True)
    await dead_queue.bind(dead_exchange, routing_key=DEAD_ROUTING_KEY)

    queue = await channel.declare_queue(
        QUEUE_NAME,
        durable=True,
        arguments={
            "x-dead-letter-exchange": DEAD_EXCHANGE_NAME,
            "x-dead-letter-routing-key": DEAD_ROUTING_KEY,
        },
    )
    await queue.bind(exchange, routing_key=OFFLINE_NOTIFICATION_ROUTING_KEY)
    await queue.bind(exchange, routing_key=USER_SYNC_ROUTING_KEY)
    return exchange, queue
