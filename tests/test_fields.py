"""What an assistant may fill in on the Playbook form, and how approved values get there."""

import html
import json
import re
from pathlib import Path

import pytest
from test_scoring import needs_node, node

from playbook.config import Settings
from playbook.fields import SECTIONS, STEPS, field_rules
from playbook.site import build_browser_workspace

PAGE = html.unescape((Path(__file__).parent.parent / "index.html").read_text(encoding="utf-8"))
DAY = "2026-06-01"
ITEM = {"account": "Acme", "date": "2026-05-30", "source": "Call", "url": "https://x.example/1"}


def _site(record="PAR1", **fields):
    return ITEM | {"section": "site", "record": record, "fields": fields}


def _entries(*items):
    out = node(
        "console.log(JSON.stringify(m.contextFields(x.i,x.s,'copilot','Copilot')))", {"i": items, "s": field_rules()}
    )
    return out | {"fields": [f["entry"] for f in out["fields"]]}


def _decide(record, payload, decision="approved", kind="fields", at="2026-06-02T09:00:00.000Z"):
    proposal = {
        "id": at + kind + decision,
        "account": "acme",
        "type": kind,
        "payload": payload,
        "proposed_by": "a@x.example",
    }
    return node(
        "console.log(JSON.stringify(m.decide(x.r,x.p,x.d,'boss@x.example',x.at,'')))",
        {"r": record, "p": proposal, "d": decision, "at": at},
    )


def _new(record, entry, known=()):
    return node(
        "console.log(JSON.stringify(m.newValues(x.r,x.e,new Set(x.k))))", {"r": record, "e": entry, "k": list(known)}
    )


def _record(**extra):
    return {
        "account": {"name": "Acme", "slug": "acme"},
        "facts": [],
        "actions": [],
        "links": [],
        "audit": [],
        "history": [],
        "playbook": None,
    } | extra


@pytest.mark.parametrize("section", SECTIONS)
def test_every_field_exists_on_the_form(section):
    _, record, fields = SECTIONS[section]
    names = record if isinstance(record, list) else []
    choices = [c for _, kind in fields.values() if isinstance(kind, list) for c in kind]
    assert [n for n in names + choices if n not in PAGE] == []
    assert [k for k in fields if not re.search(rf"\b{k}\b", PAGE)] == []


def test_every_section_is_asked_for_once():
    asked = "\n".join(s["prompt"] for s in STEPS)
    assert [asked.count(f"\n{s} (record: ") for s in SECTIONS] == [1] * len(SECTIONS)


def test_nothing_that_records_a_check_or_acceptance_can_be_filled_in():
    names = {k for _, _, fields in SECTIONS.values() for k in fields}
    assert not {k for k in names if re.search("validat|approv|accept|evidence|feasib|closure", k, re.I)}


@needs_node
def test_answers_are_kept_only_if_the_form_would_accept_them():
    out = _entries(
        _site(load="2,000", racks=-3, region="emea", rfs="2026-02-31", city="TBD", feasibility="Confirmed"),
        ITEM | {"section": "requirement", "record": "power", "fields": {"global": "A and B feeds"}},
        ITEM | {"section": "requirement", "record": "Catering", "fields": {"global": "Lunch"}},
        ITEM | {"section": "person", "record": "Ann Lee", "fields": {"email": "ann", "team": "Chefs"}},
        ITEM | {"section": "constructor", "record": "x", "fields": {"a": "b"}},
        _site("", load=5),
    )
    assert [(f["record"], f["values"]) for f in out["fields"]] == [
        ("PAR1", {"load": "2000", "region": "EMEA"}), ("Power", {"global": "A and B feeds"}),
    ]  # fmt: skip
    assert out["dropped"] == 4


@needs_node
def test_only_new_values_are_sent_and_rejected_ones_stay_away():
    first = _entries(_site(load=1000, notes="Two halls"))["fields"][0]
    sent = _new(_record(), first)
    rejected = _decide(_record(), sent, "rejected")
    assert rejected.get("fields", []) == [] and rejected["audit"][0]["marks"] == sent["marks"]
    reworded = _entries(_site(load=1000, notes="It has two halls"))["fields"][0]
    assert _new(rejected, reworded, rejected["audit"][0]["marks"]) is None

    approved = _decide(_record(), sent)
    assert "marks" not in approved["fields"][0]
    assert _new(approved, first | {"observed_on": "2026-05-31"}) is None  # same values, seen again
    assert _new(approved, _entries(_site(load=900) | {"date": "2026-05-01"})["fields"][0]) is None  # older
    newer = _new(approved, _entries(_site(load=1500) | {"date": "2026-06-01"})["fields"][0])
    replaced = _decide(approved, newer, at="2026-06-03T09:00:00.000Z")
    assert [f["values"] for f in replaced["fields"]] == [{"notes": "Two halls"}, {"load": "1500"}]


@needs_node
def test_values_are_checked_by_date_and_link():
    def codes(**change):
        entry = _entries(_site(load=1) | change)["fields"][0]
        flags = node(
            "console.log(JSON.stringify(m.checkFields(x.e,x.r,x.s,x.t)))",
            {"e": entry, "r": _record(), "s": field_rules(), "t": DAY},
        )
        return {f["code"]: f["level"] for f in flags}

    assert codes() == {"assistant_source": "info"}
    assert codes(date="", url="") == {"no_date": "warn", "assistant_source": "warn"}
    assert codes(date="2026-07-01")["future_date"] == "block"


@needs_node
def test_approved_values_fill_the_form_without_duplicates():
    book = {
        "op": {"customer": "Acme", "name": "", "regions": []}, "intake": {},
        "sites": [{"code": "FRA", "city": "Frankfurt", "load": "7"}], "people": [], "tasks": [], "decisions": [],
        "requirements": [{"name": "Power", "global": "", "status": "Pending"}], "commercial": [], "milestones": [],
    }  # fmt: skip
    entries = _entries(
        ITEM | {"section": "opportunity", "record": "", "fields": {"name": "Expansion"}},
        _site("frankfurt", load=1200, racks=40), _site("PAR1", region="EMEA"),
        ITEM | {"section": "requirement", "record": "Power", "fields": {"global": "A and B"}},
        ITEM | {"section": "person", "record": "Ann Lee", "fields": {"role": "CTO"}},
    )["fields"]  # fmt: skip
    script = """const blank={site:()=>({}),person:()=>({id:'1',engagement:'Not Identified'})};
      const a=structuredClone(x.b),b=structuredClone(x.b);
      m.applyFields(a,x.e,blank);const again=JSON.stringify(a);m.applyFields(a,x.e,blank);
      m.applyFields(b,x.e,blank,true);console.log(JSON.stringify({a,b,same:again===JSON.stringify(a)}))"""
    out = node(script, {"b": book, "e": entries})
    a = out["a"]
    assert a["op"] == {"customer": "Acme", "name": "Expansion", "regions": ["EMEA"]}
    assert a["sites"] == [
        {"code": "FRA", "city": "Frankfurt", "load": "1200", "racks": "40"},
        {"code": "PAR1", "region": "EMEA"},
    ]
    assert a["requirements"][0] == {"name": "Power", "global": "A and B", "status": "Pending"}
    assert a["people"] == [{"id": "1", "engagement": "Not Identified", "name": "Ann Lee", "role": "CTO"}]
    assert out["same"] and out["b"]["sites"][0]["load"] == "7"  # typed values survive


@needs_node
def test_sharing_a_playbook_retires_the_values_it_already_holds():
    entry = _entries(_site(load=1000))["fields"][0]
    record = _decide(_record(), entry, at="2026-06-02T09:00:00.000Z")

    def share(**extra):
        payload = {"op": {}, "sites": []} | extra
        return _decide(record, payload, kind="playbook", at="2026-06-03T09:00:00.000Z")["fields"]

    assert share(openedAt="2026-06-02T10:00:00.000Z") == []
    assert len(share(openedAt="2026-06-02T08:00:00.000Z")) == 1
    assert share()[0]["blank_only"] is True


def test_site_wide_ids_save_everyone_typing_them(tmp_path):
    ids = {"tenant_id": "t", "client_id": "c"}
    build_browser_workspace(tmp_path / "a", Settings(**ids))
    build_browser_workspace(tmp_path / "b", Settings())

    def read(folder):
        return json.loads(next((tmp_path / folder).rglob("config.json")).read_text(encoding="utf-8"))

    assert read("a")["microsoft"] == {"tenantId": "t", "clientId": "c", "copilot": "workiq"}
    assert "microsoft" not in read("b")
