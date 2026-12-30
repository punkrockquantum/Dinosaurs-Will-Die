"""Sense checks run on every fact before a super-user sees it."""

from __future__ import annotations

from datetime import date
from typing import Literal

from .models import AccountInfo, Fact, Flag, Record

# Days after which a fact of this kind is probably out of date.
FRESH_DAYS = {
    "person": 365, "opportunity": 60, "risk": 60, "interaction": 120,
    "commitment": 180, "metric": 90, "profile": 730, "news": 180,
}  # fmt: skip
TRUST = {
    "clari": 4,
    "manual": 3,
    "excel": 3,
    "calendar": 3,
    "outlook": 2,
    "teams": 2,
    "web": 1,
    "copilot": 1,
    "assistant": 1,
}


def is_stale(fact: Fact, today: date) -> bool:
    return fact.observed_on is not None and (today - fact.observed_on).days > FRESH_DAYS[fact.kind]


def matching(fact: Fact, record: Record) -> Fact | None:
    """The approved fact this one would replace. Interactions are events, so they never replace each other."""
    if fact.kind == "interaction":
        return None
    return next((f for f in record.facts if (f.kind, f.key) == (fact.kind, fact.key)), None)


def check_fact(
    fact: Fact, account: AccountInfo, record: Record, today: date, *, about_account: bool = False
) -> list[Flag]:
    """`about_account` is true when the connector already confirmed the source is about this account."""
    flags: list[Flag] = []

    def add(code: str, level: Literal["info", "warn", "block"], message: str) -> None:
        flags.append(Flag(code=code, level=level, message=message))

    if fact.observed_on is None:
        add("no_date", "warn", "The source gives no date, so its age is unknown.")
    elif fact.observed_on > today:
        add("future_date", "block", f"Dated in the future ({fact.observed_on}).")
    elif is_stale(fact, today):
        age = (today - fact.observed_on).days
        add("stale", "warn", f"{age} days old; this kind of information usually lasts {FRESH_DAYS[fact.kind]} days.")

    text = f"{fact.title} {fact.value} {fact.excerpt} {fact.source.label} {fact.source.url}"
    if not about_account and not account.mentioned_in(text):
        add("not_about_account", "warn", f"Nothing in this item mentions {account.name}.")

    current = matching(fact, record)
    if current and current.value.strip().lower() != fact.value.strip().lower():
        older = fact.observed_on and current.observed_on and fact.observed_on < current.observed_on
        weaker = TRUST[fact.source.system] < TRUST[current.source.system]
        if older:
            add("older_than_approved", "block", f'Older than the approved value "{current.value}".')
        elif weaker:
            add(
                "conflict",
                "warn",
                f'Disagrees with "{current.value}" from a stronger source ({current.source.system}).',
            )
        else:
            add("replaces", "info", f'Replaces the approved value "{current.value}".')
    if fact.source.system == "web":
        add("public_source", "info", "Public web information. Open the link before approving.")
    if fact.source.system in ("copilot", "assistant"):
        if fact.source.url:
            add("assistant_source", "info", "Found by an AI assistant. Open the link before approving.")
        else:
            add("assistant_source", "warn", "Found by an AI assistant, which gave no link to check.")
    return flags


def advise(flags: list[Flag]) -> Literal["approve", "review", "reject"]:
    levels = {f.level for f in flags}
    return "reject" if "block" in levels else "review" if "warn" in levels else "approve"
