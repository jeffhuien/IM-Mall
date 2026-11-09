"""主键：new_id() 与 UuidStr 列类型（docs/design/adr/ADR-006）。"""

import uuid

import pytest
from sqlalchemy import select, text

from app.db.ids import new_id
from app.db.types import UuidStr
from app.modules.users.models import User


def test_new_id_is_uuid7_and_monotonic():
    ids = [new_id() for _ in range(2000)]

    assert all(value.version == 7 for value in ids)
    assert len(set(ids)) == len(ids)
    # 同一进程内单调递增；小写字符串的顺序与之一致，库中按 ascii_bin 排序即按生成顺序。
    assert ids == sorted(ids)
    assert [str(value) for value in ids] == sorted(str(value) for value in ids)


def test_uuid_str_binds_canonical_lowercase_and_rejects_garbage():
    column_type = UuidStr()
    value = new_id()

    assert column_type.process_bind_param(value, None) == str(value)
    assert column_type.process_bind_param(str(value).upper(), None) == str(value)
    assert column_type.process_bind_param(None, None) is None
    assert column_type.process_result_value(str(value), None) == value
    with pytest.raises(ValueError):
        column_type.process_bind_param("not-a-uuid", None)


@pytest.mark.db
def test_user_id_is_generated_and_stored_as_char36(create_user, sync_db):
    user = create_user("alice", "secret-pass-123")

    assert isinstance(user.id, uuid.UUID)
    assert user.id.version == 7
    with sync_db() as db:
        raw = db.execute(text("SELECT id FROM users")).scalar_one()
        assert raw == str(user.id)
        assert len(raw) == 36
        assert db.scalars(select(User).where(User.id == user.id)).one().username == "alice"
        charset, collation = db.execute(
            text(
                "SELECT character_set_name, collation_name FROM information_schema.columns "
                "WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'id'"
            )
        ).one()
    assert (charset, collation) == ("ascii", "ascii_bin")
