"""Outlook, Teams chats, calendar and Excel files, read as the signed-in user."""

from __future__ import annotations

import html
import re
from datetime import date, datetime, timedelta
from typing import Any

from ..graph import GraphClient, GraphError
from ..models import AccountInfo, Fact, Source
from .base import Context, Message, Pulled
from .excel import parse_workbook

MAX_MAIL = 40
MAX_CHATS = 30
MAX_TEXT = 6000
MAX_FILES = 5
MAX_FILE_BYTES = 10 * 1024 * 1024


def _day(value: str) -> date:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).date()


def _plain(value: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", value)).split())


def _search_term(account: AccountInfo) -> str:
    # Quotes and backslashes would end the search phrase early.
    return re.sub(r'["\\]', " ", account.name).strip()


class Office365Connector:
    def pull(self, account: AccountInfo, context: Context) -> Pulled:
        graph: GraphClient = context.graph()
        since = context.today - timedelta(days=context.settings.lookback_days)
        result = Pulled()
        parts = {
            "Outlook": lambda: result.messages.extend(self._mail(graph, account, since)),
            "Teams chats": lambda: result.messages.extend(self._chats(graph, account, since)),
            "Calendar": lambda: result.facts.extend(self._calendar(graph, account, since, context.today)),
            "Excel files": lambda: self._files(graph, account, context, result),
        }
        failed = 0
        for name, part in parts.items():
            try:
                part()
            except GraphError as error:
                failed += 1
                reason = "permission was refused" if error.status in (401, 403) else f"error {error.status}"
                result.notes.append(f"{name} could not be read: {reason}")
        if failed == len(parts):
            raise RuntimeError("Office 365 could not be read. " + "; ".join(result.notes))
        return result

    def _mail(self, graph: GraphClient, account: AccountInfo, since: date) -> list[Message]:
        rows = graph.pages(
            "/me/messages",
            limit=MAX_MAIL,
            params={
                "$search": f'"{_search_term(account)}"',
                "$select": "id,subject,from,receivedDateTime,uniqueBody,webLink,sensitivity",
                "$top": "25",
            },
            headers={"Prefer": 'outlook.body-content-type="text"'},
        )
        found = []
        for row in rows:
            sent = _day(row["receivedDateTime"])
            if sent < since or row.get("sensitivity") in ("private", "personal", "confidential"):
                continue
            sender = row.get("from", {}).get("emailAddress", {})
            text = f"Subject: {row.get('subject') or ''}\n{row.get('uniqueBody', {}).get('content', '')}"
            # Search matches loosely, so confirm the message is about this account.
            if not account.mentioned_in(f"{text} {sender.get('address', '')}"):
                continue
            label = f"Email from {sender.get('name') or 'unknown'}: {row.get('subject') or 'no subject'}"[:300]
            source = Source(system="outlook", label=label, url=row.get("webLink", ""))
            found.append(Message(row["id"], text[:MAX_TEXT], sent, source))
        return found

    def _chats(self, graph: GraphClient, account: AccountInfo, since: date) -> list[Message]:
        found = []
        for chat in graph.pages("/me/chats?$top=50", limit=MAX_CHATS):
            rows = graph.pages(
                f"/chats/{chat['id']}/messages",
                limit=50,
                params={
                    "$top": "50",
                    "$orderby": "lastModifiedDateTime desc",
                    "$filter": f"lastModifiedDateTime gt {since.isoformat()}T00:00:00.000Z",
                },
            )
            about_account = account.mentioned_in(chat.get("topic") or "")
            for row in rows:
                text = _plain(row.get("body", {}).get("content", ""))
                if row.get("messageType") != "message" or not text:
                    continue
                if not (about_account or account.mentioned_in(text)):
                    continue
                sender = ((row.get("from") or {}).get("user") or {}).get("displayName") or "unknown"
                url = row.get("webUrl") or chat.get("webUrl") or ""
                source = Source(system="teams", label=f"Teams chat, {sender}"[:300], url=url)
                found.append(Message(row["id"], text[:MAX_TEXT], _day(row["createdDateTime"]), source))
        return found

    def _calendar(self, graph: GraphClient, account: AccountInfo, since: date, today: date) -> list[Fact]:
        rows = graph.pages(
            "/me/calendarView",
            limit=500,
            params={
                "startDateTime": f"{since.isoformat()}T00:00:00Z",
                "endDateTime": f"{today.isoformat()}T23:59:59Z",
                "$select": "id,subject,start,attendees,webLink,sensitivity,isCancelled",
                "$top": "100",
            },
        )
        facts = []
        for row in rows:
            guests: list[dict[str, Any]] = [a.get("emailAddress", {}) for a in row.get("attendees", [])]
            who = " ".join(g.get("address", "") for g in guests)
            if row.get("isCancelled") or row.get("sensitivity") in ("private", "personal", "confidential"):
                continue
            if not account.mentioned_in(f"{row.get('subject') or ''} {who}"):
                continue
            day = _day(row["start"]["dateTime"][:19])
            title = f"Meeting: {row.get('subject') or 'no subject'}"[:200]
            facts.append(
                Fact(
                    kind="interaction",
                    key=f"meeting {day} {title}"[:120],
                    title=title,
                    value=f"{len(guests)} invited",
                    observed_on=day,
                    source=Source(system="calendar", label="Outlook calendar", url=row.get("webLink", "")),
                )
            )
        return facts

    def _files(self, graph: GraphClient, account: AccountInfo, context: Context, result: Pulled) -> None:
        term = _search_term(account).replace("'", "''")
        rows = graph.pages(f"/me/drive/root/search(q='{_quote(term)}')", limit=100)
        books = [r for r in rows if r["name"].lower().endswith(".xlsx") and r.get("size", 0) <= MAX_FILE_BYTES]
        for row in books[:MAX_FILES]:
            drive = row.get("parentReference", {}).get("driveId")
            path = f"/drives/{drive}/items/{row['id']}" if drive else f"/me/drive/items/{row['id']}"
            try:
                parsed = parse_workbook(graph.download(f"{path}/content"), account, row["name"], row.get("webUrl", ""))
            except ValueError as error:
                result.notes.append(f"{row['name']}: {error}")
                continue
            result.facts += parsed.facts
            result.notes += parsed.notes


def _quote(value: str) -> str:
    from urllib.parse import quote

    return quote(value, safe="'")
