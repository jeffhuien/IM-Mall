# 案例：IM 会话和成员的 SQLAlchemy 模型

本案例对应 [docs/learning/02 数据库一致性与事务](../../docs/learning/02-数据库一致性与事务.md) 的约束与关系知识，以及 [旧版项目计划](../../docs/archive/IM商城项目完整计划-旧版.md) 的宿主数据模型。场景是：一个会话有多名成员；删除会话时成员记录随之删除；同一用户不能重复加入同一会话。

商城商品、购物车和订单都不属于宿主 IM 数据库，因此本案例只建模 `conversations` 与 `conversation_members`。MKSaas 用户映射仍单独保存在宿主侧，商城内部数据不进入这些表。

## 运行案例

在 `examples/backend` 目录、已激活虚拟环境后运行：

```powershell
alembic upgrade head
python -m app.conversation_model_demo
```

程序创建并保留一个 Alice/Bob 私聊案例，再用临时会话演示删除级联。重复运行会复用保留的会话。SQLite 数据库文件由 `DATABASE_URL` 决定；默认使用当前目录下的 `examples.db`。

## 模型关系

```python
class Conversation(Base):
    __tablename__ = "conversations"
    members: Mapped[list[ConversationMember]] = relationship(
        back_populates="conversation",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class ConversationMember(Base):
    __tablename__ = "conversation_members"
    __table_args__ = (
        UniqueConstraint("conversation_id", "user_id"),
    )
    conversation_id: Mapped[str] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE")
    )
    conversation: Mapped[Conversation] = relationship(back_populates="members")
```

- `ForeignKey` 在数据库层保证成员引用一个真实会话。
- 组合唯一约束表达“同一用户不能在同一会话中出现两次”。
- 两侧 `relationship()` 提供 ORM 对象导航，不代替外键。
- `ondelete="CASCADE"` 是数据库级规则；`cascade="all, delete-orphan"` 是 ORM 级规则。
- SQLite 默认不检查外键，所以案例在 SQLite 连接上启用 `PRAGMA foreign_keys=ON`。

## 迁移

模型定义在 [app/models.py](app/models.py)，实际建表版本在 [alembic/versions](alembic/versions)。修改 schema 时检查迁移草稿中的表、外键和约束；Alembic revision 只描述 schema 变化，业务数据及其保留策略仍需单独考虑。
