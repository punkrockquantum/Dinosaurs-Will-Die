"""The browser and Python must agree on scores, and approvals must behave safely."""

import json
import random
import shutil
import subprocess
from datetime import date, timedelta
from pathlib import Path

import pytest

from playbook.demo import _records
from playbook.models import Action, Fact, Proposal, Record, Source
from playbook.scoring import score

TODAY = date(2026, 6, 1)
JS = Path(__file__).parents[1] / "playbook" / "web" / "connected.js"
needs_node = pytest.mark.skipif(not shutil.which("node"), reason="node is not installed")


def node(script: str, data) -> object:
    code = f"const m=require({json.dumps(str(JS))});const x=JSON.parse(require('fs').readFileSync(0));{script}"
    done = subprocess.run(["node", "-e", code], input=json.dumps(data), capture_output=True, text=True, check=True)
    return json.loads(done.stdout)


def random_record(rng: random.Random) -> Record:
    record = _records(TODAY)[0].model_copy(deep=True)
    kinds = ["person", "opportunity", "risk", "interaction", "news"]
    record.facts = [
        Fact(
            kind=rng.choice(kinds),
            key=f"k{n}",
            title=f"t{n}",
            source=Source(system="excel", label="x"),
            observed_on=rng.choice([None, TODAY - timedelta(days=rng.randint(-10, 300))]),
            sentiment=rng.choice([None, round(rng.uniform(-1, 1), 2)]),
            severity=rng.choice([None, "High", "Medium", "Low"]),
            senior=rng.random() < 0.3,
        )
        for n in range(rng.randint(0, 12))
    ]
    record.actions = [
        Action(
            title=f"a{n}",
            why="w",
            status=rng.choice(["Not Started", "Done"]),
            due=TODAY + timedelta(days=rng.randint(-30, 30)),
        )
        for n in range(rng.randint(0, 5))
    ]
    return record


@needs_node
def test_browser_and_python_scores_match():
    rng = random.Random(7)  # noqa: S311
    records = [random_record(rng) for _ in range(300)]
    browser = node(
        "console.log(JSON.stringify(x.map(r=>m.score(r,'2026-06-01'))))", [r.model_dump(mode="json") for r in records]
    )
    for record, theirs in zip(records, browser, strict=True):
        ours = score(record, TODAY)
        assert [ours.value, ours.coverage, ours.band, ours.parts] == [
            theirs["value"],
            theirs["coverage"],
            theirs["band"],
            theirs["parts"],
        ]


def test_little_data_gives_no_score():
    record = _records(TODAY)[0]
    record.facts, record.actions = record.facts[:1], []
    assert score(record, TODAY).value is None


def decide(record: Record, proposal: Proposal, decision="approved") -> Record:
    out = node(
        "console.log(JSON.stringify(m.decide(x.r,x.p,x.d,'boss@x','2026-06-01T10:00:00Z','why')))",
        {"r": record.model_dump(mode="json"), "p": proposal.model_dump(mode="json"), "d": decision},
    )
    return Record.model_validate(out)


def fact_proposal(**changes) -> Proposal:
    base = {
        "kind": "risk",
        "key": "cooling design",
        "title": "Cooling agreed",
        "value": "Signed off",
        "severity": "Low",
    }
    fact = Fact(**(base | changes), observed_on=TODAY, source=Source(system="outlook", label="mail"))
    return Proposal(
        account="northwind-cloud", type="fact", payload=fact.model_dump(mode="json"), fingerprint=fact.fingerprint()
    )


@needs_node
def test_approving_replaces_the_old_value_once():
    record = _records(TODAY)[0]
    proposal = fact_proposal()
    after = decide(record, proposal)
    risks = [f for f in after.facts if f.kind == "risk"]
    assert [r.value for r in risks] == ["Signed off"]
    assert after.audit[0]["replaced"].startswith("Customer has not confirmed")
    assert decide(after, proposal) == after


@needs_node
def test_rejecting_changes_nothing_but_the_audit():
    record = _records(TODAY)[0]
    after = decide(record, fact_proposal(), "rejected")
    assert (after.facts, after.actions, after.history) == (record.facts, record.actions, record.history)
    assert after.audit[0]["reason"] == "why"


@needs_node
def test_finishing_an_action_measures_the_change():
    record = _records(TODAY)[1]
    late = record.actions[0]
    late.baseline_score = score(record, TODAY).value
    update = Proposal(
        account="fabrikam-ai", type="action_update", payload={"id": late.id, "status": "Done", "outcome": "Sent"}
    )
    action = decide(record, update).actions[0]
    assert action.done_on == TODAY
    assert action.result_score > action.baseline_score


@needs_node
def test_browser_office365_pull_filters_and_extracts():
    script = """
    const account = { slug: 'northwind-cloud', name: 'Northwind Cloud', aliases: ['Northwind'], domains: ['northwind.example'] };
    const graphAll = async (path) => {
      if (path.startsWith('/me/messages')) return [
        { id: '1', subject: 'Northwind renewal', from: { emailAddress: { name: 'Priya', address: 'p@northwind.example' } },
          receivedDateTime: '2026-05-28T10:00:00Z', uniqueBody: { content: 'Northwind wants to discuss the renewal soon.' },
          webLink: 'https://outlook.office.com/m/1', sensitivity: 'normal' },
        { id: '2', subject: 'Private Northwind note', from: { emailAddress: { name: 'Priya', address: 'p@northwind.example' } },
          receivedDateTime: '2026-05-28T10:00:00Z', uniqueBody: { content: 'Northwind delay on delivery.' },
          webLink: 'https://outlook.office.com/m/2', sensitivity: 'confidential' },
      ];
      if (path.startsWith('/me/chats')) return [{ id: 'c1', topic: 'Northwind delivery', webUrl: 'https://teams.microsoft.com/c/1' }];
      if (path.startsWith('/chats/c1/messages')) return [
        { id: 'm1', messageType: 'message', createdDateTime: '2026-05-29T12:00:00Z',
          from: { user: { displayName: 'Tom' } }, body: { content: '<p>There is a delay on Frankfurt.</p>' }, webUrl: 'https://teams.microsoft.com/m/1' },
      ];
      if (path.startsWith('/me/calendarView')) return [
        { id: 'e1', subject: 'Northwind QBR', start: { dateTime: '2026-05-20T14:00:00' }, attendees: [{ emailAddress: { address: 'p@northwind.example' } }],
          webLink: 'https://outlook.office.com/e/1', sensitivity: 'normal', isCancelled: false },
      ];
      return [];
    };
    m.pullOffice365Graph(account, graphAll, '2026-06-01', 90).then((r) => console.log(JSON.stringify(r)));
    """
    result = node(script, {})
    assert result["notes"] == []
    systems = {f["source"]["system"] for f in result["facts"]}
    assert systems == {"outlook", "teams", "calendar"}
    assert all("Private" not in f["source"]["label"] for f in result["facts"])
