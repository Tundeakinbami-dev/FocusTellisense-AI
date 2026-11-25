from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api import health, sessions, settings
from app.core.config import get_settings
from app.repositories.session_repository import RepositoryProtocol, create_repository


def create_app(repository: RepositoryProtocol | None = None) -> FastAPI:
    cfg = get_settings()
    app = FastAPI(
        title="FocusTellisense Health AI API",
        version="1.0.0",
        description="Privacy-preserving physiological session explanation and wellbeing assistant API.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(cfg.cors_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type", "Authorization"],
    )

    app.state.repository = repository or create_repository(cfg.database_url)

    app.include_router(health.router)
    app.include_router(sessions.router)
    app.include_router(settings.router)

    @app.get("/healthz", tags=["system"])
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    return app


app = create_app()
