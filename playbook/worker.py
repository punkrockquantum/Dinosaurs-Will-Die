"""Runs the jobs people start from the dashboard.

It adds to `proposals` and `documents` and never writes to `approved`: only a super-user's
decision in the dashboard does that.
"""

from __future__ import annotations

import hashlib
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any

from . import documents
from .actions import recommend
from .checks import advise, check_fact
from .config import Settings
from .connectors.base import Context, Pulled, load_connector
from .extract import facts_by_keyword, facts_from_messages, facts_from_web
from .llm import Provider, get_provider
from .models import Fact, Proposal, Record, Request, new_id, now_iso
from .store import Conflict, NotFound, Store, read_json, to_json

log = logging.getLogger(__name__)
SHARED_JOBS = {"research", "actions", "plan_pptx", "plan_docx", "clari", "excel"}


@dataclass
class Services:
    settings: Settings
    graph: Callable[[], Any] | None = None
    provider: Callable[[], Provider | None] | None = None
    connector: Callable[[str], Any] = load_connector
    today: Callable[[], date] = date.today
    research: Callable[[Record, date], list[Fact]] | None = None
    notes: list[str] = field(default_factory=list)

    def model(self) -> Provider | None:
        return self.provider() if self.provider else get_provider(self.settings)


def _load(store: Store, slug: str) -> Record:
    try:
        raw, _ = read_json(store, f"approved/{slug}.json")
    except NotFound as error:
        raise RuntimeError("This account does not exist") from error
    return Record.model_validate(raw)


def _known_fingerprints(store: Store, record: Record) -> set[str]:
    """Already approved, already rejected, or already waiting."""
    known = {f.fingerprint() for f in record.facts}
    known |= {str(entry["fingerprint"]) for entry in record.audit if entry.get("fingerprint")}
    for item in store.list("proposals"):
        if item.path.startswith(f"proposals/{record.account.slug}--"):
            try:
                known.add(read_json(store, item.path)[0].get("fingerprint", ""))
            except NotFound:
                continue
    return known


def _save(store: Store, proposal: Proposal) -> None:
    store.write(f"proposals/{proposal.account}--{proposal.id}.json", to_json(proposal.model_dump(mode="json")))


def propose_facts(
    store: Store, record: Record, facts: list[Fact], today: date, *, about_account: bool
) -> tuple[int, int]:
    """Returns how many were queued and how many were already known."""
    known = _known_fingerprints(store, record)
    queued = 0
    for fact in facts:
        mark = fact.fingerprint()
        if mark in known:
            continue
        known.add(mark)
        flags = check_fact(fact, record.account, record, today, about_account=about_account)
        _save(
            store,
            Proposal(
                account=record.account.slug, type="fact", payload=fact.model_dump(mode="json"),
                flags=flags, advice=advise(flags), fingerprint=mark,
            ),
        )  # fmt: skip
        queued += 1
    return queued, len(facts) - queued


def _pull(store: Store, request: Request, record: Record, services: Services) -> str:
    context = Context(settings=services.settings, graph=services.graph, today=services.today())
    if request.type == "excel":
        if not request.upload.startswith("uploads/"):
            raise RuntimeError("Choose a workbook to import")
        context.upload = store.read(request.upload)[0]
    try:
        pulled: Pulled = services.connector(request.type).pull(record.account, context)
    finally:
        if request.type == "excel":
            store.delete(request.upload)
    notes = list(pulled.notes)
    facts = list(pulled.facts)
    if pulled.messages:
        provider = services.model()
        if provider:
            found, dropped = facts_from_messages(provider, record.account, pulled.messages)
            if dropped:
                notes.append(f"Discarded {dropped} model suggestions the messages did not support")
        else:
            found = facts_by_keyword(pulled.messages)
            notes.append("No AI model is connected, so messages were only searched for key phrases")
        facts += found
    queued, known = propose_facts(store, record, facts, services.today(), about_account=True)
    summary = f"{queued} new items sent for approval"
    if known:
        summary += f", {known} already known"
    return ". ".join([summary, *notes])


def _research(store: Store, record: Record, services: Services) -> str:
    today = services.today()
    provider = services.model()
    notes = []
    if provider:
        facts, dropped, verified = facts_from_web(provider, record.account, today)
        if dropped:
            notes.append(f"Discarded {dropped} findings without a page from the search")
        if not verified:
            notes.append("This model does not report which pages it opened, so check each link")
    elif services.research:
        facts = services.research(record, today)
        notes.append("Sample findings; connect a model for a real web search")
    else:
        raise RuntimeError("Web research needs an AI model. Set PLAYBOOK_PROVIDER to claude-cli or anthropic")
    queued, known = propose_facts(store, record, facts, today, about_account=False)
    return ". ".join(
        [f"{queued} public findings sent for approval" + (f", {known} already known" if known else ""), *notes]
    )


def _suggest(store: Store, record: Record, services: Services) -> str:
    known = _known_fingerprints(store, record)
    queued = 0
    for action in recommend(record, services.today(), services.model()):
        mark = hashlib.sha256(f"action|{action.title.lower()}".encode()).hexdigest()[:24]
        if mark in known:
            continue
        _save(
            store,
            Proposal(
                account=record.account.slug, type="action", payload=action.model_dump(mode="json"),
                advice="review", fingerprint=mark,
            ),
        )  # fmt: skip
        queued += 1
    return f"{queued} recommended actions sent for approval"


def run_request(store: Store, request: Request, services: Services) -> tuple[str, str]:
    """Returns a message for the user and the path of any generated file."""
    record = _load(store, request.account)
    match request.type:
        case "research":
            return _research(store, record, services), ""
        case "actions":
            return _suggest(store, record, services), ""
        case "plan_pptx" | "plan_docx":
            kind = request.type.removeprefix("plan_")
            build = documents.build_pptx if kind == "pptx" else documents.build_docx
            path = f"documents/{record.account.slug}-plan-{services.today().isoformat()}-{new_id()[:6]}.{kind}"
            store.write(path, build(record, services.today()))
            return "Account plan ready", path
        case _:
            return _pull(store, request, record, services), ""


def run_pending(store: Store, user: str, services: Services, *, shared: bool = False) -> int:
    """Personal jobs only ever run for the person who asked: they read that person's mailbox."""
    handled = 0
    for item in store.list("requests"):
        try:
            raw, item = read_json(store, item.path)
            request = Request.model_validate(raw)
        except (NotFound, ValueError):
            continue
        age = datetime.now(UTC) - datetime.fromisoformat(request.submitted_at.replace("Z", "+00:00"))
        mine = item.author == user.lower()
        if request.status in ("done", "failed"):
            if mine and age > timedelta(days=1):
                store.delete(item.path)
            continue
        if request.status != "queued" or not (mine or (shared and request.type in SHARED_JOBS)):
            continue
        request.status, request.started_at = "running", now_iso()
        try:
            store.write(item.path, to_json(request.model_dump(mode="json")), item.etag)
        except Conflict:
            continue  # another worker took it
        try:
            request.message, request.result = run_request(store, request, services)
            request.status = "done"
        except Exception as error:  # one bad job must not stop the queue
            log.error("Job %s (%s) failed: %s", request.id, request.type, type(error).__name__)
            known = isinstance(error, RuntimeError | ValueError | LookupError) or type(error).__name__ == "ModelError"
            request.status, request.message = (
                "failed",
                str(error)[:400] if known else "Something went wrong; see the worker log",
            )
        store.overwrite(item.path, to_json(request.model_dump(mode="json")))
        handled += 1
    return handled
