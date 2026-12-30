"""The browser and Python must agree on scores, and approvals must behave safely."""

import io
import json
import random
import shutil
import subprocess
from datetime import date, timedelta
from pathlib import Path

import httpx
import pytest
from openpyxl import Workbook

from playbook.checks import check_fact
from playbook.config import Settings
from playbook.connectors.base import Context
from playbook.connectors.clari import ClariConnector
from playbook.connectors.excel import COLUMNS, SENIOR, TYPES, parse_workbook
from playbook.demo import _records
from playbook.extract import CONTEXT, context_prompt
from playbook.models import AccountInfo, Action, Fact, Proposal, Record, Source
from playbook.scoring import score

TODAY = date(2026, 6, 1)
JS = Path(__file__).parents[1] / "playbook" / "web" / "logic.js"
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
    assert [m["source"]["system"] for m in result["messages"]] == ["outlook", "teams"]
    assert [f["source"]["system"] for f in result["facts"]] == ["calendar"]
    assert "Private" not in json.dumps(result)


@needs_node
def test_browser_and_python_recognise_each_others_items():
    facts = [f for r in _records(TODAY) for f in r.facts]
    browser = node(
        "Promise.all(x.map(m.factMark)).then(r=>console.log(JSON.stringify(r)))",
        [f.model_dump(mode="json") for f in facts],
    )
    assert browser == [f.fingerprint() for f in facts]


ROWS = [
    ["Quarterly report"],
    [],
    ["Account Name", "Opportunity Name", "Stage", "Amount", "Close Date", "Last Modified", "Owner"],
    ["Acme Labs", "Phase 2", "Proposal", 1200000, "2026-09-01", "2026-05-20", "Jo"],
    ["Acme Labs", "Phase 3", "Idea", None, None, "03/04/2026", None],
]


def without_ids(facts):
    return [{k: v for k, v in f.items() if k != "id"} for f in facts]


@needs_node
def test_browser_and_python_read_spreadsheets_alike():
    book = Workbook()
    book.active.title = "Deals"
    for row in ROWS:
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    ours = parse_workbook(out.getvalue(), AccountInfo(slug="a", name="Acme Labs"), "r.xlsx")
    rules = {"columns": COLUMNS, "types": TYPES, "senior": SENIOR.pattern}
    theirs = node(
        "console.log(JSON.stringify(m.sheetFacts([{name:'Deals',rows:x.rows}],'r.xlsx',x.rules)))",
        {"rows": ROWS, "rules": rules},
    )
    assert without_ids(i["fact"] for i in theirs["items"]) == without_ids(f.model_dump(mode="json") for f in ours.facts)
    assert {i["account"] for i in theirs["items"]} == {"Acme Labs"} and len(theirs["notes"]) == 1


@needs_node
def test_browser_and_python_read_clari_alike():
    fields = {"name": "Acme expansion", "stagename": {"name": "Proposal"}, "amount": 5, "closedate": "2026-09-01"}
    rows = [
        {
            "id": "Ab1",
            "crmScore": {"score": 70},
            "fields": [{"id": f"opportunity.{k}", "value": v} for k, v in fields.items()],
        }
    ]
    client = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json=rows)))
    account = AccountInfo(slug="a", name="Acme", clari_opportunities=["Ab1"])
    ours = ClariConnector(client).pull(account, Context(Settings(clari_key="k"), today=TODAY))
    theirs = node("console.log(JSON.stringify(m.clariFacts(x,'2026-06-01')))", rows)
    assert without_ids(theirs) == without_ids(f.model_dump(mode="json") for f in ours.facts)


@needs_node
def test_browser_drops_model_answers_without_support():
    good = {
        "kind": "risk",
        "key": "Late  Fibre",
        "title": "Fibre is late",
        "value": "v",
        "severity": "High",
        "message": "1",
        "excerpt": "the fibre is late",
    }
    answers = [good, good | {"excerpt": "they are cancelling"}, good | {"kind": "gossip"}, good | {"message": "9"}]
    result = node(
        "m.factsFromMessages(async()=>x.a,'s',{name:'Acme'},x.m).then(r=>console.log(JSON.stringify(r)))",
        {
            "a": answers,
            "m": [
                {
                    "id": "z",
                    "text": "Sadly the fibre is late.",
                    "sent_on": "2026-05-30",
                    "source": {"system": "teams", "label": "l", "url": ""},
                }
            ],
        },
    )
    assert [f["key"] for f in result["facts"]] == ["late fibre"] and result["dropped"] == 3


@needs_node
def test_overview_finds_opportunities_and_links():
    records = [r.model_dump(mode="json") for r in _records(TODAY)]
    result = node(
        "const l=m.findLinks(x);console.log(JSON.stringify({o:m.opportunities(x,'2026-06-01'),l,w:l.map(i=>m.linkWarning(i,x,'2026-06-01'))}))",
        records,
    )
    assert [(o["account"], o["mw"], o["money"]) for o in result["o"]] == [
        ("Contoso Health", 1.2, 900000), ("Northwind Cloud", 2.4, 0), ("Fabrikam AI", 6, 0),
    ]  # fmt: skip
    confirmed, suggested = result["l"]
    assert (confirmed["from"], confirmed["to"], confirmed["confirmed"]) == ("contoso-health", "northwind-cloud", True)
    assert "Liquid cooling" in result["w"][0]
    assert {suggested["from"], suggested["to"]} == {"fabrikam-ai", "contoso-health"}
    assert suggested["why"] == ["Account Team has open work on both"]


@needs_node
def test_links_are_added_once_and_can_be_removed():
    record = _records(TODAY)[0]
    link = {"id": "L", "to": "fabrikam-ai", "kind": "Depends on", "note": "", "title": "t"}
    added = decide(record, Proposal(account="northwind-cloud", type="link", payload=link))
    assert added.links == [link]
    gone = decide(added, Proposal(account="northwind-cloud", type="link", payload=link | {"removed": True}))
    assert gone.links == [] and len(gone.audit) == 2


@needs_node
def test_browser_and_python_give_assistants_the_same_prompt():
    cases = [[], ["Acme $& Labs"], ["Acme", 'Café "One"']]
    theirs = node("console.log(JSON.stringify(x.c.map(c=>m.contextPrompt(x.t,c))))", {"c": cases, "t": CONTEXT})
    assert theirs == [context_prompt(c) for c in cases]


@needs_node
def test_copilot_links_are_kept_only_when_copilot_cited_them():
    item = {"account": "Acme", "kind": "risk", "key": "k", "title": "t", "date": "2026-05-30", "source": "Weekly call"}
    made_up = item | {"source": "Nothing", "url": "https://made.up/x"}
    answer = "Here you go:\n```json\n" + json.dumps([item, made_up, {"kind": "gossip"}]) + "\n```"
    answer = answer.replace('"t"', '"<Person>Jo</Person> left[^1^]"')
    result = node(
        "console.log(JSON.stringify(m.contextFacts(m.answerItems(x.a),'copilot','Copilot',x.c)))",
        {"a": answer, "c": [{"name": "Weekly call", "url": "https://teams.microsoft.com/l/1"}]},
    )
    facts = [f["fact"] for f in result["facts"]]
    assert [f["source"]["url"] for f in facts] == ["https://teams.microsoft.com/l/1", ""] and result["dropped"] == 1
    assert facts[0]["title"] == "Jo left" and facts[0]["observed_on"] == "2026-05-30"
    for fact in facts:
        ours = check_fact(Fact(**fact), AccountInfo(slug="acme", name="Acme"), Record(account=AccountInfo(slug="acme", name="Acme")), TODAY, about_account=True)  # fmt: skip
        theirs = node("console.log(JSON.stringify(m.checkFact(x.f,x.r.account,x.r,'2026-06-01',true)))", {"f": fact, "r": {"account": {"name": "Acme"}, "facts": []}})  # fmt: skip
        assert [f.model_dump() for f in ours] == theirs
        assert theirs[-1]["level"] == ("info" if fact["source"]["url"] else "warn")
