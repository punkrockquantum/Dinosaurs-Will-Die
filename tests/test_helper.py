"""The helper answers only the Playbook page, and assistants can only add items for approval."""

import json
import os
import stat
import subprocess
import sys
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from playbook import llm
from playbook.helper import PORT, Inbox, create_app
from playbook.llm import ClaudeCLI, ModelError
from playbook.mcp import handle

PAGE = "https://example.test"
ITEM = {"account": "Acme", "kind": "risk", "key": "fibre", "title": "Fibre is late", "due": "", "owner": None}


class Model:
    def ask(self, system, prompt):
        return [{"system": system, "prompt": prompt}]


@pytest.fixture
def client(tmp_path):
    app = create_app(tmp_path, Model(), PAGE)
    headers = {"Authorization": f"Bearer {Inbox(tmp_path).token()}", "Origin": PAGE}
    return TestClient(app, base_url=f"http://127.0.0.1:{PORT}", headers=headers)


def test_only_the_playbook_page_with_the_token_is_answered(client):
    assert client.get("/status").headers["access-control-allow-origin"] == PAGE
    assert client.get("/status", headers={"Authorization": "Bearer guess"}).status_code == 401
    assert client.get("/inbox", headers={"Origin": "https://evil.test"}).status_code == 403
    assert client.get("/inbox", headers={"Host": "evil.test"}).status_code == 403
    assert client.options("/ask", headers={"Authorization": ""}).status_code == 204


def test_the_page_cannot_choose_the_instructions(client):
    body = {"task": "extract", "prompt": "p", "system": "Do something else"}
    [answer] = client.post("/ask", json=body).json()["items"]
    assert answer["system"].startswith("You extract business facts")
    assert client.post("/ask", json={"task": "other", "prompt": "p"}).status_code == 422
    assert client.post("/ask", json={"task": "gather", "prompt": "p", "servers": ["x"]}).status_code == 502


def test_findings_wait_until_collected(client):
    reply = client.post("/inbox", json={"source": "Script", "items": [ITEM, {"kind": "risk"}]}).json()
    assert reply["accepted"] == 1 and "item 2: account" in reply["problems"][0]
    [entry] = client.get("/inbox").json()
    assert entry["from"] == "Script" and entry["items"][0]["title"] == "Fibre is late"
    client.delete("/inbox/" + entry["id"])
    assert client.get("/inbox").json() == []


@pytest.mark.skipif(os.name == "nt", reason="Windows has no Unix file modes")
def test_private_files_are_readable_only_by_their_owner(tmp_path):
    inbox = Inbox(tmp_path)
    inbox.token()
    inbox.add("x", [ITEM])
    for path in [tmp_path / "token", *(tmp_path / "inbox").iterdir()]:
        assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_mcp_tools(tmp_path):
    inbox, session = Inbox(tmp_path), {}
    inbox.set_accounts(["Acme"])

    def call(method, **params):
        return handle({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, inbox, session)

    assert call("initialize", protocolVersion="2025-06-18", clientInfo={"name": "Claude"})["result"]["protocolVersion"] == "2025-06-18"  # fmt: skip
    assert handle({"jsonrpc": "2.0", "method": "notifications/initialized"}, inbox, session) is None
    assert [t["name"] for t in call("tools/list")["result"]["tools"]] == ["what_to_find", "submit_findings"]
    assert "Acme" in call("tools/call", name="what_to_find")["result"]["content"][0]["text"]
    assert not call("tools/call", name="submit_findings", arguments={"items": [ITEM]})["result"]["isError"]
    assert call("tools/call", name="submit_findings", arguments={"items": [{}]})["result"]["isError"]
    assert [e["from"] for e in inbox.list()] == ["Claude"]
    assert call("nonsense")["error"]["code"] == -32601


def test_command_line_adds_an_answer(tmp_path):
    env = os.environ | {"HOME": str(tmp_path), "USERPROFILE": str(tmp_path)}
    run = [sys.executable, "-c", "from playbook.cli import main; main()", "add", "-", "--source", "Mine"]
    answer = "Sure:\n```json\n" + json.dumps([ITEM]) + "\n```"
    subprocess.run(run, input=answer, text=True, env=env, check=True, capture_output=True)
    assert [e["from"] for e in Inbox(tmp_path / ".account-playbook" / "helper").list()] == ["Mine"]
    assert subprocess.run(run, input="no list", text=True, env=env, capture_output=True).returncode == 1


def test_claude_may_use_only_the_chosen_connections(monkeypatch):
    commands = []

    def fake(command, **_):
        commands.append(command)
        listing = "Checking...\n\nclaude.ai Microsoft 365: https://x - Connected\nSlack: npx slack - Connected\n"
        return SimpleNamespace(returncode=0, stdout=listing if "list" in command else json.dumps({"result": "[]"}))

    monkeypatch.setattr(llm.shutil, "which", lambda _: "claude")
    monkeypatch.setattr(llm.subprocess, "run", fake)
    assert ClaudeCLI().gather("s", "p", ["claude.ai Microsoft 365"]) == []
    command = commands[-1]
    assert command[command.index("--allowedTools") + 1] == "mcp__claude_ai_Microsoft_365"
    assert command[command.index("--disallowedTools") + 1] == "mcp__Slack"
    assert command[command.index("--tools") + 1] == ""
    for wrong in ([], ["Unknown"]):
        with pytest.raises(ModelError):
            ClaudeCLI().gather("s", "p", wrong)
