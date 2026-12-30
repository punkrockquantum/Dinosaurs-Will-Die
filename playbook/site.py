"""Builds the hosted page: the unchanged index.html plus the connected panel."""

from __future__ import annotations

import json
import shutil
from datetime import date
from pathlib import Path
from typing import Any

from .actions import ADVISE
from .config import Settings
from .connectors.excel import COLUMNS, SENIOR, TYPES
from .demo import browser_sample
from .extract import CONTEXT, EXTRACT, GATHER, RESEARCH
from .fields import STEPS, field_rules
from .helper import PORT as HELPER_PORT
from .llm import DEFAULT_CLAUDE

WEB = Path(__file__).parent / "web"
SCRIPTS = ("logic.js", "sources.js", "connected.js")
ASSETS = (*SCRIPTS, "connected.css", "vendor/msal-browser.min.js", "vendor/msal-browser.LICENSE.txt")
_CSP = (
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' https://login.microsoftonline.com; "
    "connect-src 'self' https://login.microsoftonline.com https://graph.microsoft.com https://*.sharepoint.com{extra}; "
    "base-uri 'none'; form-action 'none'"
)


def playbook_page(extra_hosts: str = "") -> str:
    packaged = WEB / "index.html"
    source = packaged if packaged.exists() else WEB.parents[1] / "index.html"
    page = source.read_text("utf-8")
    head = (
        '<head><meta name="robots" content="noindex, nofollow, noarchive"><meta name="referrer" content="no-referrer">'
        f'<meta http-equiv="Content-Security-Policy" content="{_CSP.format(extra=extra_hosts)}">'
        '<link rel="stylesheet" href="connected/connected.css">'
    )
    if not page.startswith('<!DOCTYPE html><html lang="en"><head>') or not page.rstrip().endswith("</body></html>"):
        raise RuntimeError("index.html no longer has the structure the connected panel expects")
    page = page.replace("<head>", head, 1)
    start = page.rindex("</body></html>")
    scripts = "".join(f'<script src="connected/{name}"></script>' for name in SCRIPTS)
    return page[:start] + scripts + page[start:]


def sharepoint_config(settings: Settings) -> dict[str, str]:
    settings.require_sharepoint()
    return {
        "mode": "sharepoint",
        "tenantId": settings.tenant_id,
        "clientId": settings.client_id,
        "siteHost": settings.site_host,
        "sitePath": settings.site_path,
        "library": settings.library,
    }


def _write_assets(out: Path, config: dict[str, Any], extra_hosts: str = "") -> None:
    (out / "connected" / "vendor").mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text(playbook_page(extra_hosts), "utf-8", newline="")
    for name in ASSETS:
        shutil.copyfile(WEB / name, out / "connected" / name)
    (out / "connected" / "config.json").write_text(json.dumps(config), "utf-8")
    (out / ".nojekyll").touch()


def build_site(out: Path, settings: Settings) -> None:
    _write_assets(out, sharepoint_config(settings))


def build_browser_workspace(out: Path, settings: Settings | None = None) -> None:
    """The version that needs no install or setup: sample data, or a workspace the visitor connects themselves."""
    rules = {
        "columns": COLUMNS, "types": TYPES, "senior": SENIOR.pattern,
        "extract": EXTRACT, "research": RESEARCH, "advise": ADVISE, "context": CONTEXT, "gather": GATHER,
        "model": DEFAULT_CLAUDE, "steps": STEPS, "fields": field_rules(),
    }  # fmt: skip
    config = {"mode": "browser", "rules": rules, "sample": browser_sample(date.today())}
    settings = settings or Settings()
    if settings.tenant_id and settings.client_id:
        # Saves every visitor typing these in. Neither is a secret.
        config["microsoft"] = {
            "tenantId": settings.tenant_id, "clientId": settings.client_id, "copilot": settings.copilot,
        }  # fmt: skip
    hosts = f" https://workiq.svc.cloud.microsoft https://api.clari.com https://api.anthropic.com https://api.openai.com http://127.0.0.1:{HELPER_PORT}"
    _write_assets(out, config, hosts)
