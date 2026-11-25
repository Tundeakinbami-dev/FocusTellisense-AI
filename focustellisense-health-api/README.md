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
- `OPENAI_API_KEY`: Backend-only OpenAI credential (never exposed to Electron renderer/preload). If omitted, the backend safely uses curated RAG fallback explanations.
- `OPENAI_MODEL`: Target OpenAI chat model (default `gpt-4o-mini`).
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
