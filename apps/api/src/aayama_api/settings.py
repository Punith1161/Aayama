"""Typed settings loaded from environment variables. The only place config is read."""

from functools import lru_cache
from pathlib import Path
from typing import Annotated

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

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

    # NoDecode: accept a plain comma-separated string (CORS_ORIGINS=http://a,http://b) as well as JSON.
    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=lambda: ["http://localhost:3000"])
    redis_url: str = ""
    sentry_dsn: str = ""
    log_level: str = "INFO"

    modules_path: Path = REPO_ROOT / "modules"
    outbox_poll_interval_seconds: float = 1.0
    outbox_max_attempts: int = 8
    run_outbox_dispatcher: bool = True
    app_base_url: str = "http://localhost:3000"

    # Connectivity (Settings -> Connectivity). Secrets are server-only and never sent to the browser.
    # OAuth redirect URI for every provider: {app_base_url}/connect/callback
    connectivity_encryption_key: str = ""   # long random string; encrypts stored tokens/passwords (Fernet)
    google_client_id: str = ""              # Gmail (Google Cloud OAuth client, type "Web application")
    google_client_secret: str = ""
    ms_client_id: str = ""                  # OneDrive (Microsoft Entra app registration)
    ms_client_secret: str = ""
    ms_tenant: str = "common"               # "common", "organizations", "consumers" or a tenant id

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
