"""Builds the hosted page: the unchanged index.html plus the connected panel."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

from .config import Settings

WEB = Path(__file__).parent / "web"
ASSETS = ("connected.js", "connected.css", "vendor/msal-browser.min.js", "vendor/msal-browser.LICENSE.txt")
_CSP = (
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' https://login.microsoftonline.com; "
    "connect-src 'self' https://login.microsoftonline.com https://graph.microsoft.com https://*.sharepoint.com; "
    "base-uri 'none'; form-action 'none'"
)


def playbook_page() -> str:
    packaged = WEB / "index.html"
    source = packaged if packaged.exists() else WEB.parents[1] / "index.html"
    page = source.read_text("utf-8")
    head = (
        '<head><meta name="robots" content="noindex, nofollow, noarchive"><meta name="referrer" content="no-referrer">'
        f'<meta http-equiv="Content-Security-Policy" content="{_CSP}">'
        '<link rel="stylesheet" href="connected/connected.css">'
    )
    if not page.startswith('<!DOCTYPE html><html lang="en"><head>') or not page.rstrip().endswith("</body></html>"):
        raise RuntimeError("index.html no longer has the structure the connected panel expects")
    page = page.replace("<head>", head, 1)
    start = page.rindex("</body></html>")
    return page[:start] + '<script src="connected/connected.js"></script>' + page[start:]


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


def _write_assets(out: Path, config: dict[str, str]) -> None:
    (out / "connected" / "vendor").mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text(playbook_page(), "utf-8", newline="")
    for name in ASSETS:
        shutil.copyfile(WEB / name, out / "connected" / name)
    (out / "connected" / "config.json").write_text(json.dumps(config), "utf-8")
    (out / ".nojekyll").touch()


def build_site(out: Path, settings: Settings) -> None:
    _write_assets(out, sharepoint_config(settings))


def build_browser_demo(out: Path) -> None:
    _write_assets(out, {"mode": "browser-demo"})
