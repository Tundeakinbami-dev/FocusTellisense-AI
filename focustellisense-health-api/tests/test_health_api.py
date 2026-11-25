from pathlib import Path
from unittest.mock import AsyncMock, patch
import pytest
from fastapi.testclient import TestClient
from app.core.security import MEDICAL_DISCLAIMER, enforce_health_safety_text
from app.main import create_app
from app.repositories.session_repository import SqliteFallbackRepository


@pytest.fixture(autouse=True)
def _force_curated_fallback():
    with patch(
        "app.services.llm_service._call_llm_json",
        new=AsyncMock(return_value=(None, "curated-rag-fallback")),
    ):
        yield


def _build_client(tmp_path: Path) -> TestClient:
    repo = SqliteFallbackRepository(f"sqlite:///{tmp_path / 'test_health.db'}")
    app = create_app(repository=repo)
    return TestClient(app)


def _valid_summary_payload() -> dict[str, object]:
    return {
        "session_id": "live-123",
        "started_at": "2026-11-25T08:00:00Z",
        "ended_at": "2026-11-25T08:00:45Z",
        "duration_seconds": 45,
        "source": "smartspectra_live",
        "has_valid_measurements": True,
        "quality_notes": [],
        "measurements": [
            {
                "session_id": "live-123",
                "captured_at": "2026-11-25T08:00:45Z",
                "measurement_type": "heart_rate",
                "value": 74.0,
                "unit": "bpm",
                "signal_quality": 91.0,
                "stable": True,
                "validity": "valid",
                "source": "smartspectra_live",
            },
            {
                "session_id": "live-123",
                "captured_at": "2026-11-25T08:00:45Z",
                "measurement_type": "hrv_rmssd",
                "value": 42.5,
                "unit": "ms",
                "signal_quality": 84.0,
                "stable": True,
                "validity": "valid",
                "source": "smartspectra_live",
            },
        ],
    }


def test_explain_requires_consent_and_valid_measurements(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    # Without AI consent -> 403
    no_consent = client.post(
        "/api/v1/health/explain",
        json={"ai_sharing_consented": False, "session_summary": _valid_summary_payload()},
    )
    assert no_consent.status_code == 403

    # With AI consent + valid summary -> 200 structured explanation
    resp = client.post(
        "/api/v1/health/explain",
        json={"ai_sharing_consented": True, "session_summary": _valid_summary_payload()},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["session_id"] == "live-123"
    assert "74.0 bpm" in body["what_measurements_represent"]
    assert body["disclaimer"] == MEDICAL_DISCLAIMER
    assert len(body["questions_for_doctor"]) >= 1
    assert len(body["references"]) >= 1


def test_explain_rejects_insufficient_or_simulated_session(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    sim_summary = _valid_summary_payload()
    sim_summary["source"] = "development_simulation"

    resp = client.post(
        "/api/v1/health/explain",
        json={"ai_sharing_consented": True, "session_summary": sim_summary},
    )
    assert resp.status_code == 422


def test_manual_ask_does_not_invent_missing_or_unconsented_measurements(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    # Ask without sharing consent even when session summary is attached
    resp = client.post(
        "/api/v1/health/ask",
        json={
            "question": "Can you explain my latest monitoring session?",
            "ai_sharing_consented": False,
            "session_summary": _valid_summary_payload(),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["used_measurements"] == []
    assert "No valid live measurements were shared" in body["answer"]
    assert body["disclaimer"] == MEDICAL_DISCLAIMER

    # Ask general HRV question with consented summary
    resp_ok = client.post(
        "/api/v1/health/ask",
        json={
            "question": "What is the difference between heart rate and HRV?",
            "ai_sharing_consented": True,
            "session_summary": _valid_summary_payload(),
        },
    )
    assert resp_ok.status_code == 200
    body_ok = resp_ok.json()
    assert len(body_ok["used_measurements"]) == 2
    assert any(r["topic_id"] == "hrv_rmssd_basics" for r in body_ok["references"])


def test_safety_filter_redacts_diagnostic_claims() -> None:
    unsafe = "You have hypertension. Take 20 mg daily. You are medically safe."
    safe = enforce_health_safety_text(unsafe)
    assert "hypertension" in safe  # word itself isn't blocked without diagnostic claim, wait:
    assert "You have" not in safe
    assert "20 mg" not in safe
    assert "medically safe" not in safe.lower()
