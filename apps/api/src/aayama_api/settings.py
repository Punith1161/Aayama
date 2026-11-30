"""Typed settings loaded from environment variables. The only place config is read."""

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[4]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", str(REPO_ROOT / ".env")), extra="ignore")

    app_env: str = "local"
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:54322/postgres"
    db_pool_size: int = 10

    supabase_url: str = "http://localhost:54321"
    supabase_jwt_secret: str = ""
    supabase_jwks_url: str = ""
    supabase_jwt_audience: str = "authenticated"
    supabase_service_role_key: str = ""      # server-only; used for Storage signed URLs
    jobs_interval_seconds: float = 60.0

    join_code_pepper: str = "dev-pepper-change-me"
    join_code_rate_limit: int = 5          # failed attempts per account per window
    join_code_ip_rate_limit: int = 30      # per IP (offices share NAT addresses)
    join_code_rate_window_seconds: int = 600

    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:3000"])
    redis_url: str = ""
    sentry_dsn: str = ""
    log_level: str = "INFO"

    modules_path: Path = REPO_ROOT / "modules"
    outbox_poll_interval_seconds: float = 1.0
    outbox_max_attempts: int = 8
    run_outbox_dispatcher: bool = True
    app_base_url: str = "http://localhost:3000"

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_origins(cls, v: object) -> object:
        if isinstance(v, str) and not v.startswith("["):
            return [o.strip() for o in v.split(",") if o.strip()]
        return v

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()
