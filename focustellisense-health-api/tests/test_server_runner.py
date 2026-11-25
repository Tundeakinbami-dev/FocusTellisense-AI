import asyncio
import sqlite3
from unittest.mock import AsyncMock, patch
import httpx
import pytest
from app.main import create_app
from app.repositories.session_repository import SqliteFallbackRepository
from app.server import start_h11_asgi_server


@pytest.fixture(autouse=True)
def _force_curated_fallback():
    with patch(
        "app.services.llm_service._call_llm_json",
        new=AsyncMock(return_value=(None, "curated-rag-fallback")),
    ):
        yield


@pytest.mark.anyio
async def test_legacy_sqlite_schema_migrates_and_handles_partial_session_chat(tmp_path) -> None:
    db_file = tmp_path / "legacy.db"
    with sqlite3.connect(db_file) as conn:
        conn.execute(
            """
            CREATE TABLE user_settings (
                id INTEGER PRIMARY KEY,
                history_enabled INTEGER NOT NULL DEFAULT 0,
                ai_sharing_consented INTEGER NOT NULL DEFAULT 0,
                auto_explain_enabled INTEGER NOT NULL DEFAULT 0,
                reminder_enabled INTEGER NOT NULL DEFAULT 1,
                reminder_time TEXT NOT NULL DEFAULT '13:00'
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE sessions (
                session_id TEXT PRIMARY KEY,
                started_at TEXT NOT NULL,
                ended_at TEXT NOT NULL,
                duration_seconds INTEGER NOT NULL,
                source TEXT NOT NULL,
                has_valid_measurements INTEGER NOT NULL,
                summary_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()

    repo = SqliteFallbackRepository(f"sqlite:///{db_file}")
    app = create_app(repository=repo)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        resp = await client.post(
            "/api/v1/health/chat",
            headers={"X-Focus-User-Id": "ft-legacy-user"},
            json={
                "message": "What do my pulse and breathing rate mean?",
                "ai_sharing_consented": True,
                "preferred_language": "english",
                "session_summary": {
                    "session_id": "sess-partial-2of3",
                    "started_at": "2026-11-25T09:50:00Z",
                    "ended_at": "2026-11-25T09:50:35Z",
                    "duration_seconds": 35,
                    "source": "smartspectra_live",
                    "has_valid_measurements": True,
                    "measurements": [
                        {
                            "session_id": "sess-partial-2of3",
                            "captured_at": "2026-11-25T09:50:35Z",
                            "measurement_type": "heart_rate",
                            "value": 74.0,
                            "unit": "bpm",
                            "signal_quality": 88.0,
                            "stable": True,
                            "validity": "valid",
                            "source": "smartspectra_live",
                        },
                        {
                            "session_id": "sess-partial-2of3",
                            "captured_at": "2026-11-25T09:50:35Z",
                            "measurement_type": "breathing_rate",
                            "value": 15.0,
                            "unit": "br/min",
                            "signal_quality": 75.0,
                            "stable": True,
                            "validity": "valid",
                            "source": "smartspectra_live",
                        },
                        {
                            "session_id": "sess-partial-2of3",
                            "captured_at": "2026-11-25T09:50:35Z",
                            "measurement_type": "hrv_rmssd",
                            "value": None,
                            "unit": "ms",
                            "signal_quality": None,
                            "stable": False,
                            "validity": "unavailable",
                            "source": "smartspectra_live",
                        },
                    ],
                    "quality_notes": ["hrv_rmssd was unavailable during this session."],
                },
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert len(body["used_measurements"]) == 2
        assert "74" in body["assistant_message"]["content"]


@pytest.mark.anyio
async def test_h11_asgi_fallback_server_serves_health_and_chat(tmp_path) -> None:
    repo = SqliteFallbackRepository(f"sqlite:///{tmp_path / 'server_test.db'}")
    app = create_app(repository=repo)

    bound_port = 0

    def on_bound(port: int) -> None:
        nonlocal bound_port
        bound_port = port

    server = await start_h11_asgi_server(app, "127.0.0.1", 0, on_bound=on_bound)
    serve_task = asyncio.create_task(server.serve_forever())
    try:
        base_url = f"http://127.0.0.1:{bound_port}"
        async with httpx.AsyncClient(base_url=base_url, timeout=5.0) as client:
            healthz = await client.get("/healthz")
            assert healthz.status_code == 200
            assert healthz.json() == {"status": "ok"}

            chat_resp = await client.post(
                "/api/v1/health/chat",
                headers={"X-Focus-User-Id": "test-server-user"},
                json={
                    "message": "What does my pulse rate of 72 bpm mean?",
                    "ai_sharing_consented": True,
                    "preferred_language": "english",
                    "session_summary": {
                        "session_id": "sess-srv-1",
                        "started_at": "2026-11-25T08:00:00Z",
                        "ended_at": "2026-11-25T08:00:39Z",
                        "duration_seconds": 39,
                        "source": "smartspectra_live",
                        "has_valid_measurements": True,
                        "measurements": [
                            {
                                "session_id": "sess-srv-1",
                                "captured_at": "2026-11-25T08:00:39Z",
                                "measurement_type": "heart_rate",
                                "value": 72.0,
                                "unit": "bpm",
                                "signal_quality": 85.0,
                                "stable": True,
                                "validity": "valid",
                                "source": "smartspectra_live",
                            }
                        ],
                        "quality_notes": [],
                    },
                },
            )
            assert chat_resp.status_code == 200
            payload = chat_resp.json()
            assert "assistant_message" in payload
            assert "72" in payload["assistant_message"]["content"]
    finally:
        server.close()
        serve_task.cancel()
        try:
            await serve_task
        except asyncio.CancelledError:
            pass
