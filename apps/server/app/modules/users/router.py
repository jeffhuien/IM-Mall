from fastapi import APIRouter

from app.api.deps import AUTH_ERRORS, CurrentUserDep
from app.core.responses import ApiResponse, error_responses
from app.modules.users.schemas import CurrentUser

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", responses=error_responses(*AUTH_ERRORS))
async def me(user: CurrentUserDep) -> ApiResponse[CurrentUser]:
    return ApiResponse.ok(CurrentUser.model_validate(user))
