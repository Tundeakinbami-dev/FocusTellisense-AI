from pathlib import Path
from fastapi.testclient import TestClient
from app.main import create_app
from app.repositories.session_repository import SqliteFallbackRepository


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
