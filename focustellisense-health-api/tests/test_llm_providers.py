import json
from unittest.mock import patch
import httpx
import pytest
from app.core.config import Settings
from app.schemas.chat import ChatMessage, ChatRequest
from app.services.llm_service import generate_chat_reply


class _FakeAsyncClient:
    def __init__(self, handler) -> None:
        self._handler = handler

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb) -> None:
        return None

    async def get(self, url: str, headers: dict[str, str]) -> httpx.Response:
        status_code, body = self._handler(url, headers, {})
        request = httpx.Request("GET", url)
        return httpx.Response(status_code=status_code, json=body, request=request)

    async def post(self, url: str, headers: dict[str, str], json: dict[str, object]) -> httpx.Response:
        status_code, body = self._handler(url, headers, json)
        request = httpx.Request("POST", url)
        return httpx.Response(status_code=status_code, json=body, request=request)


def _settings(**overrides) -> Settings:
    defaults = dict(
        host="127.0.0.1",
        port=8000,
        environment="test",
        llm_provider="auto",
        gemini_api_key=None,
        gemini_model="gemini-3.5-flash",
        gemini_base_url="https://generativelanguage.googleapis.com/v1beta",
        openai_api_key=None,
        openai_model="gpt-4o-mini",
        openai_base_url="https://api.openai.com/v1",
        anthropic_api_key=None,
        anthropic_model="claude-sonnet-4-20250514",
        anthropic_base_url="https://api.anthropic.com/v1",
        database_url="sqlite:///./test.db",
        cors_origins=("http://localhost:5173",),
        client_auth_token=None,
    )
    defaults.update(overrides)
    return Settings(**defaults)


@pytest.mark.anyio
async def test_gemini_conversational_provider_routing_and_multiturn() -> None:
    captured_calls: list[tuple[str, dict[str, str], dict[str, object]]] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        captured_calls.append((url, headers, payload))
        return 200, {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": json.dumps(
                                    {
                                        "answer": "Your 70.4 bpm pulse is within a typical resting range, while breathing rate at 31.8 br/min is calibrating and warrants a quiet retake.",
                                        "limitations": "Calibrating camera readings are preliminary estimates.",
                                        "questions_for_doctor": [
                                            "Should I track repeated resting measurements with a clinical device?"
                                        ],
                                    }
                                )
                            }
                        ]
                    }
                }
            ]
        }

    cfg = _settings(llm_provider="auto", gemini_api_key="AIza-gemini-test-key")
    prior = [
        ChatMessage(
            message_id="m1",
            conversation_id="c-gem",
            role="user",
            content="Please explain my completed monitoring session.",
            created_at="2026-11-25T10:00:00Z",
        ),
        ChatMessage(
            message_id="m2",
            conversation_id="c-gem",
            role="assistant",
            content="Your pulse was 70.4 bpm.",
            created_at="2026-11-25T10:00:01Z",
        ),
    ]
    req = ChatRequest(
        message="What steps should I take next and should I go for a check-up?",
        conversation_id="c-gem",
        ai_sharing_consented=True,
    )

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        answer, _, _, _, _, _, _, _, model_used = await generate_chat_reply(req, prior, settings=cfg)

    assert model_used == "gemini-3.5-flash"
    assert "70.4 bpm" in answer
    assert len(captured_calls) == 1
    url, headers, payload = captured_calls[0]
    assert url == "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent"
    assert headers["x-goog-api-key"] == "AIza-gemini-test-key"
    contents = payload["contents"]
    assert isinstance(contents, list) and len(contents) == 3
    assert [c["role"] for c in contents] == ["user", "model", "user"]
    assert payload["generationConfig"] == {
        "temperature": 0.3,
        "responseMimeType": "application/json",
    }


@pytest.mark.anyio
async def test_gemini_falls_back_to_active_gemini4_model_on_404() -> None:
    attempted_urls: list[str] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        attempted_urls.append(url)
        if "gemini-4-hydrogen" in url:
            return 200, {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "answer": "Here is a clear look at your session readings.",
                                            "limitations": "Camera estimates vary with lighting.",
                                            "questions_for_doctor": [
                                                "How do these resting readings fit my baseline?"
                                            ],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            }
        return 404, {"error": {"message": "Model not found"}}

    cfg = _settings(llm_provider="gemini", gemini_api_key="AIza-gemini-test-key")
    req = ChatRequest(message="Explain my reading", ai_sharing_consented=False)

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        answer, _, _, _, _, _, _, _, model_used = await generate_chat_reply(req, [], settings=cfg)

    assert model_used == "gemini-4-hydrogen"
    assert "clear look" in answer
    assert any("gemini-3.5-flash" in u for u in attempted_urls)
    assert attempted_urls[-1].endswith("/models/gemini-4-hydrogen:generateContent")


@pytest.mark.anyio
async def test_gemini_discovers_active_model_via_models_endpoint() -> None:
    attempted_urls: list[str] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        attempted_urls.append(url)
        if url.endswith("/models"):
            return 200, {
                "models": [
                    {
                        "name": "models/gemini-live-latest-flash",
                        "supportedGenerationMethods": ["generateContent"],
                    }
                ]
            }
        if "gemini-live-latest-flash" in url:
            return 200, {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "text": json.dumps(
                                        {
                                            "answer": "Discovered active Gemini model successfully.",
                                            "limitations": "Camera estimates vary with lighting.",
                                            "questions_for_doctor": ["Is my resting pulse typical?"],
                                        }
                                    )
                                }
                            ]
                        }
                    }
                ]
            }
        return 404, {"error": {"message": "Model not found"}}

    cfg = _settings(llm_provider="gemini", gemini_api_key="AIza-gemini-test-key")
    req = ChatRequest(message="Explain my reading", ai_sharing_consented=False)

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        answer, _, _, _, _, _, _, _, model_used = await generate_chat_reply(req, [], settings=cfg)

    assert model_used == "gemini-live-latest-flash"
    assert "Discovered active Gemini" in answer
    assert any(u.endswith("/models") for u in attempted_urls)


@pytest.mark.anyio
async def test_anthropic_conversational_provider_routing_and_multiturn() -> None:
    captured_calls: list[tuple[str, dict[str, str], dict[str, object]]] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        captured_calls.append((url, headers, payload))
        return 200, {
            "content": [
                {
                    "type": "text",
                    "text": (
                        "```json\n"
                        + json.dumps(
                            {
                                "answer": "Your pulse rate of 72 bpm is within the typical resting adult range, while missing HRV simply reflects short optical capture limits.",
                                "limitations": "Optical camera sensing cannot replace clinical ECG.",
                                "questions_for_doctor": [
                                    "How do these resting readings align with my baseline?"
                                ],
                            }
                        )
                        + "\n```"
                    ),
                }
            ]
        }

    cfg = _settings(llm_provider="anthropic", anthropic_api_key="sk-ant-test-key")
    prior = [
        ChatMessage(
            message_id="m1",
            conversation_id="c1",
            role="user",
            content="Please explain my latest session.",
            created_at="2026-11-25T10:00:00Z",
        ),
        ChatMessage(
            message_id="m2",
            conversation_id="c1",
            role="assistant",
            content="Your pulse rate was 72 bpm.",
            created_at="2026-11-25T10:00:01Z",
        ),
    ]
    req = ChatRequest(
        message="What are the implications and should I go for a check-up?",
        conversation_id="c1",
        ai_sharing_consented=True,
    )

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        answer, _, _, _, _, _, _, _, model_used = await generate_chat_reply(req, prior, settings=cfg)

    assert model_used == "claude-sonnet-4-20250514"
    assert "72 bpm" in answer
    assert len(captured_calls) == 1
    url, headers, payload = captured_calls[0]
    assert url == "https://api.anthropic.com/v1/messages"
    assert headers["x-api-key"] == "sk-ant-test-key"
    assert headers["anthropic-version"] == "2023-06-01"
    msgs = payload["messages"]
    assert isinstance(msgs, list) and len(msgs) == 3
    assert [m["role"] for m in msgs] == ["user", "assistant", "user"]


@pytest.mark.anyio
async def test_openai_provider_used_when_configured() -> None:
    captured_urls: list[str] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        captured_urls.append(url)
        return 200, {
            "choices": [
                {
                    "message": {
                        "content": json.dumps(
                            {
                                "answer": "These metrics offer a general informational snapshot of your resting state.",
                                "limitations": "Camera estimates vary with lighting.",
                                "questions_for_doctor": ["Should I track resting readings over time?"],
                            }
                        )
                    }
                }
            ]
        }

    cfg = _settings(llm_provider="auto", openai_api_key="sk-openai-test-key")
    req = ChatRequest(message="Is my reading okay?", ai_sharing_consented=False)

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        answer, _, _, _, _, _, _, _, model_used = await generate_chat_reply(req, [], settings=cfg)

    assert model_used == "gpt-4o-mini"
    assert "informational snapshot" in answer
    assert captured_urls == ["https://api.openai.com/v1/chat/completions"]


@pytest.mark.anyio
async def test_gemini_general_question_omits_unrequested_measurements_from_prompt() -> None:
    from app.schemas.measurements import MeasurementItem, MeasurementSummary

    captured_prompts: list[str] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        contents = payload.get("contents", [])
        assert isinstance(contents, list)
        last_parts = contents[-1]["parts"]
        captured_prompts.append(str(last_parts[0]["text"]))
        return 200, {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": json.dumps(
                                    {
                                        "answer": "Heart rate is the number of times your heart beats per minute (bpm).",
                                        "limitations": "General educational information is not personalized medical advice.",
                                        "questions_for_doctor": [
                                            "What resting heart rate target makes sense for me?"
                                        ],
                                    }
                                )
                            }
                        ]
                    }
                }
            ]
        }

    cfg = _settings(llm_provider="gemini", gemini_api_key="AQ.test-valid-key")
    summary = MeasurementSummary(
        session_id="sess-559",
        started_at="2026-11-25T10:00:00Z",
        ended_at="2026-11-25T10:00:45Z",
        duration_seconds=45,
        source="smartspectra_live",
        has_valid_measurements=True,
        measurements=[
            MeasurementItem(
                session_id="sess-559",
                captured_at="2026-11-25T10:00:45Z",
                measurement_type="heart_rate",
                value=55.9,
                unit="bpm",
                signal_quality=64.0,
                stable=True,
                validity="valid",
                source="smartspectra_live",
            )
        ],
    )
    req = ChatRequest(
        message="what is heart rate",
        ai_sharing_consented=True,
        session_summary=summary,
    )

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        answer, _, used_measurements, _, _, _, _, _, model_used = await generate_chat_reply(
            req, [], settings=cfg
        )

    assert model_used == "gemini-3.5-flash"
    assert used_measurements == []
    assert "55.9" not in captured_prompts[0]
    assert "beats per minute" in answer


@pytest.mark.anyio
async def test_gemini_invalid_api_key_fails_fast_without_looping_models() -> None:
    attempted_urls: list[str] = []

    def handler(url: str, headers: dict[str, str], payload: dict[str, object]):
        attempted_urls.append(url)
        return 400, {
            "error": {
                "code": 400,
                "message": "API key not valid. Please pass a valid API key.",
                "status": "INVALID_ARGUMENT",
                "details": [{"reason": "API_KEY_INVALID"}],
            }
        }

    cfg = _settings(llm_provider="gemini", gemini_api_key="bad-key")
    req = ChatRequest(message="what is heart rate", ai_sharing_consented=False)

    with patch("app.services.llm_service.httpx.AsyncClient", return_value=_FakeAsyncClient(handler)):
        _, _, _, _, _, _, _, _, model_used = await generate_chat_reply(req, [], settings=cfg)

    assert model_used == "curated-rag-fallback"
    assert len(attempted_urls) == 1
