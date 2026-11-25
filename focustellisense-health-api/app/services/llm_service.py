import json
import logging
import re
import httpx

logger = logging.getLogger("focustellisense.llm")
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
from app.services.measurement_validator import (
    extract_calibrating_live_measurements,
    validate_measurement_summary,
)

_SYSTEM_SAFETY_PROMPT = """You are FocusTellisense Health AI, an interactive, non-diagnostic wellbeing explainer.
Strict safety rules:
1. NEVER provide a medical diagnosis, name a disease as confirmed, or claim readings prove someone is medically safe.
2. NEVER prescribe or recommend medication dosages or treatments.
3. Explain measurement uncertainty, confidence percentages, and camera rPPG limitations clearly.
4. Distinguish clearly between verified readings (valid), preliminary low-confidence readings (calibrating), and uncaptured signals (unavailable).
5. Answer ONLY what the user actually asked in natural conversation without repeating static templates across turns. If the user asks a general conceptual or educational health question (e.g., "What is heart rate?" or "What is HRV?") without asking about their personal readings or session, answer that question directly and do NOT bring up recorded measurements, confidence percentages, or check-up checklists. Only analyze captured measurements when they are provided for a personal/session question.
6. Never invent missing measurements. Only reference exact values provided in the prompt.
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


def _extract_json_object(raw_content: str) -> dict[str, object] | None:
    cleaned = raw_content.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if len(lines) >= 3:
            cleaned = "\n".join(lines[1:-1]).strip()
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(cleaned[start : end + 1])
                return parsed if isinstance(parsed, dict) else None
            except json.JSONDecodeError:
                return None
        return None


def _normalize_anthropic_messages(messages: list[dict[str, str]]) -> list[dict[str, str]]:
    """Ensures strictly alternating user/assistant turns starting with a user message."""
    normalized: list[dict[str, str]] = []
    for item in messages:
        role = item.get("role", "user")
        if role not in {"user", "assistant"}:
            role = "user"
        content = item.get("content", "").strip()
        if not content:
            continue
        if not normalized:
            if role == "assistant":
                normalized.append({"role": "user", "content": "Reviewing my health session context."})
            normalized.append({"role": role, "content": content})
        elif normalized[-1]["role"] == role:
            normalized[-1]["content"] = f"{normalized[-1]['content']}\n\n{content}"
        else:
            normalized.append({"role": role, "content": content})
    return normalized or [{"role": "user", "content": "Hello"}]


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
        "temperature": 0.3,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": _SYSTEM_SAFETY_PROMPT}, *messages],
    }

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            parsed = _extract_json_object(str(content))
            if parsed is not None:
                return parsed, settings.openai_model
    except Exception:
        pass

    return None, "curated-rag-fallback"


async def _call_anthropic_json(
    settings: Settings,
    messages: list[dict[str, str]],
) -> tuple[dict[str, object] | None, str]:
    if not settings.anthropic_api_key:
        return None, "curated-rag-fallback"

    url = f"{settings.anthropic_base_url}/messages"
    headers = {
        "x-api-key": settings.anthropic_api_key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    }
    payload = {
        "model": settings.anthropic_model,
        "max_tokens": 900,
        "temperature": 0.3,
        "system": _SYSTEM_SAFETY_PROMPT,
        "messages": _normalize_anthropic_messages(messages),
    }

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
            blocks = data.get("content", [])
            text_chunks = [
                str(block.get("text", ""))
                for block in blocks
                if isinstance(block, dict) and block.get("type") == "text"
            ]
            parsed = _extract_json_object("\n".join(text_chunks))
            if parsed is not None:
                return parsed, settings.anthropic_model
    except Exception:
        pass

    return None, "curated-rag-fallback"


def _normalize_gemini_contents(messages: list[dict[str, str]]) -> list[dict[str, object]]:
    """Converts chat turns to Gemini generateContent format (user/model alternating)."""
    contents: list[dict[str, object]] = []
    for item in messages:
        role = "model" if item.get("role") == "assistant" else "user"
        content = item.get("content", "").strip()
        if not content:
            continue
        if not contents:
            if role == "model":
                contents.append({"role": "user", "parts": [{"text": "Reviewing my health session context."}]})
            contents.append({"role": role, "parts": [{"text": content}]})
        elif contents[-1]["role"] == role:
            prev_parts = contents[-1]["parts"]
            assert isinstance(prev_parts, list)
            prev_parts.append({"text": content})
        else:
            contents.append({"role": role, "parts": [{"text": content}]})
    return contents or [{"role": "user", "parts": [{"text": "Hello"}]}]


_GEMINI_FALLBACK_MODELS: tuple[str, ...] = (
    "gemini-3.5-flash",
    "gemini-3.8-flash",
    "gemini-4-hydrogen",
    "gemini-4-argon",
    "gemini-2.5-flash",
)


async def _discover_gemini_models(
    client: httpx.AsyncClient,
    settings: Settings,
) -> list[str]:
    """Queries Gemini /models to discover active generateContent models for the configured API key."""
    url = f"{settings.gemini_base_url}/models"
    headers = {"x-goog-api-key": settings.gemini_api_key or ""}
    try:
        resp = await client.get(url, headers=headers)
        if not resp.is_success:
            logger.warning("Gemini model discovery failed with HTTP %s", resp.status_code)
            return []
        data = resp.json()
        raw_models = data.get("models", [])
        discovered: list[str] = []
        for entry in raw_models:
            if not isinstance(entry, dict):
                continue
            methods = entry.get("supportedGenerationMethods", [])
            name = str(entry.get("name", ""))
            if not isinstance(methods, list) or "generateContent" not in methods:
                continue
            model_id = name.removeprefix("models/").strip()
            if "gemini" in model_id.lower():
                discovered.append(model_id)

        # Prefer flash models first, then newest version strings descending
        discovered.sort(
            key=lambda m: (0 if "flash" in m.lower() else 1, m),
            reverse=False,
        )
        return discovered
    except Exception as exc:
        logger.warning("Gemini model discovery error: %s", exc)
        return []


def _is_gemini_auth_error(resp: httpx.Response) -> bool:
    """Returns True when HTTP 400/401/403 indicates invalid credentials rather than an unknown model."""
    if resp.status_code in {401, 403}:
        return True
    if resp.status_code != 400:
        return False
    body_lower = resp.text.lower()
    return "api_key_invalid" in body_lower or "api key not valid" in body_lower or "permission_denied" in body_lower


async def _call_gemini_json(
    settings: Settings,
    messages: list[dict[str, str]],
) -> tuple[dict[str, object] | None, str]:
    if not settings.gemini_api_key:
        return None, "curated-rag-fallback"

    headers = {
        "x-goog-api-key": settings.gemini_api_key,
        "Content-Type": "application/json",
    }
    payload = {
        "systemInstruction": {"parts": [{"text": _SYSTEM_SAFETY_PROMPT}]},
        "contents": _normalize_gemini_contents(messages),
        "generationConfig": {
            "temperature": 0.3,
            "responseMimeType": "application/json",
        },
    }

    candidates_models: list[str] = [settings.gemini_model]
    for fallback_model in _GEMINI_FALLBACK_MODELS:
        if fallback_model not in candidates_models:
            candidates_models.append(fallback_model)

    async with httpx.AsyncClient(timeout=20.0) as client:
        attempted: set[str] = set()

        async def try_model(model_id: str) -> tuple[dict[str, object] | None, bool]:
            url = f"{settings.gemini_base_url}/models/{model_id}:generateContent"
            try:
                resp = await client.post(url, headers=headers, json=payload)
                if _is_gemini_auth_error(resp):
                    logger.error(
                        "Gemini API rejected credentials with HTTP %s; verify GEMINI_API_KEY in .env.",
                        resp.status_code,
                    )
                    return None, False
                if resp.status_code in {400, 404}:
                    logger.warning(
                        "Gemini model '%s' returned HTTP %s; trying next candidate.",
                        model_id,
                        resp.status_code,
                    )
                    return None, True
                resp.raise_for_status()
                data = resp.json()
                candidates = data.get("candidates", [])
                if candidates and isinstance(candidates[0], dict):
                    parts = candidates[0].get("content", {}).get("parts", [])
                    text_chunks = [
                        str(part.get("text", ""))
                        for part in parts
                        if isinstance(part, dict) and "text" in part
                    ]
                    parsed = _extract_json_object("\n".join(text_chunks))
                    if parsed is not None:
                        return parsed, False
                logger.warning("Gemini model '%s' returned unparseable JSON payload.", model_id)
                return None, False
            except Exception as exc:
                logger.warning("Gemini request failed for model '%s': %s", model_id, exc)
                return None, False

        for model_id in candidates_models:
            attempted.add(model_id)
            parsed, should_continue = await try_model(model_id)
            if parsed is not None:
                return parsed, model_id
            if not should_continue:
                return None, "curated-rag-fallback"

        discovered = await _discover_gemini_models(client, settings)
        for model_id in discovered:
            if model_id in attempted:
                continue
            parsed, should_continue = await try_model(model_id)
            if parsed is not None:
                return parsed, model_id
            if not should_continue:
                break

    return None, "curated-rag-fallback"


async def _call_llm_json(
    settings: Settings,
    messages: list[dict[str, str]],
) -> tuple[dict[str, object] | None, str]:
    """Routes conversational Health AI requests to Gemini, OpenAI, or Anthropic with safe fallback."""
    if settings.llm_provider == "anthropic":
        order = ("anthropic", "gemini", "openai")
    elif settings.llm_provider == "openai":
        order = ("openai", "gemini", "anthropic")
    else:
        order = ("gemini", "openai", "anthropic")

    for provider in order:
        if provider == "gemini" and settings.gemini_api_key:
            parsed, model_name = await _call_gemini_json(settings, messages)
            if parsed is not None:
                return parsed, model_name
        elif provider == "openai" and settings.openai_api_key:
            parsed, model_name = await _call_openai_json(settings, messages)
            if parsed is not None:
                return parsed, model_name
        elif provider == "anthropic" and settings.anthropic_api_key:
            parsed, model_name = await _call_anthropic_json(settings, messages)
            if parsed is not None:
                return parsed, model_name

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

    llm_data, model_used = await _call_llm_json(cfg, [{"role": "user", "content": prompt}])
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

    llm_data, model_used = await _call_llm_json(cfg, [{"role": "user", "content": prompt}])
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


def _assess_metric_status(item: MeasurementItem) -> tuple[str, str]:
    """Returns (range_status, concise_human_interpretation) for a single live reading."""
    val = item.value if item.value is not None else 0.0
    conf_note = (
        f"calibrating at {round(item.signal_quality)}% confidence — preliminary estimate"
        if item.validity == "calibrating"
        else f"verified at {round(item.signal_quality or 0)}% confidence"
    )

    if item.measurement_type == "heart_rate":
        if val < 60.0:
            return (
                "below_typical",
                f"Pulse rate is {val:.1f} bpm ({conf_note}), slightly below the typical adult resting range (60–100 bpm), which can happen in well-conditioned individuals at rest or from brief optical underestimation.",
            )
        if val <= 100.0:
            return (
                "within_typical",
                f"Pulse rate is {val:.1f} bpm ({conf_note}), which sits comfortably within the typical adult resting range (60–100 bpm).",
            )
        return (
            "above_typical",
            f"Pulse rate is {val:.1f} bpm ({conf_note}), above the typical adult resting range (60–100 bpm), which can reflect recent movement, stress, caffeine, heat, illness, or optical noise.",
        )

    if item.measurement_type == "breathing_rate":
        if val < 12.0:
            return (
                "below_typical",
                f"Breathing rate is {val:.1f} br/min ({conf_note}), slightly below typical adult resting breathing (12–20 br/min), seen during slow relaxation or chest-motion tracking lag.",
            )
        if val <= 20.0:
            return (
                "within_typical",
                f"Breathing rate is {val:.1f} br/min ({conf_note}), inside the typical adult resting range (12–20 br/min).",
            )
        return (
            "above_typical",
            f"Breathing rate is {val:.1f} br/min ({conf_note}), which is elevated above the typical adult resting range (12–20 br/min). This can happen from recent activity, talking, anxiety, shortness of breath, fever, or optical motion sensitivity when confidence is low.",
        )

    return (
        "captured",
        f"HRV (RMSSD) is {val:.1f} ms ({conf_note}), reflecting short-window beat-to-beat autonomic timing variability.",
    )


_PERSONAL_QUERY_RE = re.compile(
    r"\b(my|mine|me|i'm|should\s+i|do\s+i|am\s+i|session|sessions|reading|readings|"
    r"measurement|measurements|recorded|captured|scan|scanned|score|scores|previous|"
    r"history|compare|comparison|calibrat\w*|unavailable|check[\s-]?up|checkup|"
    r"doctor|clinician|clinic|hospital|next\s+steps?|what\s+steps|steps\s+should|"
    r"worry|worried)\b",
    re.IGNORECASE,
)
_MEASUREMENT_DEICTIC_RE = re.compile(
    r"\b(these|those|this\s+(?:reading|measurement|result|number|value|session)|"
    r"that\s+(?:reading|measurement|result|number|value|session)|not\s+captured|"
    r"why\s+(?:was|is)\s+(?:hrv|it)\s+(?:missing|unavailable|low|high))\b",
    re.IGNORECASE,
)
_FOLLOWUP_IMPLICATION_RE = re.compile(
    r"\b(implication|implications|is\s+it\s+(?:ok|okay|normal|safe|high|low)|"
    r"is\s+that\s+(?:ok|okay|normal|safe|high|low)|what\s+to\s+do)\b",
    re.IGNORECASE,
)
_GREETING_RE = re.compile(
    r"^\s*(?:hi|hello|hey|good\s+(?:morning|afternoon|evening)|how\s+are\s+you|thanks|thank\s+you)[\s!?.]*$",
    re.IGNORECASE,
)


def _is_personal_session_question(
    message: str, prior_messages: list[ChatMessage], has_captured: bool
) -> bool:
    """Distinguishes questions about the user's own readings/session from general health questions."""
    if _PERSONAL_QUERY_RE.search(message):
        return True
    prior_used_measurements = any(bool(m.used_measurements) for m in prior_messages)
    if _MEASUREMENT_DEICTIC_RE.search(message) and (
        has_captured or prior_used_measurements or bool(prior_messages)
    ):
        return True
    if prior_used_measurements and _FOLLOWUP_IMPLICATION_RE.search(message):
        return True
    return False


def _build_general_fallback_answer(
    question: str,
    references: list[HealthReference],
    language: str,
    urgent_warning: str | None = None,
) -> tuple[str, str, list[str]]:
    """Builds a direct non-diagnostic answer for general health questions without citing unasked metrics."""
    parts: list[str] = []
    if urgent_warning:
        parts.append(urgent_warning)

    if _GREETING_RE.match(question):
        parts.append(
            "Hello! I'm FocusTellisense Health AI. You can ask me general questions about heart rate, "
            "breathing rate, HRV, stress, sleep, or ask me to explain your recorded monitoring session."
        )
    else:
        relevant_refs = [r for r in references if r.topic_id != "optical_rppg_limitations"] or references
        if relevant_refs:
            parts.append(" ".join(f"{r.summary} ({r.source_note})." for r in relevant_refs[:2]))
        else:
            parts.append(
                "I can explain physiological topics such as heart rate, respiratory rate, heart rate "
                "variability (HRV), optical rPPG sensing, or review a consented monitoring session."
            )

    limitations = (
        "This general educational information is for wellness awareness only and does not diagnose "
        "medical conditions or replace personalized advice from a healthcare professional."
    )
    questions = [
        "How do these typical physiological ranges apply to my age and fitness level?",
        "Which lifestyle or medication factors can influence these numbers for me?",
    ]
    if _GREETING_RE.match(question):
        questions = []
    return " ".join(p for p in parts if p).strip(), limitations, questions


def _build_dynamic_chat_answer(
    question: str,
    valid_items: list[MeasurementItem],
    calibrating_items: list[MeasurementItem],
    unavailable_types: list[str],
    references: list[HealthReference],
    language: str,
    prior_turn_count: int = 0,
    history_context: str | None = None,
    urgent_warning: str | None = None,
    is_personal_query: bool = True,
    prior_used_measurements: bool = False,
) -> tuple[str, str, list[str]]:
    if not is_personal_query:
        return _build_general_fallback_answer(
            question, references, language, urgent_warning=urgent_warning
        )

    q_lower = question.lower()
    captured_items = [*valid_items, *calibrating_items]
    first_personal_turn = not prior_used_measurements and prior_turn_count == 0
    needs_opening_summary = not prior_used_measurements

    parts: list[str] = []
    if urgent_warning:
        parts.append(urgent_warning)

    intro = _LOCALIZED_EXPLANATION_INTROS.get(language)
    if intro and not urgent_warning and needs_opening_summary:
        parts.append(intro)

    has_elevated_or_low = False
    has_calibrating = len(calibrating_items) > 0

    if not captured_items:
        if "latest" in q_lower or "my " in q_lower or "compare" in q_lower or "session" in q_lower or "reading" in q_lower:
            parts.append(
                "No valid live measurements were shared with this request (either none were captured yet "
                "or biometric AI sharing consent is disabled), so no personal readings are cited."
            )
    else:
        statuses = [_assess_metric_status(m) for m in captured_items]
        has_elevated_or_low = any(s in {"above_typical", "below_typical"} for s, _ in statuses)

        asks_implication = any(
            k in q_lower
            for k in ("implication", "effect", "mean", "why", "cause", "impact", "affect", "explain")
        )
        asks_action_or_checkup = any(
            k in q_lower
            for k in (
                "step",
                "next",
                "okay",
                "ok",
                "normal",
                "checkup",
                "check up",
                "check-up",
                "doctor",
                "clinic",
                "hospital",
                "worry",
                "safe",
                "should i",
                "what to do",
            )
        )

        # Opening summary or general reading overview
        if needs_opening_summary or asks_implication or not asks_action_or_checkup:
            assessments = " ".join(desc for _, desc in statuses)
            parts.append(assessments)

        if unavailable_types and (needs_opening_summary or "hrv" in q_lower or "missing" in q_lower or "not captured" in q_lower):
            missing_names = ", ".join(t.replace("_", " ").upper() for t in unavailable_types)
            parts.append(
                f"Note that {missing_names} was not captured in this window—optical HRV/RMSSD requires "
                "a longer stretch of clean, low-motion frames than pulse or breathing rate."
            )

        if asks_implication and prior_used_measurements:
            parts.append(
                "Physiological implications: Heart rate and breathing rate shift together via your autonomic "
                "nervous system—stress, recent walking/exercise, caffeine, dehydration, fever, or posture "
                "all raise them temporarily. Because camera rPPG estimates signals visually, low-confidence "
                "(calibrating) values can also jump when lighting is dim or your head/chest moves."
            )

        if asks_action_or_checkup or needs_opening_summary or first_personal_turn:
            if has_elevated_or_low or has_calibrating:
                parts.append(
                    "Recommended next steps & check-up guidance: "
                    "(1) Rest quietly seated for 3–5 minutes in bright, even front lighting and take one fresh 45-second scan (or verify with a smartwatch/pulse oximeter) because calibrating or outside-range readings should be confirmed before acting on them. "
                    "(2) Schedule a routine check-up with a clinician if your resting pulse remains consistently outside 60–100 bpm or your resting breathing stays above 20 br/min across multiple calm measurements. "
                    "(3) Seek urgent medical care right away if you feel chest pain, shortness of breath at rest, dizziness, or fainting."
                )
            else:
                parts.append(
                    "Is this okay / next steps: Your captured numbers sit within typical adult resting bounds, "
                    "which is reassuring as an informational snapshot—though optical sensing cannot confirm medical "
                    "health on its own. Continue periodic calm check-ins, and consult a healthcare professional if "
                    "you ever notice persistent symptoms or repeated abnormal readings."
                )

    if history_context and ("compare" in q_lower or "previous" in q_lower or "history" in q_lower):
        parts.append(history_context)
    elif "compare" in q_lower or "previous" in q_lower or "history" in q_lower:
        if not history_context:
            parts.append(
                "Historical session comparison is unavailable because opt-in measurement history is disabled "
                "or fewer than 3 valid saved sessions exist."
            )

    if not captured_items or needs_opening_summary:
        ref_summaries = " ".join(f"{r.summary} ({r.source_note})." for r in references[:2])
        if ref_summaries:
            parts.append(ref_summaries)

    answer = " ".join(p for p in parts if p).strip()

    if has_calibrating:
        limitations = (
            "One or more readings had low 'calibrating' confidence, meaning head motion, lighting, or a short "
            "window lowered signal certainty. Treat them as preliminary visual estimates until confirmed with "
            "a higher-confidence retake or a clinical device."
        )
    else:
        limitations = (
            "Camera-based optical readings provide informational estimates only and depend on good "
            "lighting and minimal movement. They cannot diagnose conditions or substitute for clinical tests."
        )

    questions = (
        [
            "Should I repeat these readings at rest or check them with a clinical pulse oximeter before booking a visit?",
            "Could stress, recent activity, illness, or caffeine explain an elevated resting breathing or pulse reading?",
            "What symptoms alongside these readings should prompt a timely medical evaluation?",
        ]
        if (has_elevated_or_low or has_calibrating)
        else [
            "What resting ranges are typical for my age, fitness level, and medications?",
            "How can I track changes across multiple calm sessions over the week?",
            "Which validated clinical measurements would you recommend during my next routine check-up?",
        ]
    )
    return answer, limitations, questions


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
    calibrating_measurements: list[MeasurementItem] = []
    unavailable_types: list[str] = []

    if request.ai_sharing_consented and request.session_summary is not None:
        validation = validate_measurement_summary(request.session_summary)
        if validation.eligible_for_explanation:
            usable_measurements = validation.valid_measurements
        calibrating_measurements = extract_calibrating_live_measurements(request.session_summary)
        unavailable_types = [
            m.measurement_type
            for m in request.session_summary.measurements
            if m.validity == "unavailable" or m.value is None
        ]

    all_captured = [*usable_measurements, *calibrating_measurements]
    is_personal_query = _is_personal_session_question(
        request.message, prior_messages, has_captured=bool(all_captured)
    )
    used_measurements = all_captured if is_personal_query else []

    mtypes = [m.measurement_type for m in used_measurements] if is_personal_query else None
    references = retrieve_health_references(request.message, mtypes, limit=3)
    ref_context = "\n".join(f"- [{r.source_note}] {r.title}: {r.summary}" for r in references) or "None matched directly."

    history_turns = [
        {"role": msg.role, "content": msg.content}
        for msg in prior_messages[-8:]
    ]

    if is_personal_query:
        missing_note = ", ".join(unavailable_types) if unavailable_types else "None"
        current_user_prompt = (
            f"Target language: {lang}\n"
            f"User question: {request.message}\n\n"
            f"Verified live measurements:\n{_format_measurements_for_prompt(usable_measurements)}\n\n"
            f"Preliminary calibrating live measurements (low confidence — state caveat clearly):\n"
            f"{_format_measurements_for_prompt(calibrating_measurements)}\n\n"
            f"Uncaptured/unavailable signals: {missing_note}\n"
            f"Authorized historical summary: {history_context or 'Measurement history disabled or unavailable.'}\n\n"
            f"Retrieved clinical references:\n{ref_context}\n\n"
            "Respond directly to the user's question in natural conversational prose (never repeat canned boilerplate). "
            "Explain what the captured numbers indicate relative to typical adult resting ranges, any low-confidence caveats, "
            "practical implications/causes, and clear next steps (retake conditions vs routine check-up vs urgent warning signs). "
            "Return JSON with string keys: answer, limitations, and array key: questions_for_doctor (2-3 strings)."
        )
    else:
        current_user_prompt = (
            f"Target language: {lang}\n"
            f"User question: {request.message}\n\n"
            f"Retrieved clinical references:\n{ref_context}\n\n"
            "This is a general health / educational question (NOT a request to review recorded session measurements). "
            "Answer ONLY what the user actually asked in clear, natural, helpful conversational prose. "
            "Do NOT recite or pivot to personal session measurements, confidence scores, or retake checklists. "
            "Return JSON with string keys: answer, limitations (brief non-diagnostic educational note), "
            "and array key: questions_for_doctor (1-3 concise topic-relevant questions, or [] for simple greetings)."
        )

    llm_data, model_used = await _call_llm_json(
        cfg, [*history_turns, {"role": "user", "content": current_user_prompt}]
    )
    fallback_answer, fallback_limits, fallback_questions = _build_dynamic_chat_answer(
        request.message,
        usable_measurements,
        calibrating_measurements,
        unavailable_types,
        references,
        lang,
        prior_turn_count=len(prior_messages),
        history_context=history_context,
        urgent_warning=urgent_warning,
        is_personal_query=is_personal_query,
        prior_used_measurements=any(bool(m.used_measurements) for m in prior_messages),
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
        used_measurements,
        limitations,
        questions,
        references,
        get_localized_disclaimer(lang),
        lang,
        model_used,
    )
