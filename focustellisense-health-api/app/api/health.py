from fastapi import APIRouter, Depends, HTTPException, Request, status
from app.core.security import MEDICAL_DISCLAIMER, require_user_context
from app.repositories.session_repository import RepositoryProtocol
from app.schemas.chat import (
    ChatRequest,
    ChatResponse,
    ConversationDetail,
    ConversationSummary,
    CreateConversationRequest,
)
from app.schemas.health import (
    AskHealthQuestionRequest,
    AskHealthQuestionResponse,
    ExplainSessionRequest,
    ExplainSessionResponse,
    InsightsResponse,
)
from app.services.llm_service import (
    answer_health_question,
    generate_chat_reply,
    generate_session_explanation,
)

router = APIRouter(prefix="/api/v1/health", tags=["health"])


def _compute_history_context(repo: RepositoryProtocol, user_id: str) -> str | None:
    """Computes concise historical baseline summary strictly when history consent is enabled."""
    settings = repo.get_settings(user_id)
    if not settings.history_enabled:
        return None
    valid_sessions = [
        s for s in repo.list_sessions(user_id) if s.has_valid_measurements and s.source == "smartspectra_live"
    ]
    if not valid_sessions:
        return None
    hr_vals = [
        m.value
        for s in valid_sessions
        for m in s.summary.measurements
        if m.measurement_type == "heart_rate" and m.validity == "valid" and m.value is not None
    ]
    br_vals = [
        m.value
        for s in valid_sessions
        for m in s.summary.measurements
        if m.measurement_type == "breathing_rate" and m.validity == "valid" and m.value is not None
    ]
    hrv_vals = [
        m.value
        for s in valid_sessions
        for m in s.summary.measurements
        if m.measurement_type == "hrv_rmssd" and m.validity == "valid" and m.value is not None
    ]
    if not hr_vals and not br_vals and not hrv_vals:
        return f"You have {len(valid_sessions)} saved live session(s) in history."

    parts: list[str] = []
    if hr_vals:
        avg_hr = round(sum(hr_vals) / len(hr_vals), 1)
        parts.append(
            f"Across your {len(valid_sessions)} saved live monitoring session(s), "
            f"your historical average pulse rate is {avg_hr} bpm."
        )
    else:
        parts.append(f"Across your {len(valid_sessions)} saved live monitoring session(s):")

    if br_vals:
        avg_br = round(sum(br_vals) / len(br_vals), 1)
        parts.append(f"Average respiratory rate across saved sessions is {avg_br} br/min.")
    if hrv_vals:
        avg_hrv = round(sum(hrv_vals) / len(hrv_vals), 1)
        parts.append(f"Average HRV (RMSSD) across saved sessions is {avg_hrv} ms.")

    return " ".join(parts)


@router.post("/explain", response_model=ExplainSessionResponse)
async def explain_session(
    payload: ExplainSessionRequest,
    request: Request,
    _user_id: str = Depends(require_user_context),
) -> ExplainSessionResponse:
    if not payload.ai_sharing_consented:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Explicit AI data-sharing consent is required before sending session measurements.",
        )

    repo: RepositoryProtocol = request.app.state.repository
    history_context = _compute_history_context(repo, _user_id)

    try:
        return await generate_session_explanation(payload, history_context=history_context)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/ask", response_model=AskHealthQuestionResponse)
async def ask_health_question(
    payload: AskHealthQuestionRequest,
    _user_id: str = Depends(require_user_context),
) -> AskHealthQuestionResponse:
    return await answer_health_question(payload)


@router.post("/conversations", response_model=ConversationSummary, status_code=status.HTTP_201_CREATED)
async def create_conversation(
    payload: CreateConversationRequest,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> ConversationSummary:
    repo: RepositoryProtocol = request.app.state.repository
    return repo.create_conversation(user_id=user_id, title=payload.title, session_id=payload.session_id)


@router.get("/conversations", response_model=list[ConversationSummary])
async def list_conversations(
    request: Request,
    user_id: str = Depends(require_user_context),
) -> list[ConversationSummary]:
    repo: RepositoryProtocol = request.app.state.repository
    return repo.list_conversations(user_id=user_id)


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
async def get_conversation(
    conversation_id: str,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> ConversationDetail:
    repo: RepositoryProtocol = request.app.state.repository
    conv = repo.get_conversation(user_id=user_id, conversation_id=conversation_id)
    if conv is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    return conv


@router.delete("/conversations/{conversation_id}")
async def delete_conversation(
    conversation_id: str,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> dict[str, object]:
    repo: RepositoryProtocol = request.app.state.repository
    deleted = repo.delete_conversation(user_id=user_id, conversation_id=conversation_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    return {"deleted": True, "conversation_id": conversation_id}


@router.post("/chat", response_model=ChatResponse)
async def chat_health_assistant(
    payload: ChatRequest,
    request: Request,
    user_id: str = Depends(require_user_context),
) -> ChatResponse:
    repo: RepositoryProtocol = request.app.state.repository

    conversation_id = payload.conversation_id
    if conversation_id:
        detail = repo.get_conversation(user_id=user_id, conversation_id=conversation_id)
        if detail is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
        prior_messages = detail.messages
    else:
        prior_messages = []

    history_context = _compute_history_context(repo, user_id)

    (
        answer,
        urgent_warning,
        used_measurements,
        limitations,
        questions_for_doctor,
        references,
        disclaimer,
        preferred_language,
        model_used,
    ) = await generate_chat_reply(payload, prior_messages, history_context=history_context)

    if not conversation_id:
        title = payload.message[:48].strip() + ("..." if len(payload.message) > 48 else "")
        created = repo.create_conversation(
            user_id=user_id,
            title=title or "Health AI Conversation",
            session_id=payload.session_summary.session_id if payload.session_summary else None,
        )
        conversation_id = created.conversation_id

    user_msg = repo.add_chat_message(
        user_id=user_id,
        conversation_id=conversation_id,
        role="user",
        content=payload.message,
    )
    assistant_msg = repo.add_chat_message(
        user_id=user_id,
        conversation_id=conversation_id,
        role="assistant",
        content=answer,
        urgent_warning=urgent_warning,
        references=references,
        used_measurements=used_measurements,
    )
    assert user_msg is not None and assistant_msg is not None

    return ChatResponse(
        conversation_id=conversation_id,
        user_message=user_msg,
        assistant_message=assistant_msg,
        urgent_warning=urgent_warning,
        used_measurements=used_measurements,
        limitations=limitations,
        questions_for_doctor=questions_for_doctor,
        references=references,
        disclaimer=disclaimer,
        preferred_language=preferred_language,
        model_used=model_used,
    )


@router.get("/insights", response_model=InsightsResponse)
async def get_health_insights(
    request: Request,
    user_id: str = Depends(require_user_context),
) -> InsightsResponse:
    repo: RepositoryProtocol = request.app.state.repository
    settings = repo.get_settings(user_id)

    if not settings.history_enabled:
        return InsightsResponse(
            status="history_disabled",
            session_count=0,
            summary="Measurement history is disabled. Enable opt-in history in Privacy settings to track multi-session trends.",
            averages={},
            disclaimer=MEDICAL_DISCLAIMER,
        )

    valid_sessions = [
        s for s in repo.list_sessions(user_id) if s.has_valid_measurements and s.source == "smartspectra_live"
    ]
    if len(valid_sessions) < 3:
        return InsightsResponse(
            status="insufficient_history",
            session_count=len(valid_sessions),
            summary=(
                f"At least 3 valid live monitoring sessions are needed before computing baseline insights "
                f"(currently {len(valid_sessions)} recorded)."
            ),
            averages={},
            disclaimer=MEDICAL_DISCLAIMER,
        )

    totals: dict[str, list[float]] = {"heart_rate": [], "breathing_rate": [], "hrv_rmssd": []}
    for session in valid_sessions:
        for m in session.summary.measurements:
            if m.validity == "valid" and m.value is not None and m.measurement_type in totals:
                totals[m.measurement_type].append(m.value)

    averages = {
        k: round(sum(vals) / len(vals), 1) for k, vals in totals.items() if len(vals) >= 2
    }

    return InsightsResponse(
        status="available",
        session_count=len(valid_sessions),
        summary=(
            f"Informational summary across {len(valid_sessions)} valid live sessions. "
            "Individual readings naturally fluctuate with rest, activity, and capture lighting."
        ),
        averages=averages,
        disclaimer=MEDICAL_DISCLAIMER,
    )
