"""Tests for `playbook pull` (Claude Enterprise CLI) and Playbook field items in the inbox."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from playbook import cli as playbook_cli
from playbook.helper import Inbox
from playbook.llm import ClaudeCLI, ModelError
from playbook.pull import pull_with_claude

FACT_ITEM = {
    "account": "Acme Labs",
    "kind": "risk",
    "key": "power delay",
    "title": "Power delivery may slip",
    "value": "Utility upgrade pushed back by 3 weeks",
    "date": "2026-06-01",
    "source": "Weekly call",
    "url": "https://example.com/call",
}

FIELD_ITEM = {
    "account": "Acme Labs",
    "section": "site",
    "record": "FRA01",
    "fields": {"city": "Frankfurt", "load": 1200, "racks": 40},
    "date": "2026-06-01",
    "source": "Requirements doc",
    "url": "https://example.com/req",
}

OPPORTUNITY_ITEM = {
    "account": "Acme Labs",
    "section": "opportunity",
    "record": "",
    "fields": {"name": "Acme EMEA expansion", "stage": "Technical Discovery"},
    "date": "2026-06-01",
    "source": "Requirements doc",
}


class FakeClaudeCLI(ClaudeCLI):
    def __init__(self, available=None, replies=None, fail_on=None):
        super().__init__()
        self._available = list(available or ["Work-Mail", "Slack"])
        self._replies = list(replies or [])
        self._fail_on = fail_on or set()
        self.calls: list[tuple[str, list[str]]] = []

    def servers(self) -> list[str]:
        return list(self._available)

    def gather(self, system: str, prompt: str, servers: list[str]) -> list[dict]:
        self.calls.append((prompt, list(servers)))
        for needle in self._fail_on:
            if needle in prompt:
                raise ModelError("Claude timed out")
        return self._replies.pop(0) if self._replies else []


def test_inbox_accepts_both_facts_and_playbook_fields(tmp_path: Path):
    inbox = Inbox(tmp_path)
    kept, problems = inbox.add(
        "Claude Enterprise",
        [
            FACT_ITEM,
            FIELD_ITEM,
            OPPORTUNITY_ITEM,
            {"account": "Acme Labs", "section": "not_a_section", "record": "", "fields": {"a": 1}},
            {"account": "Acme Labs", "section": "site", "record": "PAR1", "fields": {}},
        ],
    )
    assert kept == 3
    assert len(problems) == 2
    [entry] = inbox.list()
    assert entry["from"] == "Claude Enterprise"
    assert [item.get("section") or item.get("kind") for item in entry["items"]] == ["risk", "site", "opportunity"]


def test_pull_with_claude_runs_four_steps_per_account():
    fake = FakeClaudeCLI(replies=[[FACT_ITEM], [OPPORTUNITY_ITEM], [FIELD_ITEM], []])
    progress: list[str] = []
    items, errors = pull_with_claude(fake, ["Acme Labs"], ["Work-Mail"], on_progress=progress.append)
    assert errors == []
    assert len(items) == 3
    assert len(fake.calls) == 4
    assert all(servers == ["Work-Mail"] for _, servers in fake.calls)
    assert all("Acme Labs" in prompt for prompt, _ in fake.calls)
    assert len(progress) == 4


def test_pull_with_claude_discovers_accounts_when_none_given():
    fake = FakeClaudeCLI(replies=[[FACT_ITEM]])
    items, errors = pull_with_claude(fake, [], ["Work-Mail"])
    assert errors == []
    assert items == [FACT_ITEM]
    assert len(fake.calls) == 1
    assert "every customer account I work with" in fake.calls[0][0]


def test_pull_with_claude_keeps_partial_results_when_one_step_fails():
    fake = FakeClaudeCLI(replies=[[FACT_ITEM], [FIELD_ITEM], []], fail_on={"opportunity and commercial"})
    items, errors = pull_with_claude(fake, ["Acme Labs"], ["Work-Mail"])
    assert len(items) == 2
    assert len(errors) == 1 and "opportunity and commercial" in errors[0]


def test_cli_pull_list_servers_and_requires_server_choice(tmp_path: Path, monkeypatch, capsys):
    fake = FakeClaudeCLI(available=["Work-Mail", "Salesforce"])
    monkeypatch.setattr("playbook.llm.ClaudeCLI", lambda model="": fake)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    monkeypatch.setattr(sys, "argv", ["playbook", "pull", "--list-servers"])
    playbook_cli.main()
    assert capsys.readouterr().out.splitlines() == ["Work-Mail", "Salesforce"]

    monkeypatch.setattr(sys, "argv", ["playbook", "pull", "Acme Labs"])
    with pytest.raises(SystemExit) as exc:
        playbook_cli.main()
    assert '--server "Work-Mail"' in str(exc.value)
    assert "--all-servers" in str(exc.value)


def test_cli_pull_queues_items_and_writes_json(tmp_path: Path, monkeypatch, capsys):
    fake = FakeClaudeCLI(replies=[[FACT_ITEM], [OPPORTUNITY_ITEM], [FIELD_ITEM], []])
    monkeypatch.setattr("playbook.llm.ClaudeCLI", lambda model="": fake)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    monkeypatch.setattr(sys, "argv", ["playbook", "pull", "Acme Labs", "--server", "Work-Mail", "--out", "-"])
    playbook_cli.main()
    out = json.loads(capsys.readouterr().out)
    assert len(out) == 3

    inbox = Inbox(tmp_path / ".account-playbook" / "helper")
    [entry] = inbox.list()
    assert entry["from"] == "Claude Enterprise"
    assert len(entry["items"]) == 3


def test_cli_pull_no_send_skips_inbox(tmp_path: Path, monkeypatch):
    fake = FakeClaudeCLI(replies=[[FIELD_ITEM]])
    monkeypatch.setattr("playbook.llm.ClaudeCLI", lambda model="": fake)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    out_file = tmp_path / "out.json"

    monkeypatch.setattr(
        sys,
        "argv",
        ["playbook", "pull", "Acme Labs", "--all-servers", "--step", "sites", "--no-send", "--out", str(out_file)],
    )
    playbook_cli.main()
    assert json.loads(out_file.read_text(encoding="utf-8")) == [FIELD_ITEM]
    assert Inbox(tmp_path / ".account-playbook" / "helper").list() == []
