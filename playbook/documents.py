"""PowerPoint and Word account plans, built only from approved data."""

from __future__ import annotations

import io
from datetime import date

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from pptx import Presentation
from pptx.dml.color import RGBColor as PptColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR
from pptx.util import Inches
from pptx.util import Pt as PptPt

from .checks import is_stale
from .models import Fact, Record
from .scoring import WEIGHTS, score

NAVY, BLUE, TEAL, INK, MUTED, PALE = "153A5B", "226FA5", "2BB7C8", "172234", "667085", "EEF3F8"
PART_NAMES = {
    "engagement": "Engagement", "sentiment": "Sentiment", "stakeholders": "Stakeholder coverage",
    "commercial": "Commercial momentum", "risk": "Risk position", "delivery": "Action delivery",
}  # fmt: skip
Table = tuple[str, list[str], list[list[str]], list[float], str]


def _short(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 3].rsplit(" ", 1)[0] + "..."


def _day(value: date | None) -> str:
    return f"{value.day} {value:%b %Y}" if value else "Not dated"


def _seen(fact: Fact, today: date) -> str:
    return _day(fact.observed_on) + (" (check: old)" if is_stale(fact, today) else "")


def _facts(record: Record, *kinds: str) -> list[Fact]:
    found = [f for f in record.facts if f.kind in kinds]
    return sorted(found, key=lambda f: f.observed_on or date.min, reverse=True)


def _summary(record: Record, today: date) -> list[str]:
    result = score(record, today)
    lines = []
    if result.value is None:
        lines.append(f"The relationship score needs more data: {result.coverage}% of its inputs are covered so far.")
    else:
        lines.append(
            f"The relationship scores {result.value} out of 100 ({result.band.lower()}), "
            f"based on {result.coverage}% of the inputs."
        )
        known = {k: v for k, v in result.parts.items() if v is not None}
        best, worst = max(known, key=known.get), min(known, key=known.get)
        if known[best] != known[worst]:
            lines.append(
                f"{PART_NAMES[best]} is the strongest area ({known[best]}); "
                f"{PART_NAMES[worst].lower()} is the weakest ({known[worst]})."
            )
    scored = [h for h in record.history if isinstance(h.get("score"), int)]
    if len(scored) > 1:
        change = scored[-1]["score"] - scored[0]["score"]
        lines.append(f"The score has moved {change:+d} since {_day(date.fromisoformat(scored[0]['date'][:10]))}.")
    high = [f for f in _facts(record, "risk") if f.severity == "High"]
    if high:
        lines.append(f"High-severity risk: {high[0].title}. {_short(high[0].value, 130)}")
    waiting = [a for a in record.actions if a.status != "Done"]
    late = [a for a in waiting if a.due and a.due < today]
    lines.append(f"Open actions: {len(waiting)}" + (f", of which overdue: {len(late)}." if late else "."))
    return lines


def _tables(record: Record, today: date) -> list[Table]:
    order = {"High": 0, "Medium": 1, "Low": 2}
    tables: list[Table] = [
        (
            "Stakeholders", ["Name", "Role", "Level", "Last confirmed"],
            [[f.title, f.value, "Senior" if f.senior else "Working level", _seen(f, today)] for f in _facts(record, "person")],
            [3, 5, 2, 2.4], "No contacts have been approved yet.",
        ),
        (
            "Opportunities and commitments", ["Item", "Position", "Due", "Last confirmed"],
            [[f.title, f.value, _day(f.due) if f.due else "Not set", _seen(f, today)] for f in _facts(record, "opportunity", "commitment")],
            [3.2, 5.2, 1.7, 2.3], "No opportunities have been approved yet.",
        ),
        (
            "Risks", ["Risk", "Severity", "Position", "Last confirmed"],
            [[f.title, f.severity or "Medium", f.value, _seen(f, today)] for f in sorted(_facts(record, "risk"), key=lambda f: order[f.severity or "Medium"])],
            [3.2, 1.4, 5.5, 2.3], "No risks have been approved. That may mean they have not been recorded.",
        ),
        (
            "Action plan", ["Action", "Why", "Owner", "Due", "Status"],
            [
                [a.title, a.why, a.owner or "To assign", _day(a.due) if a.due else "Not set", a.status]
                for a in sorted(record.actions, key=lambda a: (a.status == "Done", order[a.priority], a.due or date.max))
            ],
            [3.4, 4.6, 1.6, 1.5, 1.4], "No actions have been approved yet.",
        ),
        (
            "Recent contact and company news", ["Date", "What happened", "Detail"],
            [[_seen(f, today), f.title, f.value] for f in _facts(record, "interaction", "news", "metric", "profile")],
            [2.3, 4.4, 5.7], "No recent contact or news has been approved yet.",
        ),
    ]  # fmt: skip
    finished = [a for a in record.actions if a.status == "Done"]
    if finished:
        tables.insert(
            4,
            (
                "Completed actions and score movement", ["Action", "Outcome", "Score before", "Score after"],
                [
                    [a.title, a.outcome or "Not recorded", *("n/a" if s is None else str(s) for s in (a.baseline_score, a.result_score))]
                    for a in finished
                ],
                [4, 5, 1.7, 1.7], "",
            ),
        )  # fmt: skip
    return tables


def _sources(record: Record) -> list[list[str]]:
    return [[f.title, f.source.label, _day(f.observed_on), f.source.url or "No link"] for f in record.facts]


# --- PowerPoint -------------------------------------------------------------


def _color(value: str) -> PptColor:
    return PptColor.from_string(value)


def _text(slide, x, y, w, h, text, size, color=INK, bold=False, anchor=MSO_ANCHOR.TOP):
    frame = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)).text_frame
    frame.word_wrap, frame.vertical_anchor = True, anchor
    for index, line in enumerate(text if isinstance(text, list) else [text]):
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        paragraph.space_after = PptPt(8 if isinstance(text, list) else 0)
        run = paragraph.add_run()
        run.text = line
        run.font.size, run.font.bold, run.font.name = PptPt(size), bold, "Calibri"
        run.font.color.rgb = _color(color)


def _box(slide, x, y, w, h, color):
    shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    shape.fill.solid()
    shape.fill.fore_color.rgb = _color(color)
    shape.line.fill.background()
    shape.shadow.inherit = False


def _slide(deck, title: str):
    slide = deck.slides.add_slide(deck.slide_layouts[5])
    holder = slide.shapes.title
    holder.left, holder.top, holder.width, holder.height = Inches(0.6), Inches(0.35), Inches(12.1), Inches(0.8)
    holder.text_frame.text = title
    holder.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    paragraph = holder.text_frame.paragraphs[0]
    paragraph.alignment = 1
    paragraph.font.size, paragraph.font.bold, paragraph.font.name = PptPt(28), True, "Calibri"
    paragraph.font.color.rgb = _color(NAVY)
    return slide


def _ppt_table(slide, head, rows, widths, top):
    total = sum(widths)
    shape = slide.shapes.add_table(len(rows) + 1, len(head), Inches(0.6), Inches(top), Inches(12.1), Inches(0.4))
    table = shape.table
    for column, width in zip(table.columns, widths, strict=True):
        column.width = Inches(12.1 * width / total)
    for r, row in enumerate([head, *rows]):
        table.rows[r].height = Inches(0.4)
        for c, value in enumerate(row):
            cell = table.cell(r, c)
            cell.fill.solid()
            cell.fill.fore_color.rgb = _color(NAVY if r == 0 else PALE if r % 2 == 0 else "FFFFFF")
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            cell.text_frame.text = value
            font = cell.text_frame.paragraphs[0].font
            font.size, font.name, font.bold = PptPt(12), "Calibri", r == 0
            font.color.rgb = _color("FFFFFF" if r == 0 else INK)


def _fit_rows(rows: list[list[str]], widths: list[float]) -> list[list[list[str]]]:
    """Split rows into slides by estimated height, so no table runs off the page."""
    total = sum(widths)
    pages: list[list[list[str]]] = [[]]
    used = 0.0
    for row in rows:
        short = [_short(value, 150) for value in row]
        lines = max(-(-len(v) // max(1, int(12.1 * w / total * 12.5))) for v, w in zip(short, widths, strict=True))
        height = 0.17 + 0.21 * max(1, lines)
        if pages[-1] and used + height > 4.9:
            pages.append([])
            used = 0.0
        pages[-1].append(short)
        used += height
    return pages


def build_pptx(record: Record, today: date) -> bytes:
    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
    deck.core_properties.title = f"{record.account.name} account plan"
    deck.core_properties.author = "Account Playbook"
    result = score(record, today)

    cover = deck.slides.add_slide(deck.slide_layouts[6])
    _box(cover, 0, 0, 13.333, 7.5, NAVY)
    _box(cover, 0.8, 3.95, 1.4, 0.07, TEAL)
    _text(cover, 0.7, 2.1, 11.8, 1.7, record.account.name, 48, "FFFFFF", True, MSO_ANCHOR.BOTTOM)
    _text(cover, 0.7, 4.2, 11.8, 0.6, "Account plan", 26, "FFFFFF")
    _text(cover, 0.7, 4.85, 11.8, 0.5, f"{_day(today)}. Approved information only.", 16, "C9DCEB")

    slide = _slide(deck, "Where the relationship stands")
    _box(slide, 0.6, 1.45, 3.2, 2.3, NAVY)
    _text(
        slide,
        0.6,
        1.55,
        3.2,
        1.3,
        "TBD" if result.value is None else str(result.value),
        60,
        "FFFFFF",
        True,
        MSO_ANCHOR.MIDDLE,
    )
    _text(slide, 0.6, 2.95, 3.2, 0.6, result.band, 18, "FFFFFF")
    for shape in list(slide.shapes)[-2:]:
        for paragraph in shape.text_frame.paragraphs:
            paragraph.alignment = 2
    _text(slide, 4.2, 1.4, 8.5, 2.5, _summary(record, today), 16)
    for index, (key, name) in enumerate(PART_NAMES.items()):
        x, y = 0.6 + (index % 2) * 6.2, 4.3 + (index // 2) * 0.85
        value = result.parts[key]
        _text(slide, x, y, 2.6, 0.4, name, 14, INK, True)
        _box(slide, x + 2.65, y + 0.12, 2.4, 0.18, "DFE6EE")
        if value:
            _box(slide, x + 2.65, y + 0.12, 2.4 * value / 100, 0.18, BLUE)
        _text(
            slide, x + 5.1, y, 0.9, 0.4, "No data" if value is None else str(value), 13, MUTED if value is None else INK
        )

    for title, head, rows, widths, empty in _tables(record, today):
        if not rows:
            _text(_slide(deck, title), 0.6, 1.5, 12, 1, empty, 18, MUTED)
            continue
        pages = _fit_rows(rows, widths)
        for number, page in enumerate(pages, start=1):
            _ppt_table(
                _slide(deck, title + (f" ({number} of {len(pages)})" if len(pages) > 1 else "")),
                head,
                page,
                widths,
                1.4,
            )

    rows = [row[:3] for row in _sources(record)]
    for page in _fit_rows(rows, [4.5, 5.5, 2]) if rows else []:
        _ppt_table(_slide(deck, "Sources"), ["Information", "Source", "Dated"], page, [4.5, 5.5, 2], 1.4)

    out = io.BytesIO()
    deck.save(out)
    return out.getvalue()


# --- Word -------------------------------------------------------------------


def _shade(cell, color: str) -> None:
    shade = OxmlElement("w:shd")
    shade.set(qn("w:val"), "clear")
    shade.set(qn("w:fill"), color)
    cell._tc.get_or_add_tcPr().append(shade)


def _word_table(doc, head, rows, widths) -> None:
    total = sum(widths)
    table = doc.add_table(rows=1, cols=len(head))
    table.style, table.autofit = "Table Grid", False
    header = OxmlElement("w:tblHeader")
    table.rows[0]._tr.get_or_add_trPr().append(header)
    for column, width in zip(table.columns, widths, strict=True):
        column.width = Cm(25.7 * width / total)
    for _ in rows:
        table.add_row()
    for r, row in enumerate([head, *rows]):
        table.rows[r]._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        for c, value in enumerate(row):
            cell = table.cell(r, c)
            cell.width = Cm(25.7 * widths[c] / total)
            run = cell.paragraphs[0].add_run(value)
            run.font.size = Pt(9.5)
            if r == 0:
                run.bold = True
                run.font.color.rgb = RGBColor.from_string("FFFFFF")
                _shade(cell, NAVY)
    doc.add_paragraph()


def build_docx(record: Record, today: date) -> bytes:
    doc = Document()
    section = doc.sections[0]
    section.orientation = WD_ORIENT.LANDSCAPE
    section.page_width, section.page_height = Cm(29.7), Cm(21)
    section.left_margin = section.right_margin = Cm(2)
    section.top_margin = section.bottom_margin = Cm(1.8)
    doc.core_properties.title = f"{record.account.name} account plan"
    doc.core_properties.author = "Account Playbook"
    doc.styles["Normal"].font.name = "Calibri"
    doc.styles["Normal"].font.size = Pt(11)
    for name in ("Title", "Heading 1"):
        font = doc.styles[name].font
        font.name, font.color.rgb = "Calibri", RGBColor.from_string(NAVY)
        # Theme fonts override the named font, so drop them.
        fonts = doc.styles[name].element.rPr.rFonts
        for key in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
            fonts.attrib.pop(qn(key), None)

    doc.add_heading(f"{record.account.name} account plan", 0)
    doc.add_paragraph(f"{_day(today)}. Approved information only.")
    doc.add_heading("Where the relationship stands", 1)
    for line in _summary(record, today):
        doc.add_paragraph(line, style="List Bullet")
    result = score(record, today)
    _word_table(
        doc,
        ["Part of the score", "Weight", "Result"],
        [
            [n, f"{WEIGHTS[k]}%", "No data" if result.parts[k] is None else f"{result.parts[k]} / 100"]
            for k, n in PART_NAMES.items()
        ],
        [6, 2, 3],
    )
    for title, head, rows, widths, empty in _tables(record, today):
        doc.add_heading(title, 1)
        if rows:
            _word_table(doc, head, rows, widths)
        else:
            doc.add_paragraph(empty)
    if record.facts:
        doc.add_heading("Sources", 1)
        _word_table(doc, ["Information", "Source", "Dated", "Link"], _sources(record), [4, 4.5, 2, 5])
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()
