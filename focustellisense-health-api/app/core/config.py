from dataclasses import dataclass
import os
from pathlib import Path

_LOADED_ENV_FILE_KEYS: set[str] = set()


def _load_env_defaults() -> None:
    """
    Loads .env files (backend first, then project root).
    Values loaded from .env refresh on subsequent reads if .env changes,
    while explicit OS/process env vars (not originating from .env) always take precedence.
    """
    backend_root = Path(__file__).resolve().parents[2]
    candidates = [backend_root / ".env", backend_root.parent / ".env"]
    merged: dict[str, str] = {}
    for env_path in reversed(candidates):
        if not env_path.is_file():
            continue
        try:
            for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                clean_key = key.strip()
                if not clean_key:
                    continue
                clean_val = value.strip().strip("'\"")
                merged[clean_key] = clean_val
        except OSError:
            continue

    for key, value in merged.items():
        if key not in os.environ or key in _LOADED_ENV_FILE_KEYS or not os.environ[key].strip():
            os.environ[key] = value
            _LOADED_ENV_FILE_KEYS.add(key)


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    environment: str
    llm_provider: str
    gemini_api_key: str | None
    gemini_model: str
    gemini_base_url: str
    openai_api_key: str | None
    openai_model: str
    openai_base_url: str
    anthropic_api_key: str | None
    anthropic_model: str
    anthropic_base_url: str
    database_url: str
    cors_origins: tuple[str, ...]
    client_auth_token: str | None = None
    retention_days: int = 90


def get_settings() -> Settings:
    _load_env_defaults()
    raw_origins = os.getenv(
        "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173,app://-"
    )
    origins = tuple(origin.strip() for origin in raw_origins.split(",") if origin.strip())
    provider = os.getenv("LLM_PROVIDER", "auto").strip().lower()
    if provider not in {"auto", "gemini", "openai", "anthropic"}:
        provider = "auto"

    gemini_key = (
        os.getenv("GEMINI_API_KEY", "").strip() or os.getenv("GOOGLE_API_KEY", "").strip() or None
    )
    openai_key = os.getenv("OPENAI_API_KEY", "").strip() or None
    anthropic_key = os.getenv("ANTHROPIC_API_KEY", "").strip() or None
    client_token = os.getenv("FOCUS_BACKEND_TOKEN", "").strip() or None

    return Settings(
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        environment=os.getenv("ENVIRONMENT", "development"),
        llm_provider=provider,
        gemini_api_key=gemini_key,
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-3.5-flash").strip().lower().replace(" ", "-"),
        gemini_base_url=os.getenv(
            "GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta"
        ).rstrip("/"),
        openai_api_key=openai_key,
        openai_model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
        openai_base_url=os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
        anthropic_api_key=anthropic_key,
        anthropic_model=os.getenv("ANTHROPIC_MODEL", "claude-sonnet-4-20250514"),
        anthropic_base_url=os.getenv("ANTHROPIC_BASE_URL", "https://api.anthropic.com/v1").rstrip("/"),
        database_url=os.getenv("DATABASE_URL", "sqlite:///./focustellisense_health.db"),
        cors_origins=origins,
        client_auth_token=client_token,
    )
