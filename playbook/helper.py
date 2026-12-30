"""Runs on the user's own computer so the browser Playbook can use what a web page cannot reach:
the signed-in Claude command, company model gateways, and findings sent by other tools.

It answers only this computer, only the Playbook page, and only with the private token."""

from __future__ import annotations

import json
import logging
import os
import secrets
import shutil
import socket
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, ValidationError

from .actions import ADVISE
from .config import Settings
from .extract import EXTRACT, GATHER, RESEARCH
from .llm import ClaudeAPI, ClaudeCLI, ModelError, OpenAICompatible, Provider, get_provider
from .models import FieldFinding, Finding, new_id

log = logging.getLogger("playbook")
PORT = 47341
MAX_BODY = 2 * 1024 * 1024
MAX_ITEMS = 200
# The page chooses a task, never the instructions, so it cannot turn the model to another purpose.
INSTRUCTIONS = {"extract": EXTRACT, "research": RESEARCH, "advise": ADVISE}


class Inbox:
    """Findings waiting for the page to collect them. Files, so the helper need not be running to add one."""

    def __init__(self, root: Path):
        self.root = root
        self._folder = root / "inbox"

    def _private(self, path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        part = path.with_name(f"{path.name}.{new_id()}.part")
        with open(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as file:
            file.write(text)
        part.replace(path)

    def add(self, source: str, items: list[Any]) -> tuple[int, list[str]]:
        """Returns how many were usable, and what was wrong with the others."""
        if len(items) > MAX_ITEMS:
            raise ValueError(f"Send at most {MAX_ITEMS} items at a time")
        good, problems = [], []
        for number, item in enumerate(items, start=1):
            model = FieldFinding if isinstance(item, dict) and "section" in item else Finding
            try:
                good.append(model.model_validate(item).model_dump(mode="json"))
            except ValidationError as error:
                first = error.errors()[0]
                problems.append(f"item {number}: {'.'.join(map(str, first['loc'])) or 'item'}: {first['msg']}")
        if good:
            entry = {"id": new_id(), "from": source[:80], "items": good}
            self._private(self._folder / f"{entry['id']}.json", json.dumps(entry, ensure_ascii=False))
        return len(good), problems

    def list(self) -> list[dict[str, Any]]:
        return [
            json.loads(p.read_text("utf-8"))
            for p in sorted(self._folder.glob("*.json"), key=lambda p: p.stat().st_mtime)
        ]

    def remove(self, entry: str) -> None:
        if entry.isalnum():
            (self._folder / f"{entry}.json").unlink(missing_ok=True)

    def accounts(self) -> list[str]:
        """The account names the page last shared, so assistants know what to look for."""
        path = self.root / "accounts.json"
        return json.loads(path.read_text("utf-8")) if path.exists() else []

    def set_accounts(self, names: list[str]) -> None:
        self._private(self.root / "accounts.json", json.dumps(names, ensure_ascii=False))

    def token(self) -> str:
        path = self.root / "token"
        if not path.exists():
            self._private(path, secrets.token_urlsafe(32))
        return path.read_text("utf-8")


def pick_provider(settings: Settings) -> Provider | None:
    """The configured model, or the signed-in Claude command, or a Claude key, whichever is there."""
    if settings.provider not in ("", "none"):
        return get_provider(settings)
    if shutil.which("claude"):
        return ClaudeCLI(settings.model)
    return ClaudeAPI(settings.anthropic_key, settings.model) if settings.anthropic_key else None


class Ask(BaseModel):
    task: Literal["extract", "research", "advise", "gather"]
    prompt: str = Field(max_length=400_000)
    servers: list[str] = Field(default_factory=list, max_length=20)


class Delivery(BaseModel):
    source: str = Field(default="API", max_length=80)
    items: list[dict[str, Any]]


def create_app(root: Path, provider: Provider | None, origin: str) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    inbox = Inbox(root)
    expected = f"Bearer {inbox.token()}".encode()
    name = {ClaudeCLI: "Claude on this computer", ClaudeAPI: "Claude API", OpenAICompatible: "Your company model"}
    allow = {
        "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE",
        "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Private-Network": "true",
    }  # fmt: skip

    @app.middleware("http")
    async def only_the_playbook(request: Request, call_next):
        # The Host check stops other websites reaching this server through a rebound domain name.
        if request.headers.get("host") != f"127.0.0.1:{PORT}":
            return JSONResponse({"detail": "Unknown host"}, 403)
        if request.headers.get("origin") not in (None, origin):
            return JSONResponse({"detail": "This page is not allowed"}, 403)
        if request.method == "OPTIONS":
            return Response(status_code=204, headers=allow)
        if not secrets.compare_digest(request.headers.get("authorization", "").encode(), expected):
            return JSONResponse({"detail": "Open the page from the helper again"}, 401, headers=allow)
        if int(request.headers.get("content-length") or 0) > MAX_BODY:
            return JSONResponse({"detail": "That is too large"}, 413, headers=allow)
        response = await call_next(request)
        response.headers.update({**allow, "Cache-Control": "no-store"})
        return response

    @app.get("/status")
    def status() -> dict[str, Any]:
        return {"playbook": "helper", "model": name.get(type(provider), "Your model") if provider else ""}

    @app.get("/servers")
    def servers() -> list[str]:
        try:
            return provider.servers() if isinstance(provider, ClaudeCLI) else []
        except ModelError as error:
            raise HTTPException(502, str(error)) from error

    @app.post("/ask")
    def ask(body: Ask) -> dict[str, Any]:
        if not provider:
            raise HTTPException(409, "No model is set up on this computer")
        try:
            if body.task == "gather":
                if not isinstance(provider, ClaudeCLI):
                    raise ModelError("Searching your tools needs the Claude command on this computer")
                return {"items": provider.gather(GATHER, body.prompt, body.servers), "urls": None}
            if body.task == "research":
                found = provider.research(RESEARCH, body.prompt)
                return {"items": found.items, "urls": None if found.urls is None else sorted(found.urls)}
            return {"items": provider.ask(INSTRUCTIONS[body.task], body.prompt), "urls": None}
        except ModelError as error:
            raise HTTPException(502, str(error)) from error

    @app.put("/accounts")
    def accounts(names: list[str]) -> dict[str, bool]:
        inbox.set_accounts([n[:200] for n in names[:500]])
        return {"ok": True}

    @app.get("/inbox")
    def waiting() -> list[dict[str, Any]]:
        return inbox.list()

    @app.post("/inbox")
    def deliver(body: Delivery) -> dict[str, Any]:
        try:
            kept, problems = inbox.add(body.source, body.items)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        return {"accepted": kept, "problems": problems}

    @app.delete("/inbox/{entry}")
    def collected(entry: str) -> dict[str, bool]:
        inbox.remove(entry)
        return {"ok": True}

    return app


def run(root: Path, settings: Settings, page: str, open_page: bool) -> None:
    import threading
    import webbrowser

    import httpx
    import uvicorn

    parts = urlsplit(page)
    if parts.scheme != "https" and parts.hostname not in ("127.0.0.1", "localhost"):
        raise SystemExit("--page must be an https address")
    inbox = Inbox(root)
    token = inbox.token()
    link = f"{page.split('#')[0]}#helper={token}"
    with socket.socket() as probe:
        busy = probe.connect_ex(("127.0.0.1", PORT)) == 0
    if busy:
        try:
            reply = httpx.get(
                f"http://127.0.0.1:{PORT}/status", headers={"Authorization": f"Bearer {token}"}, timeout=3
            )
            ours = reply.json().get("playbook") == "helper"
        except (httpx.HTTPError, ValueError):
            ours = False
        if not ours:
            raise SystemExit(f"Another program is using port {PORT}. Close it and try again.")
        log.info("The helper is already running.")
        if open_page:
            webbrowser.open(link)
        return
    try:
        provider = pick_provider(settings)
    except ModelError as error:
        raise SystemExit(str(error)) from error
    log.info("The Playbook helper is running. Keep this window open while you use the Playbook in your browser.")
    if not provider:
        log.info("No model was found. Install Claude Code and sign in to use your Claude account.")
    if open_page:
        threading.Timer(1.5, webbrowser.open, [link]).start()
    app = create_app(root, provider, f"{parts.scheme}://{parts.netloc}")
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
