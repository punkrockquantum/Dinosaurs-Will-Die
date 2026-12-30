import io
import json
import re
from datetime import date, timedelta
from pathlib import Path

import httpx
import pytest
from docx import Document
from openpyxl import Workbook
from pptx import Presentation

from playbook import demo, llm
from playbook.actions import recommend
from playbook.checks import advise, check_fact
from playbook.config import Settings
from playbook.connectors.base import Context, Message
from playbook.connectors.clari import ClariConnector
from playbook.connectors.excel import parse_workbook
from playbook.connectors.office365 import Office365Connector
from playbook.documents import build_docx, build_pptx
from playbook.extract import facts_from_messages, facts_from_web
from playbook.graph import GraphClient
from playbook.models import AccountInfo, Fact, Request, Source
from playbook.site import build_site
from playbook.store import Conflict, LocalStore, SharePointStore, check_path, read_json, to_json
from playbook.worker import Services, run_pending

TODAY = date(2026, 6, 1)
ACME = AccountInfo(slug="acme", name="Acme", aliases=["Acme Labs"], domains=["acme.example"])


def fact(**changes) -> Fact:
    base = {"kind": "opportunity", "key": "deal", "title": "Acme deal", "value": "Stage 2", "observed_on": TODAY}
    return Fact(**(base | {"source": Source(system="excel", label="r")} | changes))


def codes(item: Fact, *approved: Fact) -> set[str]:
    record = demo._records(TODAY)[0]
    record.facts = list(approved)
    return {f.code for f in check_fact(item, ACME, record, TODAY)}


# --- sense checks


def test_checks_catch_bad_dates_wrong_account_and_conflicts():
    assert codes(fact()) == set()
    assert codes(fact(observed_on=None)) == {"no_date"}
    assert codes(fact(observed_on=TODAY + timedelta(days=1))) == {"future_date"}
    assert codes(fact(observed_on=TODAY - timedelta(days=61))) == {"stale"}
    assert codes(fact(title="Other deal")) == {"not_about_account"}
    assert codes(fact(value="Stage 3"), fact()) == {"replaces"}
    old = fact(value="Stage 1", observed_on=TODAY - timedelta(days=5))
    assert codes(old, fact()) == {"older_than_approved"}
    weak = fact(value="Stage 3", source=Source(system="teams", label="chat"))
    assert codes(weak, fact()) == {"conflict"}


def test_advice_follows_the_worst_flag():
    record = demo._records(TODAY)[0]
    assert advise([]) == "approve"
    assert advise(check_fact(fact(observed_on=None), ACME, record, TODAY)) == "review"
    assert advise(check_fact(fact(observed_on=TODAY + timedelta(days=2)), ACME, record, TODAY)) == "reject"


def test_account_names_match_whole_words_only():
    arc = AccountInfo(slug="arc", name="Arc")
    assert arc.mentioned_in("Call with ARC today") and not arc.mentioned_in("March plan")


# --- models


class FakeModel:
    def __init__(self, items, urls=None):
        self.items, self.urls = items, urls

    def ask(self, system, prompt):
        self.prompt = prompt
        return self.items

    def research(self, system, prompt):
        return llm.Research(self.items, self.urls)


def test_facts_without_support_in_the_message_are_dropped():
    message = Message("m", "Acme will renew in June.", TODAY, Source(system="outlook", label="mail"))
    good = {
        "kind": "commitment",
        "key": "Renewal",
        "title": "Renewal",
        "value": "June",
        "message": 1,
        "excerpt": "will renew in June",
    }
    invented = good | {"excerpt": "signed a ten year contract"}
    wrong_message = good | {"message": 9}
    facts, dropped = facts_from_messages(
        FakeModel([good, invented, wrong_message, {"kind": "nonsense"}]), ACME, [message]
    )
    assert [f.key for f in facts] == ["renewal"] and dropped == 3
    assert facts[0].observed_on == TODAY


def test_research_only_keeps_pages_the_search_returned():
    item = {
        "kind": "news",
        "key": "n",
        "title": "Acme news",
        "value": "v",
        "url": "https://a.example/1",
        "published": "2026-05-01",
    }
    items = [item, item | {"url": "https://made-up.example"}, item | {"url": "javascript:alert(1)"}]
    facts, dropped, verified = facts_from_web(FakeModel(items, {"https://a.example/1"}), ACME, TODAY)
    assert (len(facts), dropped, verified) == (1, 2, True)


def test_claude_api_search_and_errors():
    seen = []

    def reply(request):
        seen.append(json.loads(request.content))
        blocks = [
            {
                "type": "web_search_tool_result",
                "content": [{"type": "web_search_result", "url": "https://a.example/1"}],
            },
            {"type": "text", "text": '```json\n[{"a": 1}]\n```'},
        ]
        return httpx.Response(200, json={"content": blocks, "stop_reason": "end_turn"})

    api = llm.ClaudeAPI("k", client=httpx.Client(transport=httpx.MockTransport(reply)))
    found = api.research("s", "p")
    assert found.items == [{"a": 1}] and found.urls == {"https://a.example/1"}
    assert seen[0]["tools"][0]["name"] == "web_search"
    broken = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(529)))
    with pytest.raises(llm.ModelError, match="529"):
        llm.ClaudeAPI("k", client=broken).ask("s", "p")


def test_claude_cli_gets_no_tools_and_no_playbook_secrets(tmp_path, monkeypatch):
    fake = tmp_path / "claude"
    fake.write_text(
        "#!/usr/bin/env python3\nimport json,os,sys\n"
        "print(json.dumps({'is_error':False,'result':json.dumps([{'args':sys.argv[1:],'stdin':sys.stdin.read(),"
        "'leak':'CLARI_API_KEY' in os.environ}])}))\n"
    )
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    monkeypatch.setenv("CLARI_API_KEY", "secret")
    [seen] = llm.ClaudeCLI().ask("system", "private text")
    assert seen["args"][seen["args"].index("--tools") + 1] == ""
    assert seen["stdin"] == "private text" and "private text" not in seen["args"]
    assert seen["leak"] is False


def test_unreadable_answers_are_errors():
    assert llm.parse_items("Nothing found: []") == []
    with pytest.raises(llm.ModelError):
        llm.parse_items("Sorry, I cannot help")


# --- connectors


def workbook(rows) -> bytes:
    book = Workbook()
    for row in rows:
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def test_excel_report():
    rows = [
        ["Quarterly report"],
        [],
        ["Account Name", "Opportunity Name", "Stage", "Amount", "Close Date", "Last Modified"],
        ["Acme Labs", "Phase 2", "Proposal", 1200000.0, date(2026, 9, 1), date(2026, 5, 20)],
        ["Other Ltd", "Secret", "Won", 5, None, None],
        ["Acme", "Phase 3", "Idea", None, None, "03/04/2026"],
    ]
    pulled = parse_workbook(workbook(rows), ACME, "report.xlsx")
    first, second = pulled.facts
    assert (first.kind, first.title, first.due) == ("opportunity", "Phase 2", date(2026, 9, 1))
    assert "1200000" in first.value and "Proposal" in first.value
    assert first.observed_on == date(2026, 5, 20) and second.observed_on is None
    assert len(pulled.notes) == 2


def test_bad_workbooks_are_explained():
    with pytest.raises(ValueError, match="not a readable"):
        parse_workbook(b"nope", ACME, "x.xlsx")
    with pytest.raises(ValueError, match="no header row"):
        parse_workbook(workbook([["a", "b"], [1, 2]]), ACME, "x.xlsx")


def test_clari_opportunity():
    def reply(request):
        assert request.headers["apikey"] == "k" and request.url.params.get_list("oppId") == ["1", "2"]
        fields = [{"id": "opportunity.name", "value": "Acme expansion"}, {"id": "opportunity.amount", "value": 5}]
        return httpx.Response(200, json=[{"id": "1", "crmScore": {"score": 70}, "fields": fields}])

    account = ACME.model_copy(update={"clari_opportunities": ["1", "2"]})
    connector = ClariConnector(httpx.Client(transport=httpx.MockTransport(reply)))
    pulled = connector.pull(account, Context(Settings(clari_key="k"), today=TODAY))
    assert pulled.facts[0].title == "Acme expansion" and "CRM score 70" in pulled.facts[0].value
    assert len(pulled.notes) == 1


def graph(handler) -> GraphClient:
    return GraphClient(lambda: "token", httpx.Client(transport=httpx.MockTransport(handler)))


def test_office365_keeps_only_relevant_and_non_private_items():
    def mail(subject, **extra):
        body = {"content": "Hello"}
        return {
            "id": subject,
            "subject": subject,
            "uniqueBody": body,
            "receivedDateTime": "2026-05-20T09:00:00Z",
        } | extra

    def reply(request):
        path = request.url.path
        assert request.headers["authorization"] == "Bearer token"
        if path.endswith("/me/messages"):
            rows = [
                mail("Acme plan"),
                mail("Lunch"),
                mail("Acme salary", sensitivity="confidential"),
                mail("Acme old", receivedDateTime="2020-01-01T00:00:00Z"),
            ]
            return httpx.Response(200, json={"value": rows})
        if path.endswith("/calendarView"):
            event = {"subject": "Review", "start": {"dateTime": "2026-05-22T10:00:00.0000000"}}
            guests = [{"emailAddress": {"address": "jo@acme.example"}}]
            return httpx.Response(200, json={"value": [event | {"attendees": guests}, event]})
        if path.endswith("/me/chats"):
            return httpx.Response(403, json={"error": {"code": "Forbidden"}})
        return httpx.Response(200, json={"value": []})

    pulled = Office365Connector().pull(ACME, Context(Settings(), graph=lambda: graph(reply), today=TODAY))
    assert [m.source.label for m in pulled.messages] == ["Email from unknown: Acme plan"]
    assert [f.title for f in pulled.facts] == ["Meeting: Review"]
    assert pulled.notes == ["Teams chats could not be read: permission was refused"]


def test_graph_token_never_leaves_microsoft():
    client = graph(lambda _: httpx.Response(200, json={"value": [], "@odata.nextLink": "https://evil.example/x"}))
    with pytest.raises(ValueError, match="another host"):
        list(client.pages("/me/messages"))


# --- storage


@pytest.mark.parametrize(
    "path", ["../x.json", "approved/../x.json", "approved/a/b.json", "secrets/a.json", "approved/a.exe"]
)
def test_unsafe_paths_are_refused(path):
    with pytest.raises(ValueError):
        check_path(path)


def test_local_store_refuses_stale_writes(tmp_path):
    store = LocalStore(tmp_path, "a@x")
    store.write("requests/r.json", b"1")
    with pytest.raises(Conflict):
        store.write("requests/r.json", b"2")
    etag = store.read("requests/r.json")[1].etag
    store.as_user("b@x").write("requests/r.json", b"2", etag)
    assert store.read("requests/r.json")[1].author == "b@x"
    with pytest.raises(Conflict):
        store.write("requests/r.json", b"3", etag)


def test_sharepoint_store_sends_version_checks():
    calls = []

    def reply(request):
        calls.append((request.method, str(request.url), request.headers.get("if-match")))
        if "/drives?" in str(request.url):
            return httpx.Response(200, json={"value": [{"id": "D", "name": "Playbook"}]})
        if request.method == "PUT" and request.headers.get("if-match") == "old":
            return httpx.Response(412, json={"error": {"code": "conflict"}})
        return httpx.Response(200, json={"id": "S"})

    store = SharePointStore(graph(reply), "x.sharepoint.com", "/sites/A", "Playbook")
    store.write("requests/r.json", b"{}")
    assert "conflictBehavior=fail" in calls[-1][1]
    with pytest.raises(Conflict):
        store.write("requests/r.json", b"{}", "old")


# --- jobs


@pytest.fixture
def world(tmp_path):
    store = LocalStore(tmp_path, "ann@x")
    demo.seed(store, TODAY)
    services = Services(
        Settings(provider="none"), connector=demo.connector, research=demo.research, today=lambda: TODAY
    )

    def run(kind, user="ann@x", **extra):
        request = Request(account="northwind-cloud", type=kind, **extra)
        path = f"requests/{request.id}.json"
        store.write(path, to_json(request.model_dump(mode="json")))
        run_pending(store, user, services)
        return read_json(store, path)[0]

    return store, services, run


def test_jobs_queue_proposals_and_never_touch_approved_data(world):
    store, _, run = world
    before = store.read("approved/northwind-cloud.json")[0]
    assert run("office365")["status"] == "done"
    first = len(store.list("proposals"))
    assert first > 0
    assert "already known" in run("office365")["message"] and len(store.list("proposals")) == first
    assert run("research")["status"] == run("actions")["status"] == "done"
    assert len(store.list("proposals")) > first
    assert store.read("approved/northwind-cloud.json")[0] == before


def test_old_sample_items_are_flagged(world):
    store, _, run = world
    run("office365")
    proposals = [read_json(store, i.path)[0] for i in store.list("proposals")]
    assert any(f["code"] == "stale" for p in proposals for f in p["flags"])


def test_personal_jobs_only_run_for_their_owner(world):
    store, services, run = world
    assert run("office365", user="bob@x")["status"] == "queued"
    run_pending(store, "bob@x", services, shared=True)
    assert not store.list("proposals")


def test_excel_upload_is_deleted_even_when_it_fails(world):
    store, _, run = world
    store.write("uploads/u1.xlsx", b"broken")
    result = run("excel", upload="uploads/u1.xlsx")
    assert result["status"] == "failed" and "readable" in result["message"]
    assert not store.list("uploads")


def test_unknown_account_fails_clearly(world):
    store, services, _ = world
    store.write("requests/z.json", to_json(Request(account="missing", type="actions").model_dump(mode="json")))
    run_pending(store, "ann@x", services)
    assert read_json(store, "requests/z.json")[0]["message"] == "This account does not exist"


# --- recommendations and documents


def test_recommendations_cite_evidence_and_skip_existing():
    record = demo._records(TODAY)[1]
    first = recommend(record, TODAY, None)
    assert any("catch-up" in a.title for a in first) and all(a.evidence for a in first)
    record.actions += first
    assert recommend(record, TODAY, None) == []


def test_model_actions_need_real_evidence():
    record = demo._records(TODAY)[0]
    step = {"title": "Call Priya", "why": "x", "priority": "High", "due_in_days": 5}
    model = FakeModel([step | {"evidence": [record.facts[0].id]}, step | {"title": "Invented", "evidence": ["nope"]}])
    titles = [a.title for a in recommend(record, TODAY, model)]
    assert "Call Priya" in titles and "Invented" not in titles


@pytest.mark.parametrize("empty", [False, True])
def test_account_plans(empty):
    record = demo._records(TODAY)[0]
    if empty:
        record.facts, record.actions, record.history = [], [], []
    deck = Presentation(io.BytesIO(build_pptx(record, TODAY)))
    words = " ".join(s.text_frame.text for slide in deck.slides for s in slide.shapes if s.has_text_frame)
    assert "Northwind Cloud" in words and "Action plan" in words
    doc = Document(io.BytesIO(build_docx(record, TODAY)))
    cells = {c.text for t in doc.tables for row in t.rows for c in row.cells}
    assert ("Priya Raman" in cells) is not empty


# --- hosted page


def test_site_keeps_the_original_page_and_is_not_indexed(tmp_path):
    settings = Settings(
        tenant_id="t", client_id="c", site_host="x.sharepoint.com", site_path="/sites/A", clari_key="SECRET"
    )
    build_site(tmp_path, settings)
    page = (tmp_path / "index.html").read_bytes().decode()
    assert "api.clari.com" not in page and "api.anthropic.com" not in page
    assert 'name="robots" content="noindex' in page
    added = [r'<head>(<meta name="robots".*?connected\.css">)', r'((?:<script src="connected/\w+\.js"></script>)+)']
    for pattern in added:
        page = page.replace(re.search(pattern, page, re.S).group(1), "", 1)
    assert page == (Path(__file__).parents[1] / "index.html").read_bytes().decode()
    assert not any(b"SECRET" in f.read_bytes() for f in tmp_path.rglob("*") if f.is_file())
