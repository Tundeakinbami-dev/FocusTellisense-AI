import json
import httpx
from app.core.config import Settings, get_settings
from app.core.security import (
    URGENT_EMERGENCY_GUIDANCE,
    detect_urgent_symptoms,
    enforce_health_safety_text,
    get_localized_disclaimer,
    normalize_language,
)
from app.schemas.chat import ChatMessage, ChatRequest
from app.schemas.health import (
    AskHealthQuestionRequest,
    AskHealthQuestionResponse,
    ExplainSessionRequest,
    ExplainSessionResponse,
    HealthReference,
)
from app.schemas.measurements import MeasurementItem
from app.services.health_retrieval import retrieve_health_references
from app.services.measurement_validator import validate_measurement_summary

_SYSTEM_SAFETY_PROMPT = """You are FocusTellisense Health AI, an informational wellbeing explainer.
Strict safety rules:
1. NEVER provide a medical diagnosis, name a disease as confirmed, or interpret readings as medical clearance.
2. NEVER prescribe or recommend medication dosages or treatments.
3. NEVER claim that camera-based readings prove someone is medically safe or free from an emergency.
4. Explain measurement uncertainty, confidence scores, and camera sensing limitations clearly.
5. Encourage speaking with a qualified healthcare professional when appropriate.
6. Never invent missing measurements or reference ranges. Only cite the exact verified values provided in the prompt.
7. Clearly separate measured data, retrieved general health reference context, and AI interpretation.
Respond strictly as valid JSON matching the requested keys."""

_LOCALIZED_EXPLANATION_INTROS: dict[str, str] = {
    "pidgin": "Na simple breakdown of wetin your camera reading show be dis (only for awareness, no be doctor test):",
    "yoruba": "Eyi ni alaye ni ede ti o rọrun lori awon iwọn ti kamẹra rẹ gba (fun imọ nikan, kii ṣe ayẹwo iwosan):",
    "hausa": "Ga bayani mai sauki game da abin da na'urar kamara ta auna (don wayar da kai ne kawai, ba binciken asibiti ba):",
    "igbo": "Nke a bu nkowa di mfe maka ihe igwefoto huru (maka mmuta naani, o bughi nchoputa oria):",
    "french": "Voici une explication claire de vos mesures optiques (à titre purement informatif, sans valeur diagnostique) :",
}


def _format_measurements_for_prompt(items: list[MeasurementItem]) -> str:
    if not items:
        return "None provided or no valid live measurements consented."
    lines = []
    for item in items:
        qual = f"{round(item.signal_quality)}% confidence" if item.signal_quality is not None else "confidence n/a"
        lines.append(
            f"- {item.measurement_type}: {item.value} {item.unit} (validity={item.validity}, {qual}, captured_at={item.captured_at})"
        )
    return "\n".join(lines)


async def _call_openai_json(
    settings: Settings,
    messages: list[dict[str, str]],
) -> tuple[dict[str, object] | None, str]:
    if not settings.openai_api_key:
        return None, "curated-rag-fallback"

    url = f"{settings.openai_base_url}/chat/completions"
    headers = {
        "Authorization": f"Bearer {settings.openai_api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": settings.openai_model,
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": _SYSTEM_SAFETY_PROMPT}, *messages],
    }

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            parsed = json.loads(content)
            if isinstance(parsed, dict):
                return parsed, settings.openai_model
    except Exception:
        pass

    return None, "curated-rag-fallback"


def _build_local_session_explanation(
    valid_items: list[MeasurementItem],
    quality_notes: list[str],
    changes_note: str | None,
    references: list[HealthReference],
    language: str,
) -> dict[str, object]:
    by_type = {item.measurement_type: item for item in valid_items}
    parts: list[str] = []
    intro = _LOCALIZED_EXPLANATION_INTROS.get(language)
    if intro:
        parts.append(intro)

    if "heart_rate" in by_type:
        hr = by_type["heart_rate"]
        parts.append(
            f"Your recorded pulse rate was {hr.value} bpm ({round(hr.signal_quality or 0)}% confidence), "
            "reflecting estimated heartbeats per minute (AHA/NHS typical resting adult range: 60–100 bpm)."
        )
    if "breathing_rate" in by_type:
        br = by_type["breathing_rate"]
        parts.append(
            f"Your breathing rate measured {br.value} br/min ({round(br.signal_quality or 0)}% confidence), "
            "indicating breaths per minute (WHO/NHS typical resting adult range: 12–20 br/min)."
        )
    if "hrv_rmssd" in by_type:
        hrv = by_type["hrv_rmssd"]
        parts.append(
            f"Your HRV (RMSSD) was {hrv.value} ms ({round(hrv.signal_quality or 0)}% confidence), "
            "capturing short-window beat-to-beat timing variability."
        )

    what_rep = " ".join(parts) if parts else "Valid physiological measurements were recorded."

    if "heart_rate" in by_type and "hrv_rmssd" in by_type:
        how_rel = (
            "Heart rate tracks your overall beats per minute, while HRV (RMSSD) reflects subtle "
            "millisecond variations between heartbeats. Together with breathing rate, they shift "
            "with relaxation, posture, breathing cadence, rest, and everyday stress."
        )
    else:
        how_rel = (
            "Pulse, breathing rate, and HRV interact closely through the autonomic nervous system, "
            "shifting naturally with rest, activity, hydration, and daily stress."
        )

    session_changes = (
        changes_note
        if changes_note
        else "Summary values reflect stabilised end-of-session measurements; review the live graph for intra-session changes."
    )

    limitation_base = (
        "These estimates come from camera-based optical sensing (rPPG), which is sensitive to lighting, "
        "motion, and short capture windows, and cannot replace clinical ECG or medical instruments."
    )
    limitation_text = (
        f"{limitation_base} Session notes: {'; '.join(quality_notes)}" if quality_notes else limitation_base
    )

    questions = [
        "How do these resting pulse and breathing measurements fit within my personal baseline?",
        "Could recent sleep, hydration, stress, or medications explain day-to-day shifts in these figures?",
        "Which validated clinical measurements would you recommend if I want a medical assessment?",
    ]

    return {
        "what_measurements_represent": what_rep,
        "how_they_relate": how_rel,
        "session_changes_note": session_changes,
        "quality_limitations": limitation_text,
        "questions_for_doctor": questions,
        "references_used": [r.topic_id for r in references],
    }


async def generate_session_explanation(
    request: ExplainSessionRequest, settings: Settings | None = None
) -> ExplainSessionResponse:
    cfg = settings or get_settings()
    lang = normalize_language(request.preferred_language)
    validation = validate_measurement_summary(request.session_summary)
    if not validation.eligible_for_explanation:
        raise ValueError("; ".join(validation.rejected_reasons))

    mtypes = [item.measurement_type for item in validation.valid_measurements]
    references = retrieve_health_references("session physiological summary", mtypes, limit=3)
    ref_context = "\n".join(f"- [{r.source_note}] {r.title}: {r.summary}" for r in references)

    prompt = (
        f"Target output language: {lang}. Explain this completed FocusTellisense monitoring session "
        "in clear, friendly language translated naturally into the requested language.\n"
        f"Valid measurements:\n{_format_measurements_for_prompt(validation.valid_measurements)}\n\n"
        f"Session duration: {request.session_summary.duration_seconds}s\n"
        f"Quality notes: {'; '.join(validation.quality_notes) or 'None'}\n"
        f"Session change summary: {request.session_changes_summary or 'Not specified'}\n\n"
        f"Retrieved clinical references:\n{ref_context}\n\n"
        "Return JSON with string keys: what_measurements_represent, how_they_relate, "
        "session_changes_note, quality_limitations, and array key: questions_for_doctor (3 strings)."
    )

    llm_data, model_used = await _call_openai_json(cfg, [{"role": "user", "content": prompt}])
    fallback = _build_local_session_explanation(
        validation.valid_measurements,
        validation.quality_notes,
        request.session_changes_summary,
        references,
        lang,
    )

    source_data = llm_data or fallback
    raw_questions = source_data.get("questions_for_doctor", fallback["questions_for_doctor"])
    questions = (
        [enforce_health_safety_text(str(q)) for q in raw_questions[:4]]
        if isinstance(raw_questions, list)
        else list(fallback["questions_for_doctor"])  # type: ignore[arg-type]
    )

    return ExplainSessionResponse(
        session_id=request.session_summary.session_id,
        what_measurements_represent=enforce_health_safety_text(
            str(source_data.get("what_measurements_represent", fallback["what_measurements_represent"]))
        ),
        how_they_relate=enforce_health_safety_text(
            str(source_data.get("how_they_relate", fallback["how_they_relate"]))
        ),
        session_changes_note=enforce_health_safety_text(
            str(source_data.get("session_changes_note", fallback["session_changes_note"]))
        ),
        quality_limitations=enforce_health_safety_text(
            str(source_data.get("quality_limitations", fallback["quality_limitations"]))
        ),
        questions_for_doctor=questions,
        references=references,
        disclaimer=get_localized_disclaimer(lang),
        preferred_language=lang,
        model_used=model_used,
    )


def _build_local_manual_answer(
    question: str,
    valid_items: list[MeasurementItem],
    references: list[HealthReference],
    language: str,
    history_context: str | None = None,
    urgent_warning: str | None = None,
) -> tuple[str, str, list[str]]:
    q_lower = question.lower()
    ref_summaries = " ".join(f"{r.summary} ({r.source_note})." for r in references[:2])

    parts: list[str] = []
    if urgent_warning:
        parts.append(urgent_warning)

    intro = _LOCALIZED_EXPLANATION_INTROS.get(language)
    if intro and not urgent_warning:
        parts.append(intro)

    if valid_items:
        readings_text = ", ".join(
            f"{m.measurement_type.replace('_', ' ')} of {m.value} {m.unit}" for m in valid_items
        )
        parts.append(f"Based on your consented session readings ({readings_text}):")
    elif "latest" in q_lower or "my " in q_lower or "compare" in q_lower:
        parts.append(
            "No valid live measurements were shared with this request (either none were recorded yet "
            "or biometric AI sharing consent is disabled), so no personal readings are cited."
        )

    if history_context and ("compare" in q_lower or "previous" in q_lower or "history" in q_lower):
        parts.append(history_context)
    elif "compare" in q_lower or "previous" in q_lower or "history" in q_lower:
        if not history_context:
            parts.append(
                "Historical session comparison is unavailable because opt-in measurement history is disabled "
                "or fewer than 3 valid saved sessions exist."
            )

    parts.append(ref_summaries)
    answer = " ".join(p for p in parts if p).strip()

    limitations = (
        "Camera-based optical readings provide informational estimates only and depend on good "
        "lighting and minimal movement. They cannot diagnose conditions or substitute for clinical tests."
    )
    questions = [
        "What resting ranges are typical for my age, fitness level, and medications?",
        "Are there lifestyle factors (sleep, stress, hydration) that explain changes in these numbers?",
        "Should I track readings with a clinically validated device for a more thorough evaluation?",
    ]
    return answer, limitations, questions


async def answer_health_question(
    request: AskHealthQuestionRequest, settings: Settings | None = None
) -> AskHealthQuestionResponse:
    cfg = settings or get_settings()
    lang = normalize_language(request.preferred_language)
    urgent_hits = detect_urgent_symptoms(request.question)
    urgent_warning = URGENT_EMERGENCY_GUIDANCE if urgent_hits else None

    usable_measurements: list[MeasurementItem] = []
    if request.ai_sharing_consented and request.session_summary is not None:
        validation = validate_measurement_summary(request.session_summary)
        if validation.eligible_for_explanation:
            usable_measurements = validation.valid_measurements

    mtypes = [m.measurement_type for m in usable_measurements]
    references = retrieve_health_references(request.question, mtypes, limit=3)
    ref_context = "\n".join(f"- [{r.source_note}] {r.title}: {r.summary}" for r in references)

    prompt = (
        f"Target language: {lang}\n"
        f"User question: {request.question}\n\n"
        f"Consented valid measurements:\n{_format_measurements_for_prompt(usable_measurements)}\n\n"
        f"Retrieved clinical knowledge:\n{ref_context}\n\n"
        "Return JSON with string keys: answer, limitations, and array key: questions_for_doctor (2-3 strings). "
        "If no consented valid measurements exist, explicitly state that you do not have personal readings and do not invent any."
    )

    llm_data, model_used = await _call_openai_json(cfg, [{"role": "user", "content": prompt}])
    fallback_answer, fallback_limits, fallback_questions = _build_local_manual_answer(
        request.question, usable_measurements, references, lang, urgent_warning=urgent_warning
    )

    if llm_data:
        raw_answer = enforce_health_safety_text(str(llm_data.get("answer", fallback_answer)))
        answer = f"{urgent_warning}\n\n{raw_answer}" if urgent_warning else raw_answer
        limitations = enforce_health_safety_text(str(llm_data.get("limitations", fallback_limits)))
        raw_qs = llm_data.get("questions_for_doctor", fallback_questions)
        questions = (
            [enforce_health_safety_text(str(q)) for q in raw_qs[:4]]
            if isinstance(raw_qs, list)
            else fallback_questions
        )
    else:
        answer = enforce_health_safety_text(fallback_answer)
        limitations = enforce_health_safety_text(fallback_limits)
        questions = fallback_questions

    return AskHealthQuestionResponse(
        answer=answer,
        urgent_warning=urgent_warning,
        used_measurements=usable_measurements,
        limitations=limitations,
        questions_for_doctor=questions,
        references=references,
        disclaimer=get_localized_disclaimer(lang),
        preferred_language=lang,
        model_used=model_used,
    )


async def generate_chat_reply(
    request: ChatRequest,
    prior_messages: list[ChatMessage],
    history_context: str | None = None,
    settings: Settings | None = None,
) -> tuple[str, str | None, list[MeasurementItem], str, list[str], list[HealthReference], str, str, str]:
    """Generates a multi-turn, safety-guarded response retaining active conversation context."""
    cfg = settings or get_settings()
    lang = normalize_language(request.preferred_language)
    urgent_hits = detect_urgent_symptoms(request.message)
    urgent_warning = URGENT_EMERGENCY_GUIDANCE if urgent_hits else None

    usable_measurements: list[MeasurementItem] = []
    if request.ai_sharing_consented and request.session_summary is not None:
        validation = validate_measurement_summary(request.session_summary)
        if validation.eligible_for_explanation:
            usable_measurements = validation.valid_measurements

    mtypes = [m.measurement_type for m in usable_measurements]
    references = retrieve_health_references(request.message, mtypes, limit=3)
    ref_context = "\n".join(f"- [{r.source_note}] {r.title}: {r.summary}" for r in references)

    history_turns = [
        {"role": msg.role, "content": msg.content}
        for msg in prior_messages[-8:]
    ]
    current_user_prompt = (
        f"Target language: {lang}\n"
        f"Follow-up question: {request.message}\n\n"
        f"Consented current session measurements:\n{_format_measurements_for_prompt(usable_measurements)}\n"
        f"Authorized historical summary: {history_context or 'Measurement history disabled or unavailable.'}\n\n"
        f"Retrieved clinical references:\n{ref_context}\n\n"
        "Return JSON with string keys: answer, limitations, and array key: questions_for_doctor (2-3 strings)."
    )

    llm_data, model_used = await _call_openai_json(
        cfg, [*history_turns, {"role": "user", "content": current_user_prompt}]
    )
    fallback_answer, fallback_limits, fallback_questions = _build_local_manual_answer(
        request.message,
        usable_measurements,
        references,
        lang,
        history_context=history_context,
        urgent_warning=urgent_warning,
    )

    if llm_data:
        raw_answer = enforce_health_safety_text(str(llm_data.get("answer", fallback_answer)))
        answer = f"{urgent_warning}\n\n{raw_answer}" if urgent_warning else raw_answer
        limitations = enforce_health_safety_text(str(llm_data.get("limitations", fallback_limits)))
        raw_qs = llm_data.get("questions_for_doctor", fallback_questions)
        questions = (
            [enforce_health_safety_text(str(q)) for q in raw_qs[:4]]
            if isinstance(raw_qs, list)
            else fallback_questions
        )
    else:
        answer = enforce_health_safety_text(fallback_answer)
        limitations = enforce_health_safety_text(fallback_limits)
        questions = fallback_questions

    return (
        answer,
        urgent_warning,
        usable_measurements,
        limitations,
        questions,
        references,
        get_localized_disclaimer(lang),
        lang,
        model_used,
    )
