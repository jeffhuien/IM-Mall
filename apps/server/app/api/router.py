"""在 /api 前缀下汇总各模块的路由。

业务接口挂在 /api/v1 下；健康检查不带版本号，供负载均衡和部署探针使用。
每个领域模块在 app/modules/<name>/router.py 中提供自己的 APIRouter，有接口后在这里注册。
"""

from fastapi import APIRouter

from app.modules.ai.router import router as ai_router
from app.modules.auth.router import router as auth_router
from app.modules.conversations.router import router as conversations_router
from app.modules.favorites.router import router as favorites_router
from app.modules.favorites.router import tag_router as favorite_tags_router
from app.modules.files.router import router as files_router
from app.modules.friends.router import router as friends_router
from app.modules.integrations.mksaas.router import router as mksaas_router
from app.modules.messages.router import router as messages_router
from app.modules.notifications.router import router as notifications_router
from app.modules.operations.router import router as operations_router
from app.modules.users.router import router as users_router

v1_router = APIRouter(prefix="/v1")
v1_router.include_router(auth_router)
v1_router.include_router(users_router)
v1_router.include_router(friends_router)
v1_router.include_router(favorites_router)
v1_router.include_router(favorite_tags_router)
v1_router.include_router(conversations_router)
v1_router.include_router(messages_router)
v1_router.include_router(files_router)
v1_router.include_router(notifications_router)
v1_router.include_router(ai_router)
v1_router.include_router(mksaas_router)

api_router = APIRouter(prefix="/api")
api_router.include_router(operations_router)
api_router.include_router(v1_router)
