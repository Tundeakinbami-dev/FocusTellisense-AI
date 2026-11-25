import asyncio
import httpx
import pytest
from app.main import create_app
from app.repositories.session_repository import SqliteFallbackRepository
from app.server import start_h11_asgi_server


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
