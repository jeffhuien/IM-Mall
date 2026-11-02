"""Import every module's ORM models so Base.metadata is complete for Alembic.

Add one import line here when a module gains a models.py, e.g.:
    from app.modules.users import models as users_models  # noqa: F401
"""

from app.db.base import Base

__all__ = ["Base"]
