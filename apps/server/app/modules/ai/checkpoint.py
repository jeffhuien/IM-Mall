"""LangGraph 检查点的 MySQL 实现（docs/design/P3-07 第 5 节）。

现成的库都不能用（方案 5.3 节）：第三方 MySQL 版在 MySQL 9 上建表失败，Redis 版只能用 0 号库。
这里只实现异步接口，语义与 LangGraph 自带的 InMemorySaver 一致：

- 检查点整体序列化（不拆 channel blob），一轮的状态只有几 KB；
- 待处理写入按 (task_id, idx) 去重：普通写入已存在时跳过，特殊通道（错误、中断、恢复）覆盖；
- 读出的写入按 writes_sort_key 排序（在 Python 里排，不依赖数据库的排序规则）。

序列化后的字节以 base64 文本存储：aiomysql 0.3.2 配合当前的 PyMySQL 不能绑定 bytes 参数。
每次调用单独开会话：LangGraph 会并发调用 aput 与 aput_writes。
langgraph 只在 AI 任务里导入（这个模块由 app.modules.ai.agent 延迟导入）。
"""

import base64
from collections.abc import AsyncIterator, Sequence
from typing import Any

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import (
    WRITES_IDX_MAP,
    BaseCheckpointSaver,
    ChannelVersions,
    Checkpoint,
    CheckpointMetadata,
    CheckpointTuple,
    get_checkpoint_id,
    get_checkpoint_metadata,
    writes_sort_key,
)
from sqlalchemy import delete, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.ai.models import AiCheckpoint, AiCheckpointWrite


def _encode(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _decode(text: str) -> bytes:
    return base64.b64decode(text)


def _config(thread_id: str, checkpoint_ns: str, checkpoint_id: str) -> RunnableConfig:
    return {
        "configurable": {
            "thread_id": thread_id,
            "checkpoint_ns": checkpoint_ns,
            "checkpoint_id": checkpoint_id,
        }
    }


class MySQLCheckpointSaver(BaseCheckpointSaver[int]):
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]):
        super().__init__()
        self._sessions = session_factory

    # ---- 读 ----

    async def _tuple(self, db: AsyncSession, row: AiCheckpoint) -> CheckpointTuple:
        writes = (
            await db.execute(
                select(
                    AiCheckpointWrite.task_id,
                    AiCheckpointWrite.idx,
                    AiCheckpointWrite.channel,
                    AiCheckpointWrite.task_path,
                    AiCheckpointWrite.value_type,
                    AiCheckpointWrite.value,
                ).where(
                    AiCheckpointWrite.thread_id == row.thread_id,
                    AiCheckpointWrite.checkpoint_ns == row.checkpoint_ns,
                    AiCheckpointWrite.checkpoint_id == row.checkpoint_id,
                )
            )
        ).all()
        ordered = sorted(writes, key=lambda w: writes_sort_key(w.task_path, w.task_id, w.idx))
        return CheckpointTuple(
            config=_config(row.thread_id, row.checkpoint_ns, row.checkpoint_id),
            checkpoint=self.serde.loads_typed((row.checkpoint_type, _decode(row.checkpoint))),
            metadata=self.serde.loads_typed((row.metadata_type, _decode(row.metadata_value))),
            parent_config=_config(row.thread_id, row.checkpoint_ns, row.parent_checkpoint_id)
            if row.parent_checkpoint_id
            else None,
            pending_writes=[
                (w.task_id, w.channel, self.serde.loads_typed((w.value_type, _decode(w.value))))
                for w in ordered
            ],
        )

    async def aget_tuple(self, config: RunnableConfig) -> CheckpointTuple | None:
        configurable = config["configurable"]
        query = select(AiCheckpoint).where(
            AiCheckpoint.thread_id == configurable["thread_id"],
            AiCheckpoint.checkpoint_ns == configurable.get("checkpoint_ns", ""),
        )
        if checkpoint_id := get_checkpoint_id(config):
            query = query.where(AiCheckpoint.checkpoint_id == checkpoint_id)
        else:
            # 检查点 ID 按时间递增（LangGraph 生成的 UUIDv6），最大的就是最新的。
            query = query.order_by(AiCheckpoint.checkpoint_id.desc()).limit(1)
        async with self._sessions() as db:
            row = await db.scalar(query)
            return await self._tuple(db, row) if row is not None else None

    async def alist(
        self,
        config: RunnableConfig | None,
        *,
        filter: dict[str, Any] | None = None,
        before: RunnableConfig | None = None,
        limit: int | None = None,
    ) -> AsyncIterator[CheckpointTuple]:
        """一个线程的检查点，新的在前。只支持按线程列出（智能体只按线程读取）。"""
        if config is None:
            raise ValueError("MySQLCheckpointSaver.alist requires a thread_id")
        configurable = config["configurable"]
        query = (
            select(AiCheckpoint)
            .where(AiCheckpoint.thread_id == configurable["thread_id"])
            .order_by(AiCheckpoint.checkpoint_id.desc())
        )
        if "checkpoint_ns" in configurable:
            query = query.where(AiCheckpoint.checkpoint_ns == configurable["checkpoint_ns"])
        if checkpoint_id := get_checkpoint_id(config):
            query = query.where(AiCheckpoint.checkpoint_id == checkpoint_id)
        if before is not None and (before_id := get_checkpoint_id(before)):
            query = query.where(AiCheckpoint.checkpoint_id < before_id)
        async with self._sessions() as db:
            rows = list(await db.scalars(query))
            remaining = limit
            for row in rows:
                found = await self._tuple(db, row)
                if filter and any(found.metadata.get(k) != v for k, v in filter.items()):
                    continue
                yield found
                if remaining is not None:
                    remaining -= 1
                    if remaining <= 0:
                        return

    # ---- 写 ----

    async def aput(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: ChannelVersions,
    ) -> RunnableConfig:
        configurable = config["configurable"]
        thread_id = configurable["thread_id"]
        checkpoint_ns = configurable.get("checkpoint_ns", "")
        checkpoint_type, checkpoint_bytes = self.serde.dumps_typed(checkpoint)
        metadata_type, metadata_bytes = self.serde.dumps_typed(
            get_checkpoint_metadata(config, metadata)
        )
        values = {
            "thread_id": thread_id,
            "checkpoint_ns": checkpoint_ns,
            "checkpoint_id": checkpoint["id"],
            "parent_checkpoint_id": configurable.get("checkpoint_id"),
            "checkpoint_type": checkpoint_type,
            "checkpoint": _encode(checkpoint_bytes),
            "metadata_type": metadata_type,
            "metadata": _encode(metadata_bytes),
        }
        statement = insert(AiCheckpoint.__table__).values(values)
        statement = statement.on_duplicate_key_update(
            checkpoint_type=statement.inserted.checkpoint_type,
            checkpoint=statement.inserted.checkpoint,
            metadata_type=statement.inserted.metadata_type,
            metadata=statement.inserted.metadata,
        )
        async with self._sessions() as db:
            await db.execute(statement)
            await db.commit()
        return _config(thread_id, checkpoint_ns, checkpoint["id"])

    async def aput_writes(
        self,
        config: RunnableConfig,
        writes: Sequence[tuple[str, Any]],
        task_id: str,
        task_path: str = "",
    ) -> None:
        if not writes:
            return
        configurable = config["configurable"]
        rows = []
        for index, (channel, value) in enumerate(writes):
            value_type, value_bytes = self.serde.dumps_typed(value)
            rows.append(
                {
                    "thread_id": configurable["thread_id"],
                    "checkpoint_ns": configurable.get("checkpoint_ns", ""),
                    "checkpoint_id": configurable["checkpoint_id"],
                    "task_id": task_id,
                    "idx": WRITES_IDX_MAP.get(channel, index),
                    "channel": channel,
                    "task_path": task_path,
                    "value_type": value_type,
                    "value": _encode(value_bytes),
                }
            )
        special = [row for row in rows if row["idx"] < 0]
        normal = [row for row in rows if row["idx"] >= 0]
        async with self._sessions() as db:
            if normal:
                # 普通写入：已存在时保持原值（与 InMemorySaver 相同）。
                statement = insert(AiCheckpointWrite.__table__).values(normal)
                await db.execute(
                    statement.on_duplicate_key_update(idx=AiCheckpointWrite.__table__.c.idx)
                )
            if special:
                # 错误、中断、恢复等特殊通道：覆盖。
                statement = insert(AiCheckpointWrite.__table__).values(special)
                await db.execute(
                    statement.on_duplicate_key_update(
                        channel=statement.inserted.channel,
                        task_path=statement.inserted.task_path,
                        value_type=statement.inserted.value_type,
                        value=statement.inserted.value,
                    )
                )
            await db.commit()

    async def adelete_thread(self, thread_id: str) -> None:
        async with self._sessions() as db:
            await db.execute(
                delete(AiCheckpointWrite).where(AiCheckpointWrite.thread_id == thread_id)
            )
            await db.execute(delete(AiCheckpoint).where(AiCheckpoint.thread_id == thread_id))
            await db.commit()
