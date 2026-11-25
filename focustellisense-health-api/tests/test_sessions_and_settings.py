from pathlib import Path
from fastapi.testclient import TestClient
from app.main import create_app
from app.repositories.session_repository import SqliteFallbackRepository


def _build_client(tmp_path: Path) -> TestClient:
    repo = SqliteFallbackRepository(f"sqlite:///{tmp_path / 'test_sessions.db'}")
    app = create_app(repository=repo)
    return TestClient(app)


def _live_summary(session_id: str, pulse: float = 72.0) -> dict[str, object]:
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


def test_history_disabled_by_default_and_opt_in_flow(tmp_path: Path) -> None:
    client = _build_client(tmp_path)

    # Defaults: history_enabled = False, ai_sharing_consented = False, reminder_time = 13:00
    settings_resp = client.get("/api/v1/settings")
    assert settings_resp.status_code == 200
    defaults = settings_resp.json()
    assert defaults["history_enabled"] is False
    assert defaults["ai_sharing_consented"] is False
    assert defaults["reminder_time"] == "13:00"

    # Saving while disabled -> 403
    blocked_save = client.post(
        "/api/v1/sessions", json={"session_summary": _live_summary("s-1")}
    )
    assert blocked_save.status_code == 403

    # Insights while disabled -> history_disabled
    insights_disabled = client.get("/api/v1/health/insights").json()
    assert insights_disabled["status"] == "history_disabled"

    # Enable opt-in history (keeping AI sharing false to confirm separate consent)
    upd = client.put(
        "/api/v1/settings",
        json={**defaults, "history_enabled": True, "ai_sharing_consented": False},
    )
    assert upd.status_code == 200
    assert upd.json()["history_enabled"] is True
    assert upd.json()["ai_sharing_consented"] is False

    # Save 3 valid sessions and verify insights become available
    for idx, pulse in enumerate([70.0, 72.0, 74.0], start=1):
        saved = client.post(
            "/api/v1/sessions", json={"session_summary": _live_summary(f"s-{idx}", pulse)}
        )
        assert saved.status_code == 201

    sessions = client.get("/api/v1/sessions").json()
    assert len(sessions) == 3

    insights_ok = client.get("/api/v1/health/insights").json()
    assert insights_ok["status"] == "available"
    assert insights_ok["session_count"] == 3
    assert insights_ok["averages"]["heart_rate"] == 72.0

    # Delete a session and delete all
    del_one = client.delete("/api/v1/sessions/s-1")
    assert del_one.status_code == 200
    assert len(client.get("/api/v1/sessions").json()) == 2

    del_all = client.delete("/api/v1/sessions/all")
    assert del_all.status_code == 200
    assert del_all.json()["deleted_count"] == 2
    assert client.get("/api/v1/sessions").json() == []
