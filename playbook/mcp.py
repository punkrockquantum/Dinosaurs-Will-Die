"""An MCP server over standard input and output, for Claude Desktop, Claude Code and other assistants.

It lets an assistant ask what to look for and hand over what it found. It cannot read approved data
or change anything: findings wait in the helper's inbox, then for a super-user's approval."""

from __future__ import annotations

import json
import sys
from importlib.metadata import version
from pathlib import Path
from typing import Any

from .extract import context_prompt
from .helper import MAX_ITEMS, Inbox
from .models import Finding

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")


def _tools() -> list[dict[str, Any]]:
    item = Finding.model_json_schema()
    return [
        {
            "name": "what_to_find",
            "description": "Read this first. Says which customer accounts and facts the account Playbook needs.",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": True},
        },
        {
            "name": "submit_findings",
            "description": "Send facts about customer accounts to the Playbook, where a person approves each one.",
            "inputSchema": {
                "type": "object",
                "properties": {"items": {"type": "array", "maxItems": MAX_ITEMS, "items": item}},
                "required": ["items"],
            },
            "annotations": {"readOnlyHint": False, "destructiveHint": False},
        },
    ]


def _call(inbox: Inbox, params: dict[str, Any], client: str) -> dict[str, Any]:
    name, arguments = params.get("name"), params.get("arguments") or {}
    failed = False
    if name == "what_to_find":
        text = (
            context_prompt(inbox.accounts())
            + "\n\nSend the objects with submit_findings instead of replying with them."
        )
    elif name == "submit_findings" and isinstance(arguments.get("items"), list):
        try:
            kept, problems = inbox.add(client, arguments["items"])
            text = "\n".join([f"{kept} accepted. They now wait for approval in the Playbook.", *problems])
            failed = not kept
        except ValueError as error:
            text, failed = str(error), True
    else:
        text, failed = "Unknown tool, or the items list is missing", True
    return {"content": [{"type": "text", "text": text}], "isError": failed}


def handle(message: Any, inbox: Inbox, session: dict[str, str]) -> dict[str, Any] | None:
    """Answers one message. Notifications get no answer."""
    if not isinstance(message, dict) or "id" not in message or "method" not in message:
        return None
    params = message.get("params") or {}
    answer: dict[str, Any] = {"jsonrpc": "2.0", "id": message["id"]}
    match message["method"]:
        case "initialize":
            session["client"] = str((params.get("clientInfo") or {}).get("name") or "AI assistant")
            asked = params.get("protocolVersion")
            answer["result"] = {
                "protocolVersion": asked if asked in VERSIONS else VERSIONS[0],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "account-playbook", "version": version("account-playbook")},
            }
        case "ping":
            answer["result"] = {}
        case "tools/list":
            answer["result"] = {"tools": _tools()}
        case "tools/call":
            answer["result"] = _call(inbox, params, session.get("client", "AI assistant"))
        case _:
            answer["error"] = {"code": -32601, "message": "Method not found"}
    return answer


def serve(root: Path) -> None:
    inbox, session = Inbox(root), {}
    for line in sys.stdin.buffer:
        try:
            reply = handle(json.loads(line), inbox, session)
        except ValueError:
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Not valid JSON"}}
        if reply:
            sys.stdout.buffer.write(json.dumps(reply).encode() + b"\n")
            sys.stdout.buffer.flush()
