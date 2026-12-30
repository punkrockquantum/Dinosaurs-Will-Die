"""Settings come from environment variables, so no secret is ever stored in the repo."""

from __future__ import annotations

import os
from dataclasses import dataclass, field


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


@dataclass(frozen=True)
class Settings:
    tenant_id: str = field(default_factory=lambda: _env("PLAYBOOK_TENANT_ID"))
    client_id: str = field(default_factory=lambda: _env("PLAYBOOK_CLIENT_ID"))
    site_host: str = field(default_factory=lambda: _env("PLAYBOOK_SITE_HOST"))
    site_path: str = field(default_factory=lambda: _env("PLAYBOOK_SITE_PATH"))
    # How IT approved Copilot: "workiq" (Work IQ) or "graph" (the Copilot Chat API, in beta).
    copilot: str = field(default_factory=lambda: _env("PLAYBOOK_COPILOT", "workiq"))
    library: str = field(default_factory=lambda: _env("PLAYBOOK_LIBRARY", "Playbook"))
    provider: str = field(default_factory=lambda: _env("PLAYBOOK_PROVIDER", "none"))
    model: str = field(default_factory=lambda: _env("PLAYBOOK_MODEL"))
    model_url: str = field(default_factory=lambda: _env("PLAYBOOK_MODEL_URL"))
    model_key: str = field(default_factory=lambda: _env("PLAYBOOK_MODEL_KEY"), repr=False)
    anthropic_key: str = field(default_factory=lambda: _env("ANTHROPIC_API_KEY"), repr=False)
    clari_key: str = field(default_factory=lambda: _env("CLARI_API_KEY"), repr=False)
    lookback_days: int = field(default_factory=lambda: int(_env("PLAYBOOK_LOOKBACK_DAYS", "90")))

    def require_sharepoint(self) -> None:
        missing = [
            name
            for name, value in {
                "PLAYBOOK_TENANT_ID": self.tenant_id,
                "PLAYBOOK_CLIENT_ID": self.client_id,
                "PLAYBOOK_SITE_HOST": self.site_host,
                "PLAYBOOK_SITE_PATH": self.site_path,
            }.items()
            if not value
        ]
        if missing:
            raise SystemExit("Set these environment variables first: " + ", ".join(missing))
        if not self.site_host.endswith(".sharepoint.com") or not self.site_path.startswith("/"):
            raise SystemExit(
                "PLAYBOOK_SITE_HOST should look like contoso.sharepoint.com and PLAYBOOK_SITE_PATH like /sites/Accounts"
            )
