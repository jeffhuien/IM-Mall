"""导入所有模块的 ORM 模型，使 Base.metadata 对 Alembic 完整可见。

模块新增 models.py 时，在这里加一行 import。
"""

from app.db.base import Base
from app.events import models as events_models  # noqa: F401
from app.modules.ai import models as ai_models  # noqa: F401
from app.modules.auth import models as auth_models  # noqa: F401
from app.modules.conversations import models as conversations_models  # noqa: F401
from app.modules.favorites import models as favorites_models  # noqa: F401
from app.modules.files import models as files_models  # noqa: F401
from app.modules.friends import models as friends_models  # noqa: F401
from app.modules.integrations.mksaas import models as mksaas_models  # noqa: F401
from app.modules.messages import models as messages_models  # noqa: F401
from app.modules.notifications import models as notifications_models  # noqa: F401
from app.modules.users import models as users_models  # noqa: F401

__all__ = ["Base"]
