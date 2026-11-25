from fastapi import APIRouter, Depends, HTTPException, Request, status
from app.core.security import require_user_context
from app.repositories.session_repository import RepositoryProtocol
from app.schemas.sessions import SessionCreateRequest, SessionRecord
from app.services.measurement_validator import validate_measurement_summary

router = APIRouter(prefix="/api/v1/sessions", tags=["sessions"])


@router.post("", response_model=SessionRecord, status_code=status.HTTP_201_CREATED)
async def create_session(
    payload: SessionCreateRequest,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> SessionRecord:
    repo: RepositoryProtocol = request.app.state.repository
    settings = repo.get_settings(user_id)

    if not settings.history_enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Measurement history is disabled. Enable opt-in history before saving sessions.",
        )

    validation = validate_measurement_summary(payload.session_summary)
    if not validation.eligible_for_explanation:
        raise HTTPException(
            status_code=422,
            detail="; ".join(validation.rejected_reasons),
        )

    return repo.save_session(payload.session_summary, user_id=user_id)


@router.get("", response_model=list[SessionRecord])
async def list_sessions(
    request: Request,
    user_id: str = Depends(require_user_context),
) -> list[SessionRecord]:
    repo: RepositoryProtocol = request.app.state.repository
    settings = repo.get_settings(user_id)
    if not settings.history_enabled:
        return []
    return repo.list_sessions(user_id=user_id)


@router.delete("/{session_id}", status_code=status.HTTP_200_OK)
async def delete_session(
    session_id: str,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> dict[str, object]:
    repo: RepositoryProtocol = request.app.state.repository
    if session_id == "all":
        deleted_count = repo.delete_all_sessions(user_id=user_id)
        return {"deleted": True, "deleted_count": deleted_count}

    deleted = repo.delete_session(session_id, user_id=user_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found.")
    return {"deleted": True, "session_id": session_id}
