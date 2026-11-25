from fastapi import APIRouter, Depends, Request
from app.core.security import require_user_context
from app.repositories.session_repository import RepositoryProtocol
from app.schemas.sessions import UserSettingsSchema

router = APIRouter(prefix="/api/v1/settings", tags=["settings"])


@router.get("", response_model=UserSettingsSchema)
async def get_settings(
    request: Request,
    user_id: str = Depends(require_user_context),
) -> UserSettingsSchema:
    repo: RepositoryProtocol = request.app.state.repository
    return repo.get_settings(user_id=user_id)


@router.put("", response_model=UserSettingsSchema)
async def update_settings(
    payload: UserSettingsSchema,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> UserSettingsSchema:
    repo: RepositoryProtocol = request.app.state.repository
    return repo.update_settings(payload, user_id=user_id)
