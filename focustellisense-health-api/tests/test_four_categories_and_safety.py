from fastapi.testclient import TestClient

from app.main import app
from app.services import llm_service


def _valid_four_category_payload(session_id: str = "sess-4cat-1") -> dict:
    return {
        "session_id": session_id,
        "started_at": "2026-11-26T10:00:00Z",
        "ended_at": "2026-11-26T10:00:48Z",
        "duration_seconds": 48,
        "source": "smartspectra_live",
        "has_valid_measurements": True,
        "quality_notes": [],
        "measurements": [
            {
                "session_id": session_id,
                "captured_at": "2026-11-26T10:00:46Z",
                "measurement_type": "heart_rate",
                "value": 72.0,
                "unit": "bpm",
                "signal_quality": 93.0,
                "stable": True,
                "validity": "valid",
                "source": "smartspectra_live",
            },
            {
                "session_id": session_id,
                "captured_at": "2026-11-26T10:00:46Z",
                "measurement_type": "breathing_rate",
                "value": 15.0,
                "unit": "br/min",
                "signal_quality": 90.0,
                "stable": True,
                "validity": "valid",
                "source": "smartspectra_live",
            },
            {
                "session_id": session_id,
                "captured_at": "2026-11-26T10:00:46Z",
                "measurement_type": "hrv_rmssd",
                "value": 46.5,
                "unit": "ms",
                "signal_quality": 85.0,
                "stable": True,
                "validity": "valid",
                "source": "smartspectra_live",
                "derivation_method": "pulse_wave_ibi",
                "window_seconds": 36.0,
            },
        ],
        "signal_analytics": {
            "pulse_signal_quality": 92.0,
            "signal_stability": 90.0,
            "measurement_consistency": 88.0,
            "heart_rate_trend": "steady",
            "hrv_trend": "steady",
            "hrv_derivation_method": "pulse_wave_ibi",
            "hrv_window_seconds": 36.0,
            "hrv_valid_intervals": 42,
            "sampling_rate_hz": 30.0,
            "analytical_status": "ready",
            "notes": ["HRV (RMSSD) derived from 42 quality-filtered pulse-wave intervals over 36s."],
        },
    }


def test_four_category_session_persistence_and_hrv_insights(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SQLITE_DB_PATH", str(tmp_path / "app.db"))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    with TestClient(app) as client:
        headers = {"X-Focus-User-Id": "u-cat4"}
        client.put(
            "/api/v1/settings",
            headers=headers,
            json={"history_enabled": True, "ai_sharing_consented": True},
        )

        for idx in range(3):
            res = client.post(
                "/api/v1/sessions",
                headers=headers,
                json={"session_summary": _valid_four_category_payload(f"sess-{idx}")},
            )
            assert res.status_code == 201
            saved = res.json()
            assert saved["summary"]["signal_analytics"]["pulse_signal_quality"] == 92.0

        insights = client.get("/api/v1/health/insights", headers=headers)
        assert insights.status_code == 200
        body = insights.json()
        assert body["status"] == "available"
        assert body["averages"]["heart_rate"] == 72.0
        assert body["averages"]["breathing_rate"] == 15.0
        assert body["averages"]["hrv_rmssd"] == 46.5


def test_gemini_prompt_includes_four_categories_and_marks_unavailable_not_zero(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SQLITE_DB_PATH", str(tmp_path / "app.db"))
    captured_prompts: list[str] = []

    async def fake_call_llm_json(_cfg, messages):
        captured_prompts.append(messages[-1]["content"])
        return (
            {
                "answer": "Heart rate is 72 bpm and breathing is 15 br/min. HRV was unavailable (not zero), and pulse quality was 92%.",
                "limitations": "Camera estimates are informational only and never replace clinical monitors.",
                "questions_for_doctor": ["What resting ranges fit my baseline?"],
            },
            "gemini-test-mock",
        )

    monkeypatch.setattr(llm_service, "_call_llm_json", fake_call_llm_json)

    summary = _valid_four_category_payload("sess-prompt")
    summary["measurements"][2] = {
        "session_id": "sess-prompt",
        "captured_at": "2026-11-26T10:00:46Z",
        "measurement_type": "hrv_rmssd",
        "value": None,
        "unit": "ms",
        "signal_quality": None,
        "stable": False,
        "validity": "unavailable",
        "source": "smartspectra_live",
        "derivation_method": "unavailable",
    }

    with TestClient(app) as client:
        headers = {"X-Focus-User-Id": "u-prompt"}
        # History consent DISABLED -> no saved history may be injected into prompt
        res = client.post(
            "/api/v1/health/chat",
            headers=headers,
            json={
                "message": "Explain my reading, HRV, and signal quality.",
                "ai_sharing_consented": True,
                "preferred_language": "english",
                "session_summary": summary,
            },
        )
        assert res.status_code == 200
        assert len(captured_prompts) == 1
        prompt = captured_prompts[0]
        assert "72.0 bpm" in prompt
        assert "15.0 br/min" in prompt
        assert "Unavailable/uncaptured signals (treat strictly as unavailable, NEVER zero): hrv_rmssd" in prompt
        assert "pulse_signal_quality=92.0%" in prompt
        assert "Measurement history disabled or unavailable." in prompt


def test_camera_unsupported_metrics_and_hrv_safety_guardrails(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SQLITE_DB_PATH", str(tmp_path / "app.db"))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    with TestClient(app) as client:
        headers = {"X-Focus-User-Id": "u-guard"}
        unsupported = client.post(
            "/api/v1/health/chat",
            headers=headers,
            json={
                "message": "Can you measure my EDA electrodermal activity, blood pressure, blood glucose, temperature, or SpO2?",
                "ai_sharing_consented": True,
                "session_summary": _valid_four_category_payload("sess-guard"),
            },
        )
        assert unsupported.status_code == 200
        text = unsupported.json()["assistant_message"]["content"].lower()
        assert "cannot measure" in text
        assert "electrodermal activity" in text or "eda" in text
        assert "unavailable" in text

        sanitized = llm_service.enforce_health_safety_text(
            "Your HRV proves stress and illness and this replaces clinical equipment."
        )
        assert "[redacted non-diagnostic statement]" in sanitized
