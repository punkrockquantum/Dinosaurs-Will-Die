"""Small Microsoft Graph client that acts as the signed-in user, never as the whole organisation."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx

GRAPH = "https://graph.microsoft.com/v1.0"
STORE_SCOPES = ["User.Read", "Sites.Selected"]
PERSONAL_SCOPES = ["Mail.Read", "Chat.Read", "Calendars.Read", "Files.Read"]
log = logging.getLogger(__name__)


class GraphError(Exception):
    def __init__(self, status: int, code: str):
        super().__init__(f"Microsoft Graph returned {status} ({code})")
        self.status = status


class GraphClient:
    def __init__(self, token: Callable[[], str], client: httpx.Client | None = None):
        self._token = token
        self._client = client or httpx.Client(timeout=30)

    def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        url = path if path.startswith("https://") else GRAPH + path
        if not url.startswith(GRAPH + "/"):
            raise ValueError("Refusing to send a Microsoft token to another host")
        headers = {**kwargs.pop("headers", {}), "Authorization": f"Bearer {self._token()}"}
        for attempt in range(4):
            response = self._client.request(method, url, headers=headers, **kwargs)
            if response.status_code not in (429, 503, 504) or attempt == 3:
                break
            wait = response.headers.get("Retry-After", "")
            time.sleep(min(int(wait) if wait.isdigit() else 2**attempt, 60))
        if response.status_code >= 400:
            try:
                code = response.json()["error"]["code"]
            except (ValueError, KeyError, TypeError):
                code = "unknown"
            raise GraphError(response.status_code, str(code))
        return response

    def get(self, path: str, **kwargs: Any) -> dict[str, Any]:
        return self.request("GET", path, **kwargs).json()

    def pages(self, path: str, limit: int = 2000, **kwargs: Any) -> Iterator[dict[str, Any]]:
        url: str | None = path
        seen = 0
        while url:
            body = self.get(url, **kwargs)
            for row in body.get("value", []):
                if seen >= limit:
                    return
                seen += 1
                yield row
            url = body.get("@odata.nextLink")

    def download(self, path: str) -> bytes:
        response = self.request("GET", path)
        if response.status_code in (301, 302, 307):
            # The redirect is a short-lived signed link, so the token is deliberately not forwarded.
            response = self._client.get(response.headers["Location"], follow_redirects=True)
            response.raise_for_status()
        return response.content


class MicrosoftSignIn:
    """Browser sign-in for the command line, with tokens encrypted by the operating system."""

    def __init__(self, tenant_id: str, client_id: str):
        import msal

        self._app = msal.PublicClientApplication(
            client_id,
            authority=f"https://login.microsoftonline.com/{tenant_id}",
            token_cache=self._cache(),
        )

    @staticmethod
    def _cache() -> Any:
        import msal
        from msal_extensions import PersistedTokenCache, build_encrypted_persistence

        folder = Path.home() / ".account-playbook"
        try:
            folder.mkdir(mode=0o700, exist_ok=True)
            return PersistedTokenCache(build_encrypted_persistence(str(folder / "tokens.bin")))
        except Exception as error:  # noqa: BLE001 - backends raise unrelated types when no keyring exists
            log.warning("No encrypted storage here (%s); you will sign in each time.", type(error).__name__)
            return msal.SerializableTokenCache()

    def token(self, scopes: list[str]) -> str:
        accounts = self._app.get_accounts()
        result = self._app.acquire_token_silent(scopes, account=accounts[0]) if accounts else None
        if not result:
            result = self._app.acquire_token_interactive(scopes)
        if "access_token" not in result:
            raise RuntimeError(f"Microsoft sign-in failed: {result.get('error', 'unknown error')}")
        return result["access_token"]

    def client(self, scopes: list[str]) -> GraphClient:
        return GraphClient(lambda: self.token(scopes))
