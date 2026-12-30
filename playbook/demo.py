"""Made-up data and stand-in connectors, so the whole flow works before any account is connected."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from .config import Settings
from .connectors.base import Context, Message, Pulled, load_connector
from .models import AccountInfo, Action, Fact, Record, Source
from .scoring import score
from .store import LocalStore, to_json


def _src(system: str, label: str) -> Source:
    return Source(system=system, label=f"Sample: {label}")


def _records(today: date) -> list[Record]:
    def ago(days: int) -> date:
        return today - timedelta(days=days)

    northwind = Record(
        account=AccountInfo(slug="northwind-cloud", name="Northwind Cloud", aliases=["Northwind"], domains=["northwind.example"]),
        facts=[
            Fact(kind="person", key="priya raman", title="Priya Raman", value="VP Infrastructure", senior=True, observed_on=ago(40), source=_src("excel", "stakeholder report")),
            Fact(kind="person", key="tom ellis", title="Tom Ellis", value="Network Architect", observed_on=ago(12), source=_src("excel", "stakeholder report")),
            Fact(kind="opportunity", key="emea expansion", title="EMEA expansion", value="Solution design · 2.4 MW across Frankfurt and London", observed_on=ago(9), due=today + timedelta(days=75), source=_src("clari", "opportunity")),
            Fact(kind="interaction", key="quarterly review", title="Quarterly business review", value="Roadmap and capacity discussed", sentiment=0.6, observed_on=ago(18), source=_src("calendar", "meeting")),
            Fact(kind="risk", key="cooling design", title="Liquid cooling design not agreed", value="Customer has not confirmed rack density above 50 kW", severity="High", observed_on=ago(9), source=_src("teams", "project chat")),
        ],
        actions=[Action(title="Confirm rack density with the customer", why="The cooling design depends on it.", priority="High", owner="Solutions Engineering", due=today + timedelta(days=10), status="In Progress")],
    )  # fmt: skip
    fabrikam = Record(
        account=AccountInfo(slug="fabrikam-ai", name="Fabrikam AI", aliases=["Fabrikam"], domains=["fabrikam.example"]),
        facts=[
            Fact(kind="person", key="lena ortiz", title="Lena Ortiz", value="Procurement Manager", observed_on=ago(150), source=_src("excel", "stakeholder report")),
            Fact(kind="interaction", key="site visit", title="Site visit", value="Customer raised concerns about delivery dates", sentiment=-0.4, observed_on=ago(82), source=_src("calendar", "meeting")),
            Fact(kind="opportunity", key="ashburn cluster", title="Ashburn training cluster", value="Qualification · 6 MW", observed_on=ago(70), source=_src("clari", "opportunity")),
        ],
        actions=[Action(title="Send a revised delivery schedule", why="Promised at the last site visit.", priority="High", owner="Account Team", due=ago(20))],
    )  # fmt: skip
    contoso = Record(
        account=AccountInfo(slug="contoso-health", name="Contoso Health", aliases=["Contoso"], domains=["contoso.example"]),
        facts=[
            Fact(kind="person", key="amara osei", title="Amara Osei", value="Chief Technology Officer", senior=True, observed_on=ago(25), source=_src("excel", "stakeholder report")),
            Fact(kind="opportunity", key="frankfurt recovery site", title="Frankfurt recovery site", value="Proposal · 1.2 MW in Frankfurt · amount 900000", observed_on=ago(6), due=today + timedelta(days=50), owner="Account Team", source=_src("clari", "opportunity")),
            Fact(kind="interaction", key="design workshop", title="Design workshop", value="Agreed the recovery targets", sentiment=0.7, observed_on=ago(11), source=_src("calendar", "meeting")),
        ],
        actions=[Action(title="Reserve the Frankfurt hall", why="The proposal assumes space beside Northwind Cloud.", priority="High", owner="Account Team", due=today + timedelta(days=21))],
        links=[{"id": "sample-link", "to": "northwind-cloud", "kind": "Depends on", "note": "Uses the capacity left in the Frankfurt hall once Northwind's design is fixed", "title": "Contoso Health: depends on Northwind Cloud"}],
    )  # fmt: skip
    for record in (northwind, fabrikam, contoso):
        record.actions[0].baseline_score = score(record, today).value
        record.history = [
            {"date": today.isoformat(), "score": score(record, today).value, "reason": "Sample data created"}
        ]
    return [northwind, fabrikam, contoso]


def seed(store: LocalStore, today: date) -> None:
    if store.list("approved"):
        return
    for record in _records(today):
        store.write(f"approved/{record.account.slug}.json", to_json(record.model_dump(mode="json")))


class SampleOffice365:
    def pull(self, account: AccountInfo, context: Context) -> Pulled:
        name = account.name
        samples = [
            ("outlook", f"Email about {name} renewal", 3, f"Hi team, {name} would like to discuss the renewal before the end of next quarter. They are pleased with the support so far."),
            ("teams", "Teams chat, delivery team", 6, f"The {name} team is concerned about a delay to the Frankfurt cross-connects."),
            ("outlook", f"Email about {name} capacity", 210, f"{name} asked about additional capacity in Singapore."),
        ]  # fmt: skip
        return Pulled(
            messages=[
                Message(str(n), text, context.today - timedelta(days=days), _src(system, label))
                for n, (system, label, days, text) in enumerate(samples)
            ],
            notes=["Sample messages; no real mailbox was read"],
        )


class SampleClari:
    def pull(self, account: AccountInfo, context: Context) -> Pulled:
        fact = Fact(
            kind="opportunity", key="interconnection upgrade", title="Interconnection upgrade",
            value="Proposal · amount 480000", observed_on=context.today, due=context.today + timedelta(days=60),
            source=_src("clari", "opportunity"),
        )  # fmt: skip
        return Pulled(facts=[fact], notes=["Sample opportunity; Clari was not contacted"])


def browser_sample(today: date) -> dict[str, Any]:
    """The same samples for the browser version. The page moves the dates and fills in {name}."""
    account, context = AccountInfo(slug="any", name="{name}"), Context(Settings(), today=today)
    record = Record(account=account)
    return {
        "built": today.isoformat(),
        "records": [r.model_dump(mode="json") for r in _records(today)],
        "messages": [
            {"id": m.id, "text": m.text, "sent_on": m.sent_on.isoformat(), "source": m.source.model_dump()}
            for m in SampleOffice365().pull(account, context).messages
        ],
        "clari": [f.model_dump(mode="json") for f in SampleClari().pull(account, context).facts],
        "copilot": [
            {"account": "{name}", "kind": "person", "key": "sam okafor", "title": "Sam Okafor", "value": "Head of Data Centre Strategy", "senior": True, "date": (today - timedelta(days=5)).isoformat(), "source": "Sample: planning call", "url": "https://example.com/planning-call"},
            {"account": "{name}", "kind": "commitment", "key": "power study", "title": "Share the power study", "value": "Promised to {name} on the planning call", "due": (today + timedelta(days=12)).isoformat(), "date": (today - timedelta(days=5)).isoformat(), "source": "Sample: planning call"},
            {"account": "{name}", "section": "opportunity", "record": "", "fields": {"name": "{name} regional expansion", "stage": "Technical Discovery", "lead": "Jordan Blake", "rfs": (today + timedelta(days=210)).isoformat(), "description": "Two new halls in Europe for training and inference."}, "date": (today - timedelta(days=4)).isoformat(), "source": "Sample: requirements document", "url": "https://example.com/requirements"},
            {"account": "{name}", "section": "site", "record": "FRA01", "fields": {"city": "Frankfurt", "country": "Germany", "region": "EMEA", "load": 1200, "racks": 40, "avgDensity": 30, "rfs": (today + timedelta(days=210)).isoformat(), "cooling": "Direct liquid cooling to the rack"}, "date": (today - timedelta(days=4)).isoformat(), "source": "Sample: requirements document", "url": "https://example.com/requirements"},
            {"account": "{name}", "section": "site", "record": "LON02", "fields": {"city": "London", "country": "United Kingdom", "region": "EMEA", "load": 800, "racks": 32}, "date": (today - timedelta(days=4)).isoformat(), "source": "Sample: requirements document", "url": "https://example.com/requirements"},
            {"account": "{name}", "section": "requirement", "record": "Power", "fields": {"global": "A and B feeds to every rack"}, "date": (today - timedelta(days=4)).isoformat(), "source": "Sample: requirements document", "url": "https://example.com/requirements"},
            {"account": "{name}", "section": "task", "record": "Send the revised floor plan", "fields": {"owner": "Jordan Blake", "priority": "High", "status": "In Progress", "due": (today + timedelta(days=9)).isoformat()}, "date": (today - timedelta(days=5)).isoformat(), "source": "Sample: planning call"},
        ],
        "research": [f.model_dump(mode="json") for f in research(record, today)],
    }  # fmt: skip


def connector(name: str):
    return {"office365": SampleOffice365, "clari": SampleClari}.get(name, lambda: load_connector(name))()


def research(record: Record, today: date) -> list[Fact]:
    name = record.account.name
    return [
        Fact(kind="news", key="regional expansion", title=f"{name} announces regional expansion", value="Plans two new European regions next year", sentiment=0.3, observed_on=today - timedelta(days=14), source=_src("web", "press release")),
        Fact(kind="news", key="old funding round", title=f"{name} completes funding round", value="Growth funding for new products", observed_on=today - timedelta(days=400), source=_src("web", "news article")),
    ]  # fmt: skip
