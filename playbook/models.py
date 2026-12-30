"""Shared data shapes. The browser reads and writes the same JSON."""

from __future__ import annotations

import hashlib
import re
import uuid
from datetime import UTC, date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

FactKind = Literal["person", "opportunity", "risk", "interaction", "commitment", "metric", "profile", "news"]
SourceSystem = Literal["outlook", "teams", "calendar", "excel", "clari", "web", "manual", "copilot", "assistant"]
DateOrNone = date | None  # `date` is also a field name below.
MAX_EXCERPT = 300


def new_id() -> str:
    return uuid.uuid4().hex[:16]


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:60].strip("-")
    if not slug:
        raise ValueError("The account name needs at least one letter or number")
    return slug


class Source(BaseModel):
    system: SourceSystem
    label: str = Field(max_length=300)
    url: str = ""

    @field_validator("url")
    @classmethod
    def _web_links_only(cls, value: str) -> str:
        return value if value.startswith("https://") else ""


class Fact(BaseModel):
    """One needed piece of information, never a whole message."""

    id: str = Field(default_factory=new_id)
    kind: FactKind
    key: str = Field(max_length=120)
    title: str = Field(max_length=200)
    value: str = Field(default="", max_length=500)
    observed_on: date | None = None
    excerpt: str = ""
    source: Source
    sentiment: float | None = Field(default=None, ge=-1, le=1)
    severity: Literal["High", "Medium", "Low"] | None = None
    senior: bool = False
    due: date | None = None
    owner: str = Field(default="", max_length=120)

    @field_validator("excerpt")
    @classmethod
    def _short_excerpt(cls, value: str) -> str:
        text = " ".join(value.split())
        return text if len(text) <= MAX_EXCERPT else text[: MAX_EXCERPT - 3] + "..."

    @field_validator("key")
    @classmethod
    def _normal_key(cls, value: str) -> str:
        return " ".join(value.lower().split())

    def fingerprint(self) -> str:
        raw = "|".join([self.kind, self.key, self.value.strip().lower(), self.source.url or self.source.label])
        return hashlib.sha256(raw.encode()).hexdigest()[:24]


class Finding(BaseModel):
    """What an AI assistant sends in: one fact and where it came from."""

    account: str = Field(min_length=1, max_length=200, description="The customer's name")
    kind: FactKind
    key: str = Field(min_length=1, max_length=120, description="A short stable name for the subject")
    title: str = Field(min_length=1, max_length=200)
    value: str = Field(default="", max_length=500, description="The current state in one short sentence")
    date: DateOrNone = Field(default=None, description="YYYY-MM-DD of the source")
    due: DateOrNone = None
    owner: str = Field(default="", max_length=120)
    severity: Literal["High", "Medium", "Low"] | None = None
    sentiment: float | None = Field(default=None, ge=-1, le=1)
    senior: bool = False
    source: str = Field(default="", max_length=250, description="Title of the email, chat, meeting or file")
    url: str = Field(default="", max_length=2000, description="https link to the source")

    @model_validator(mode="before")
    @classmethod
    def _blanks_are_missing(cls, value: Any) -> Any:
        return {k: v for k, v in value.items() if v is not None and v != ""} if isinstance(value, dict) else value


FieldSection = Literal[
    "opportunity", "discovery", "commercial", "site", "requirement", "person", "task", "decision", "milestone"
]


class FieldFinding(BaseModel):
    """What an AI assistant sends in for the Playbook form: one record's field values and where they came from."""

    account: str = Field(min_length=1, max_length=200, description="The customer's name")
    section: FieldSection
    record: str = Field(default="", max_length=200)
    fields: dict[str, Any] = Field(min_length=1)
    date: DateOrNone = Field(default=None, description="YYYY-MM-DD of the source")
    source: str = Field(default="", max_length=250, description="Title of the email, chat, meeting or file")
    url: str = Field(default="", max_length=2000, description="https link to the source")

    @model_validator(mode="before")
    @classmethod
    def _blanks_are_missing(cls, value: Any) -> Any:
        if not isinstance(value, dict):
            return value
        return {k: v for k, v in value.items() if k == "record" or (v is not None and v != "")}


class Action(BaseModel):
    id: str = Field(default_factory=new_id)
    title: str = Field(max_length=200)
    why: str = Field(max_length=600)
    priority: Literal["High", "Medium", "Low"] = "Medium"
    owner: str = ""
    due: date | None = None
    status: Literal["Not Started", "In Progress", "Done"] = "Not Started"
    outcome: str = ""
    evidence: list[str] = Field(default_factory=list)
    baseline_score: int | None = None
    result_score: int | None = None
    done_on: date | None = None


class Flag(BaseModel):
    code: str
    level: Literal["info", "warn", "block"]
    message: str


class Proposal(BaseModel):
    id: str = Field(default_factory=new_id)
    account: str
    type: Literal["fact", "action", "action_update", "playbook", "link", "fields"]
    payload: dict[str, Any]
    flags: list[Flag] = Field(default_factory=list)
    advice: Literal["approve", "review", "reject"] = "review"
    fingerprint: str = ""
    submitted_at: str = Field(default_factory=now_iso)


class AccountInfo(BaseModel):
    slug: str
    name: str
    aliases: list[str] = Field(default_factory=list)
    domains: list[str] = Field(default_factory=list)
    clari_opportunities: list[str] = Field(default_factory=list)

    def mentioned_in(self, text: str) -> bool:
        """Whole-word match, so an account called 'Arc' does not match 'March'."""
        for name in [self.name, *self.aliases, *self.domains]:
            if name.strip() and re.search(rf"(?<!\w){re.escape(name.strip())}(?!\w)", text, re.IGNORECASE):
                return True
        return False


class Record(BaseModel):
    """Everything super-users have approved for one account."""

    account: AccountInfo
    facts: list[Fact] = Field(default_factory=list)
    actions: list[Action] = Field(default_factory=list)
    links: list[dict[str, Any]] = Field(default_factory=list)
    # Approved values for the Playbook form, laid over `playbook` when the account is opened there.
    fields: list[dict[str, Any]] = Field(default_factory=list)
    playbook: dict[str, Any] | None = None
    history: list[dict[str, Any]] = Field(default_factory=list)
    audit: list[dict[str, Any]] = Field(default_factory=list)


class Request(BaseModel):
    """A job the browser asks the worker to run."""

    id: str = Field(default_factory=new_id)
    account: str
    type: Literal["office365", "clari", "excel", "research", "actions", "plan_pptx", "plan_docx"]
    upload: str = ""
    status: Literal["queued", "running", "done", "failed"] = "queued"
    message: str = ""
    result: str = ""
    submitted_at: str = Field(default_factory=now_iso)
    started_at: str = ""
