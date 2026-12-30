"""Excel reports. Finds the header row and accepts common column names."""

from __future__ import annotations

import io
import re
import zipfile
from datetime import date, datetime
from typing import Any

from openpyxl import load_workbook

from ..models import AccountInfo, Fact, Source
from .base import Context, Pulled

MAX_ROWS = 5000
MAX_UNPACKED = 100 * 1024 * 1024
COLUMNS = {
    "account": ("account", "account name", "customer", "customer name", "company"),
    "type": ("type", "record type", "category"),
    "title": ("title", "opportunity name", "opportunity", "name", "contact name", "risk", "item"),
    "value": ("value", "amount", "stage", "role", "job title", "status", "description", "notes", "details"),
    "date": ("as of", "as of date", "date", "last modified", "last modified date", "last updated", "updated"),
    "due": ("due", "due date", "close date", "renewal date", "expected close"),
    "owner": ("owner", "opportunity owner", "account owner"),
    "severity": ("severity", "impact"),
}
TYPES = {
    "contact": "person", "person": "person", "stakeholder": "person", "opportunity": "opportunity",
    "deal": "opportunity", "risk": "risk", "issue": "risk", "meeting": "interaction", "call": "interaction",
    "interaction": "interaction", "commitment": "commitment", "renewal": "commitment", "metric": "metric",
    "kpi": "metric", "profile": "profile", "news": "news",
}  # fmt: skip
SENIOR = re.compile(r"\b(chief|c[efiot]o|president|vp|svp|evp|vice president|head of|director|founder)\b", re.I)


def _clean(value: Any) -> str:
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, datetime):
        value = value.date()
    return " ".join(str(value).split()) if value is not None else ""


def _date(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    # Only the unambiguous text format: 03/04/2026 means different days in the UK and the US.
    try:
        return date.fromisoformat(_clean(value)[:10])
    except ValueError:
        return None


def _headers(row: tuple[Any, ...]) -> dict[str, list[int]]:
    names = [_clean(c).lower() for c in row]
    return {
        field: hits
        for field, options in COLUMNS.items()
        if (hits := [names.index(option) for option in options if option in names])
    }


def _default_kind(row: tuple[Any, ...]) -> str:
    names = {_clean(c).lower() for c in row}
    if names & {"opportunity", "opportunity name"}:
        return "opportunity"
    if "contact name" in names:
        return "person"
    return "risk" if "risk" in names else "metric"


def parse_workbook(data: bytes, account: AccountInfo, name: str, url: str = "") -> Pulled:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(entry.file_size for entry in archive.infolist()) > MAX_UNPACKED:
                raise ValueError("the workbook is too large when unpacked")
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except ValueError:
        raise
    except Exception as error:
        raise ValueError("this is not a readable .xlsx workbook") from error

    result = Pulled()
    other_accounts = unclear_dates = 0
    recognised = False
    for sheet in book.worksheets:
        columns: dict[str, list[int]] = {}
        default = "metric"
        for number, row in enumerate(sheet.iter_rows(values_only=True, max_row=MAX_ROWS), start=1):
            if not columns:
                found = _headers(row) if number <= 15 else {}
                if "title" in found and len(found) >= 2:
                    columns, default, recognised = found, _default_kind(row), True
                continue

            def cell(field: str, row: tuple[Any, ...] = row, columns: dict[str, list[int]] = columns) -> Any:
                return next((row[i] for i in columns.get(field, []) if i < len(row) and row[i] is not None), None)

            title = _clean(cell("title"))
            if not title:
                continue
            if "account" in columns and not account.mentioned_in(_clean(cell("account"))):
                other_accounts += 1
                continue
            observed = _date(cell("date"))
            if cell("date") is not None and observed is None:
                unclear_dates += 1
            kind = TYPES.get(_clean(cell("type")).lower(), default)
            values = [_clean(row[i]) for i in columns.get("value", []) if i < len(row)]
            value = " · ".join(v for v in values if v)[:500]
            severity = _clean(cell("severity")).title()
            result.facts.append(
                Fact(
                    kind=kind,
                    key=title[:120],
                    title=title[:200],
                    value=value,
                    observed_on=observed,
                    due=_date(cell("due")),
                    owner=_clean(cell("owner"))[:120],
                    severity=severity if severity in ("High", "Medium", "Low") else None,
                    senior=kind == "person" and bool(SENIOR.search(value)),
                    source=Source(system="excel", label=f"{name}, {sheet.title} row {number}"[:300], url=url),
                )
            )
    if not recognised:
        raise ValueError("no header row found; it needs a Name or Title column and at least one other known column")
    if other_accounts:
        result.notes.append(f"{name}: skipped {other_accounts} rows about other accounts")
    if unclear_dates:
        result.notes.append(f"{name}: {unclear_dates} dates were unclear; use real Excel dates or YYYY-MM-DD")
    return result


class ExcelConnector:
    def pull(self, account: AccountInfo, context: Context) -> Pulled:
        return parse_workbook(context.upload, account, context.upload_name or "Uploaded workbook")
