# FocusTellisense Health AI API (`focustellisense-health-api`)

Python 3.12+ FastAPI service providing validated physiological session explanations, conversational Health AI with curated RAG references (WHO, NHS, AHA, SmartSpectra optical limitations), deterministic medical-safety guardrails, multilingual output support (`english`, `pidgin`, `yoruba`, `hausa`, `igbo`, `french`), and opt-in session/conversation persistence.

## Setup

```bash
cd focustellisense-health-api
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

## Environment Variables

- `HOST` / `PORT`: Bind host and port (default `127.0.0.1:8000`).
- `LLM_PROVIDER`: Preferred LLM provider (`auto`, `gemini`, `openai`, or `anthropic`, default `auto`).
- `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) / `GEMINI_MODEL` / `GEMINI_BASE_URL`: Backend-only Google Gemini credentials (default `gemini-3.5-flash`; also supports `gemini-3.8-flash`, `gemini-4-hydrogen`, `gemini-4-argon`).
- `OPENAI_API_KEY` / `OPENAI_MODEL` / `OPENAI_BASE_URL`: Backend-only OpenAI credentials (default `gpt-4o-mini`).
- `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` / `ANTHROPIC_BASE_URL`: Backend-only Anthropic Claude credentials (default `claude-sonnet-4-20250514`). If no API key is set, the backend safely uses dynamic curated RAG fallback explanations.
- `DATABASE_URL`: PostgreSQL SQLAlchemy URL (`postgresql+psycopg://...`) or SQLite URL (`sqlite:///./focustellisense_health.db`).
- `CORS_ORIGINS`: Allowed Electron dev/renderer origins.
- `FOCUS_BACKEND_TOKEN`: Optional shared client secret injected automatically when Electron spawns the local backend subprocess.

## Running Locally

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

## Running Tests

```bash
PYTHONPATH=. pytest -v
```
