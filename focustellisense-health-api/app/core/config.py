import os
from dataclasses import dataclass
from functools import lru_cache


@dataclass(frozen=True)
class Settings:
    host: str
    port: int
    environment: str
    openai_api_key: str | None
    openai_model: str
    openai_base_url: str
    database_url: str
    cors_origins: tuple[str, ...]
    client_auth_token: str | None = None
    retention_days: int = 90


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    raw_origins = os.getenv(
        "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173,app://-"
    )
    origins = tuple(origin.strip() for origin in raw_origins.split(",") if origin.strip())
    api_key = os.getenv("OPENAI_API_KEY", "").strip() or None
    client_token = os.getenv("FOCUS_BACKEND_TOKEN", "").strip() or None

    return Settings(
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        environment=os.getenv("ENVIRONMENT", "development"),
        openai_api_key=api_key,
        openai_model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
        openai_base_url=os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
        database_url=os.getenv("DATABASE_URL", "sqlite:///./focustellisense_health.db"),
        cors_origins=origins,
        client_auth_token=client_token,
    )
