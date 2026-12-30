"""File storage with one interface: a local folder for building, SharePoint for real use.

Layout, identical in both:
  approved/<account>.json           approved record; only super-users may write
  proposals/<account>--<id>.json    waiting for approval
  requests/<id>.json                jobs for the worker
  uploads/<id>.xlsx                 deleted once imported
  documents/<account>-*.pptx|docx   generated plans
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import quote

from .graph import GraphClient, GraphError

FOLDERS = ("approved", "proposals", "requests", "uploads", "documents")
_PATH = re.compile(rf"({'|'.join(FOLDERS)})/[a-z0-9][a-z0-9-]{{0,120}}\.(json|xlsx|pptx|docx)")
MAX_FILE_BYTES = 10 * 1024 * 1024


class Conflict(Exception):
    """The file changed, or already exists, since it was read."""


class NotFound(Exception):
    pass


@dataclass(frozen=True)
class Item:
    path: str
    etag: str
    # Whoever wrote the current version. Using the creator instead would let someone edit
    # another person's queued job and have it run against that person's mailbox.
    author: str


def check_path(path: str) -> str:
    if not _PATH.fullmatch(path):
        raise ValueError(f"Not a valid playbook path: {path!r}")
    return path


class Store(Protocol):
    def list(self, folder: str) -> list[Item]: ...
    def read(self, path: str) -> tuple[bytes, Item]: ...
    def write(self, path: str, data: bytes, etag: str | None = None) -> None:
        """Replace the version `etag`, or create a new file when `etag` is None."""

    def overwrite(self, path: str, data: bytes) -> None: ...
    def delete(self, path: str) -> None: ...


def read_json(store: Store, path: str) -> tuple[dict[str, Any], Item]:
    data, item = store.read(path)
    return json.loads(data), item


def to_json(value: Any) -> bytes:
    return json.dumps(value, indent=1, ensure_ascii=False).encode()


class LocalStore:
    def __init__(self, root: Path, user: str, _lock: threading.RLock | None = None):
        self.root = root
        self.user = user
        self._lock = _lock or threading.RLock()

    def as_user(self, user: str) -> LocalStore:
        return LocalStore(self.root, user, self._lock)

    def _authors(self) -> dict[str, str]:
        path = self.root / "authors.json"
        return json.loads(path.read_text("utf-8")) if path.exists() else {}

    def _put(self, path: Path, data: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_name(path.name + ".tmp")
        temp.write_bytes(data)
        temp.replace(path)

    def _item(self, path: str, data: bytes, authors: dict[str, str]) -> Item:
        return Item(path, hashlib.sha256(data).hexdigest(), authors.get(path, "unknown"))

    def list(self, folder: str) -> list[Item]:
        if folder not in FOLDERS:
            raise ValueError("Unknown folder")
        with self._lock:
            authors = self._authors()
            files = sorted((self.root / folder).glob("*")) if (self.root / folder).exists() else []
            return [
                self._item(f"{folder}/{f.name}", f.read_bytes(), authors)
                for f in files
                if _PATH.fullmatch(f"{folder}/{f.name}")
            ]

    def read(self, path: str) -> tuple[bytes, Item]:
        file = self.root / check_path(path)
        with self._lock:
            if not file.exists():
                raise NotFound(path)
            data = file.read_bytes()
            return data, self._item(path, data, self._authors())

    def write(self, path: str, data: bytes, etag: str | None = None) -> None:
        file = self.root / check_path(path)
        with self._lock:
            current = hashlib.sha256(file.read_bytes()).hexdigest() if file.exists() else None
            if current != etag:
                raise Conflict(path)
            self._put(file, data)
            self._put(self.root / "authors.json", to_json({**self._authors(), path: self.user}))

    def overwrite(self, path: str, data: bytes) -> None:
        with self._lock:
            file = self.root / check_path(path)
            self.write(path, data, hashlib.sha256(file.read_bytes()).hexdigest() if file.exists() else None)

    def delete(self, path: str) -> None:
        with self._lock:
            (self.root / check_path(path)).unlink(missing_ok=True)
            authors = self._authors()
            if authors.pop(path, None):
                self._put(self.root / "authors.json", to_json(authors))


class SharePointStore:
    """A SharePoint document library. SharePoint's own permissions decide who may write where."""

    def __init__(self, graph: GraphClient, site_host: str, site_path: str, library: str):
        self.graph = graph
        site = graph.get(f"/sites/{site_host}:{quote(site_path)}")
        drives = graph.pages(f"/sites/{site['id']}/drives?$select=id,name")
        match = [d["id"] for d in drives if d["name"] == library]
        if not match:
            raise SystemExit(f"The SharePoint site has no document library called {library!r}")
        self.base = f"/drives/{match[0]}/root:"

    @staticmethod
    def _item(path: str, raw: dict[str, Any]) -> Item:
        user = raw.get("lastModifiedBy", {}).get("user", {})
        return Item(path, raw.get("eTag", ""), (user.get("email") or user.get("displayName") or "unknown").lower())

    def list(self, folder: str) -> list[Item]:
        if folder not in FOLDERS:
            raise ValueError("Unknown folder")
        try:
            rows = list(self.graph.pages(f"{self.base}/{folder}:/children?$select=name,eTag,lastModifiedBy&$top=200"))
        except GraphError as error:
            if error.status == 404:
                return []
            raise
        return [self._item(f"{folder}/{r['name']}", r) for r in rows if _PATH.fullmatch(f"{folder}/{r['name']}")]

    def read(self, path: str) -> tuple[bytes, Item]:
        url = f"{self.base}/{check_path(path)}"
        try:
            # Metadata first: if the file changes in between, the older eTag makes a later write fail safely.
            item = self._item(path, self.graph.get(url))
            return self.graph.download(f"{url}:/content"), item
        except GraphError as error:
            if error.status == 404:
                raise NotFound(path) from error
            raise

    def _put(self, path: str, data: bytes, query: str, headers: dict[str, str]) -> None:
        try:
            self.graph.request("PUT", f"{self.base}/{check_path(path)}:/content{query}", content=data, headers=headers)
        except GraphError as error:
            if error.status in (409, 412):
                raise Conflict(path) from error
            raise

    def write(self, path: str, data: bytes, etag: str | None = None) -> None:
        if etag is None:
            self._put(path, data, "?@microsoft.graph.conflictBehavior=fail", {})
        else:
            self._put(path, data, "", {"If-Match": etag})

    def overwrite(self, path: str, data: bytes) -> None:
        self._put(path, data, "?@microsoft.graph.conflictBehavior=replace", {})

    def delete(self, path: str) -> None:
        try:
            self.graph.request("DELETE", f"{self.base}/{check_path(path)}")
        except GraphError as error:
            if error.status != 404:
                raise
