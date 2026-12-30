"""Relationship heat score.

The same formula is in web/connected.js so the dashboard works without a server;
tests/test_scoring.py runs both and fails if they ever differ.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date

from .models import Record

WEIGHTS = {"engagement": 25, "sentiment": 20, "stakeholders": 20, "commercial": 15, "risk": 10, "delivery": 10}
MIN_COVERAGE = 50


@dataclass(frozen=True)
class Score:
    value: int | None
    coverage: int
    band: str
    parts: dict[str, int | None]


def _clamp(value: float) -> int:
    return math.floor(max(0.0, min(100.0, value)) + 0.5)


def score(record: Record, today: date) -> Score:
    def recent(kind: str | None, days: int) -> list:
        return [
            f for f in record.facts
            if (kind is None or f.kind == kind) and f.observed_on and 0 <= (today - f.observed_on).days <= days
        ]  # fmt: skip

    parts: dict[str, int | None] = dict.fromkeys(WEIGHTS)

    meetings = recent("interaction", 100000)
    if meetings:
        latest = min((today - f.observed_on).days for f in meetings)
        freshness = max(0.0, min(100.0, 100 * (120 - latest) / 106))
        parts["engagement"] = _clamp((freshness + min(100, 20 * len(recent("interaction", 90)))) / 2)

    moods = [f.sentiment for f in recent(None, 180) if f.sentiment is not None]
    if moods:
        parts["sentiment"] = _clamp((sum(moods) / len(moods) + 1) * 50)

    people = [f for f in record.facts if f.kind == "person"]
    if people:
        parts["stakeholders"] = _clamp(15 * len(people) + 20 * sum(f.senior for f in people))

    deals = recent("opportunity", 180)
    if deals:
        parts["commercial"] = _clamp(40 + 20 * len(deals))

    risks = [f for f in record.facts if f.kind == "risk"]
    if risks:
        cost = {"High": 60, "Medium": 40, "Low": 20}
        parts["risk"] = _clamp(100 - sum(cost[f.severity or "Medium"] for f in risks))

    done = sum(a.status == "Done" for a in record.actions)
    late = sum(a.status != "Done" and a.due is not None and a.due < today for a in record.actions)
    if done + late:
        parts["delivery"] = _clamp(100 * done / (done + late))

    known = {k: v for k, v in parts.items() if v is not None}
    coverage = sum(WEIGHTS[k] for k in known)
    if coverage < MIN_COVERAGE:
        return Score(None, coverage, "Not enough data", parts)
    value = _clamp(sum(WEIGHTS[k] * v for k, v in known.items()) / coverage)
    band = "Strong" if value >= 75 else "Healthy" if value >= 55 else "Needs attention" if value >= 35 else "At risk"
    return Score(value, coverage, band, parts)
