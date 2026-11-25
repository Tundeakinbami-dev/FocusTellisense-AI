from pathlib import Path
from unittest.mock import AsyncMock, patch
import pytest
from fastapi.testclient import TestClient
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
    repo = SqliteFallbackRepository(f"sqlite:///{tmp_path / 'test_conv.db'}")
    app = create_app(repository=repo)
    return TestClient(app)


def _valid_summary(session_id: str = "live-c1", pulse: float = 74.0) -> dict[str, object]:
    return {
        "session_id": session_id,
        "started_at": "2026-11-25T08:00:00Z",
        "ended_at": "2026-11-25T08:00:45Z",
        "duration_seconds": 45,
        "source": "smartspectra_live",
        "has_valid_measurements": True,
        "quality_notes": [],
        "measurements": [
            {
                "session_id": session_id,
                "captured_at": "2026-11-25T08:00:45Z",
                "measurement_type": "heart_rate",
                "value": pulse,
                "unit": "bpm",
                "signal_quality": 90.0,
                "stable": True,
                "validity": "valid",
                "source": "smartspectra_live",
            }
        ],
    }


def test_multiturn_conversation_and_user_isolation(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    user_a = {"X-Focus-User-Id": "user-alpha"}
    user_b = {"X-Focus-User-Id": "user-beta"}

    # Turn 1 creates conversation automatically for user A
    turn1 = client.post(
        "/api/v1/health/chat",
        headers=user_a,
        json={
            "message": "Can you explain my latest monitoring session?",
            "ai_sharing_consented": True,
            "session_summary": _valid_summary("live-a1", 76.0),
        },
    )
    assert turn1.status_code == 200
    conv_id = turn1.json()["conversation_id"]
    assert "76.0 bpm" in turn1.json()["assistant_message"]["content"]

    # Turn 2 follow-up in same conversation
    turn2 = client.post(
        "/api/v1/health/chat",
        headers=user_a,
        json={
            "conversation_id": conv_id,
            "message": "What factors can influence these readings?",
            "ai_sharing_consented": True,
            "session_summary": _valid_summary("live-a1", 76.0),
        },
    )
    assert turn2.status_code == 200
    assert turn2.json()["conversation_id"] == conv_id

    # User A sees 4 messages (2 user + 2 assistant)
    detail_a = client.get(f"/api/v1/health/conversations/{conv_id}", headers=user_a)
    assert detail_a.status_code == 200
    assert detail_a.json()["message_count"] == 4

    # User B CANNOT see or delete User A's conversation
    assert client.get("/api/v1/health/conversations", headers=user_b).json() == []
    assert client.get(f"/api/v1/health/conversations/{conv_id}", headers=user_b).status_code == 404
    assert client.delete(f"/api/v1/health/conversations/{conv_id}", headers=user_b).status_code == 404

    # User A can delete conversation cleanly
    assert client.delete(f"/api/v1/health/conversations/{conv_id}", headers=user_a).status_code == 200
    assert client.get(f"/api/v1/health/conversations/{conv_id}", headers=user_a).status_code == 404


def test_multilingual_explanations_and_disclaimers(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    for lang, expected_snippet in [
        ("pidgin", "hospital machine"),
        ("yoruba", "ero iwosan"),
        ("hausa", "binciken asibiti"),
        ("igbo", "ngwa ahụike"),
        ("french", "dispositif médical"),
    ]:
        resp = client.post(
            "/api/v1/health/explain",
            json={
                "ai_sharing_consented": True,
                "preferred_language": lang,
                "session_summary": _valid_summary(),
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["preferred_language"] == lang
        assert expected_snippet in data["disclaimer"]


def test_urgent_symptom_triage_guardrail(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    resp = client.post(
        "/api/v1/health/chat",
        json={
            "message": "I am having chest pain and shortness of breath right now.",
            "ai_sharing_consented": True,
            "session_summary": _valid_summary(),
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["urgent_warning"] is not None
    assert "911" in data["urgent_warning"]
    assert "Sentinel Safety" in data["urgent_warning"]


def test_history_comparison_requires_opt_in_history(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    headers = {"X-Focus-User-Id": "hist-user"}

    # History disabled by default
    no_hist = client.post(
        "/api/v1/health/chat",
        headers=headers,
        json={
            "message": "How does my current measurement compare with my previous measurements?",
            "ai_sharing_consented": True,
            "session_summary": _valid_summary("live-h1", 72.0),
        },
    )
    assert no_hist.status_code == 200
    assert "opt-in measurement history is disabled" in no_hist.json()["assistant_message"]["content"]

    # Enable history and save a session
    client.put(
        "/api/v1/settings",
        headers=headers,
        json={
            "history_enabled": True,
            "ai_sharing_consented": True,
            "auto_explain_enabled": False,
            "preferred_language": "english",
            "reminder_enabled": True,
            "reminder_time": "13:00",
        },
    )
    client.post(
        "/api/v1/sessions",
        headers=headers,
        json={"session_summary": _valid_summary("live-h0", 68.0)},
    )

    with_hist = client.post(
        "/api/v1/health/chat",
        headers=headers,
        json={
            "message": "How does my current measurement compare with my previous measurements?",
            "ai_sharing_consented": True,
            "session_summary": _valid_summary("live-h1", 72.0),
        },
    )
    assert with_hist.status_code == 200
    assert "historical average pulse rate is 68.0 bpm" in with_hist.json()["assistant_message"]["content"]


def test_calibrating_readings_and_dynamic_followup_guidance(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    headers = {"X-Focus-User-Id": "calib-user"}
    calibrating_summary = {
        "session_id": "live-calib-48s",
        "started_at": "2026-11-25T10:00:00Z",
        "ended_at": "2026-11-25T10:00:48Z",
        "duration_seconds": 48,
        "source": "smartspectra_live",
        "has_valid_measurements": False,
        "quality_notes": [
            "heart_rate had low confidence (13%) and did not stabilise.",
            "breathing_rate had low confidence (41%) and did not stabilise.",
            "hrv_rmssd was unavailable during this session.",
        ],
        "measurements": [
            {
                "session_id": "live-calib-48s",
                "captured_at": "2026-11-25T10:00:48Z",
                "measurement_type": "heart_rate",
                "value": 70.4,
                "unit": "bpm",
                "signal_quality": 13.0,
                "stable": False,
                "validity": "calibrating",
                "source": "smartspectra_live",
            },
            {
                "session_id": "live-calib-48s",
                "captured_at": "2026-11-25T10:00:48Z",
                "measurement_type": "breathing_rate",
                "value": 31.8,
                "unit": "br/min",
                "signal_quality": 41.0,
                "stable": False,
                "validity": "calibrating",
                "source": "smartspectra_live",
            },
            {
                "session_id": "live-calib-48s",
                "captured_at": "2026-11-25T10:00:48Z",
                "measurement_type": "hrv_rmssd",
                "value": None,
                "unit": "ms",
                "signal_quality": None,
                "stable": False,
                "validity": "unavailable",
                "source": "smartspectra_live",
            },
        ],
    }

    # Turn 1: Opening automatic explanation discusses calibrating values + missing HRV
    t1 = client.post(
        "/api/v1/health/chat",
        headers=headers,
        json={
            "message": "Please explain my completed monitoring session measurements.",
            "ai_sharing_consented": True,
            "session_summary": calibrating_summary,
        },
    )
    assert t1.status_code == 200
    b1 = t1.json()
    conv_id = b1["conversation_id"]
    content1 = b1["assistant_message"]["content"]
    assert "70.4 bpm" in content1
    assert "31.8 br/min" in content1
    assert "HRV RMSSD" in content1 or "HRV" in content1
    assert "calibrating" in content1.lower()

    # Turn 2: Dynamic follow-up asking about implications and check-up decision
    t2 = client.post(
        "/api/v1/health/chat",
        headers=headers,
        json={
            "conversation_id": conv_id,
            "message": "What are the implications and should I go for a check-up?",
            "ai_sharing_consented": True,
            "session_summary": calibrating_summary,
        },
    )
    assert t2.status_code == 200
    content2 = t2.json()["assistant_message"]["content"]
    assert content2 != content1
    assert "check-up" in content2.lower() or "clinician" in content2.lower()
    assert "implication" in content2.lower() or "autonomic" in content2.lower()


def test_general_question_answers_without_dumping_recorded_measurements(tmp_path: Path) -> None:
    client = _build_client(tmp_path)
    headers = {"X-Focus-User-Id": "general-q-user"}
    session = _valid_summary("live-559", 55.9)

    resp = client.post(
        "/api/v1/health/chat",
        headers=headers,
        json={
            "message": "what is heart rate",
            "ai_sharing_consented": True,
            "session_summary": session,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    answer = body["assistant_message"]["content"]
    assert body["used_measurements"] == []
    assert "55.9" not in answer
    assert "recommended next steps" not in answer.lower()
    assert "times your heart beats per minute" in answer.lower()

    # Subsequent personal question in a fresh turn DOES use the recorded session measurement
    resp_personal = client.post(
        "/api/v1/health/chat",
        headers=headers,
        json={
            "conversation_id": body["conversation_id"],
            "message": "Is my reading okay, or should I go for a check-up?",
            "ai_sharing_consented": True,
            "session_summary": session,
        },
    )
    assert resp_personal.status_code == 200
    body_p = resp_personal.json()
    assert len(body_p["used_measurements"]) == 1
    assert "55.9 bpm" in body_p["assistant_message"]["content"]
