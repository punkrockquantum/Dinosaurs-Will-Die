"""Local demo server. It stands in for SharePoint and single sign-on while you build,
applies the same roles, and only answers this computer."""

import secrets
import threading
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel, TypeAdapter, ValidationError

from . import demo
from .config import Settings
from .models import Proposal, Record
from .models import Request as Job
from .site import ASSETS, WEB, playbook_page
from .store import MAX_FILE_BYTES, Conflict, LocalStore, NotFound
from .worker import Services, run_pending

ROLES = {"viewer": "Viewer", "contributor": "Contributor", "superuser": "SuperUser"}
# Which roles may write in each folder. SharePoint folder permissions must match (docs/SETUP.md).
WRITERS = {"approved": {"SuperUser"}, "documents": set()}
COOKIE = "playbook_demo"


class Login(BaseModel):
    role: str


def create_app(data: Path, settings: Settings, port: int, start_worker: bool = True) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    root = LocalStore(data, "sample data")
    services = Services(settings=settings, connector=demo.connector, research=demo.research)
    demo.seed(root, services.today())
    sessions: dict[str, dict[str, str]] = {}
    wake = threading.Event()
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    def work() -> None:
        while True:
            wake.wait()
            wake.clear()
            run_pending(root, "", services, shared=True)
            for role in ROLES:
                user = f"{role}@demo.example"
                run_pending(root.as_user(user), user, services)

    app.state.run_jobs = wake.set
    if start_worker:
        threading.Thread(target=work, daemon=True).start()

    @app.middleware("http")
    async def same_site_only(request: Request, call_next):
        # The Host check stops other websites reaching this server through a rebound domain name.
        if request.headers.get("host") not in hosts:
            return JSONResponse({"detail": "Unknown host"}, 403)
        site = request.headers.get("sec-fetch-site")
        if request.method != "GET" and site not in (None, "same-origin", "none"):
            return JSONResponse({"detail": "Cross-site request refused"}, 403)
        if int(request.headers.get("content-length") or 0) > MAX_FILE_BYTES:
            return JSONResponse({"detail": "The file is larger than 10 MB"}, 413)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Cache-Control"] = "no-store"
        return response

    def signed_in(request: Request) -> dict[str, str]:
        user = sessions.get(request.cookies.get(COOKIE, ""))
        if not user:
            raise HTTPException(401, "Sign in first")
        return user

    User = Annotated[dict[str, str], Depends(signed_in)]

    @app.get("/")
    def page() -> HTMLResponse:
        return HTMLResponse(playbook_page())

    @app.get("/connected/config.json")
    def config() -> dict[str, str]:
        return {"mode": "demo"}

    @app.get("/connected/{name:path}")
    def asset(name: str) -> FileResponse:
        if name not in ASSETS:
            raise HTTPException(404)
        return FileResponse(WEB / name)

    @app.post("/api/login")
    def login(body: Login, response: Response) -> dict[str, str]:
        if body.role not in ROLES:
            raise HTTPException(400, "Unknown role")
        token = secrets.token_urlsafe(32)
        sessions[token] = {"name": f"{body.role}@demo.example", "role": ROLES[body.role]}
        response.set_cookie(COOKIE, token, httponly=True, samesite="strict")
        return sessions[token]

    @app.post("/api/logout")
    def logout(request: Request, response: Response) -> dict[str, bool]:
        sessions.pop(request.cookies.get(COOKIE, ""), None)
        response.delete_cookie(COOKIE)
        return {"ok": True}

    @app.get("/api/me")
    def me(user: User) -> dict[str, str]:
        return user

    @app.get("/api/list/{folder}")
    def list_folder(folder: str, user: User) -> list[dict[str, str]]:
        try:
            return [vars(item) for item in root.list(folder)]
        except ValueError as error:
            raise HTTPException(404) from error

    @app.get("/api/files/{path:path}")
    def read(path: str, user: User) -> Response:
        try:
            content, item = root.read(path)
        except (NotFound, ValueError) as error:
            raise HTTPException(404) from error
        headers = {"ETag": item.etag, "X-Author": item.author}
        if not path.endswith(".json"):
            headers["Content-Disposition"] = f'attachment; filename="{path.split("/")[-1]}"'
        return Response(
            content,
            media_type="application/json" if path.endswith(".json") else "application/octet-stream",
            headers=headers,
        )

    def may_write(path: str, user: dict[str, str]) -> None:
        if user["role"] not in WRITERS.get(path.split("/")[0], {"Contributor", "SuperUser"}):
            raise HTTPException(403, "Your role cannot change this")

    @app.put("/api/files/{path:path}")
    async def write(path: str, request: Request, user: User) -> dict[str, bool]:
        may_write(path, user)
        body = await request.body()
        if len(body) > MAX_FILE_BYTES:
            raise HTTPException(413, "The file is larger than 10 MB")
        shapes = {"approved": Record, "proposals": Proposal, "requests": Job}
        try:
            if shape := shapes.get(path.split("/")[0]):
                TypeAdapter(shape).validate_json(body)
            root.as_user(user["name"]).write(path, body, request.headers.get("if-match"))
        except ValidationError as error:
            raise HTTPException(422, "The data is not in the expected format") from error
        except ValueError as error:
            raise HTTPException(400, "Unknown path") from error
        except Conflict as error:
            raise HTTPException(409, "Someone else changed this; reload and try again") from error
        if path.startswith("requests/"):
            app.state.run_jobs()
        return {"ok": True}

    @app.delete("/api/files/{path:path}")
    def delete(path: str, user: User) -> dict[str, bool]:
        may_write(path, user)
        if user["role"] != "SuperUser":
            raise HTTPException(403, "Only super-users can remove items")
        try:
            root.delete(path)
        except ValueError as error:
            raise HTTPException(400, "Unknown path") from error
        return {"ok": True}

    return app
