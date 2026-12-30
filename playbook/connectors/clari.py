"""Clari opportunities, looked up by the opportunity IDs recorded on the account."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any

import httpx

from ..models import AccountInfo, Fact, Source
from .base import Context, Pulled

URL = "https://api.clari.com/v4/opportunity"


def _text(value: Any) -> str:
    if isinstance(value, dict):
        value = value.get("name") or value.get("label") or value.get("value") or ""
    return "" if isinstance(value, list | dict) or value is None else " ".join(str(value).split())


def _due(value: Any) -> date | None:
    try:
        if isinstance(value, int | float):
            return datetime.fromtimestamp(value / 1000, UTC).date()
        return date.fromisoformat(_text(value)[:10])
    except (ValueError, OverflowError, OSError):
        return None


class ClariConnector:
    def __init__(self, client: httpx.Client | None = None):
        self._client = client or httpx.Client(timeout=30)

    def pull(self, account: AccountInfo, context: Context) -> Pulled:
        if not context.settings.clari_key:
            raise RuntimeError("Set CLARI_API_KEY to read from Clari")
        if not account.clari_opportunities:
            raise RuntimeError("Add this account's Clari opportunity IDs first")
        response = self._client.get(
            URL,
            headers={"apikey": context.settings.clari_key},
            params=[("oppId", item) for item in account.clari_opportunities[:100]],
        )
        if response.status_code >= 400:
            raise RuntimeError(f"Clari returned error {response.status_code}")
        result = Pulled()
        for row in response.json():
            # Field IDs look like "opportunity.amount"; the last part is the CRM field name.
            fields = {str(f.get("id", "")).split(".")[-1].lower(): f.get("value") for f in row.get("fields", [])}
            name = _text(fields.get("name")) or row["id"]
            stage = _text(fields.get("stagename") or fields.get("stage"))
            amount = _text(fields.get("amount"))
            score = row.get("crmScore") or {}
            parts = [
                stage,
                f"amount {amount}" if amount else "",
                f"CRM score {score['score']}" if "score" in score else "",
            ]
            result.facts.append(
                Fact(
                    kind="opportunity",
                    key=f"clari {row['id']}",
                    title=name[:200],
                    value=" · ".join(p for p in parts if p)[:500],
                    observed_on=context.today,
                    due=_due(fields.get("closedate")),
                    owner=_text(fields.get("owner"))[:120],
                    source=Source(system="clari", label=f"Clari opportunity {row['id']}"),
                )
            )
        missing = len(account.clari_opportunities) - len(result.facts)
        if missing > 0:
            result.notes.append(f"Clari did not return {missing} of the requested opportunities")
        return result
