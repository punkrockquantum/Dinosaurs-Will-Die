"""What a data source must provide.

A connector returns finished facts (structured sources), or messages for a model to read
(email and chat). Messages stay in memory: only the facts taken from them are stored.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from importlib.metadata import entry_points
from typing import Any, Protocol

from ..config import Settings
from ..models import AccountInfo, Fact, Source


@dataclass
class Message:
    id: str
    text: str
    sent_on: date
    source: Source


@dataclass
class Pulled:
    facts: list[Fact] = field(default_factory=list)
    messages: list[Message] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


@dataclass
class Context:
    """Everything a connector may need. `graph` signs in on first use."""

    settings: Settings
    graph: Any = None
    upload: bytes = b""
    upload_name: str = ""
    today: date = field(default_factory=date.today)


class Connector(Protocol):
    def pull(self, account: AccountInfo, context: Context) -> Pulled: ...


def load_connector(name: str) -> Connector:
    for entry in entry_points(group="playbook.connectors"):
        if entry.name == name:
            return entry.load()()
    raise LookupError(f"No connector called {name!r} is installed")
