"""Render a UTF-8 report payload from stdin to a self-contained PDF on stdout."""
import json
import os
import sys
from collections import Counter
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer


def register_fonts():
    if os.name == "nt":
        root = Path(os.environ["WINDIR"]) / "Fonts"
        files = [root / "arial.ttf", root / "arialbd.ttf"]
    else:
        root = Path("/usr/share/fonts/truetype/dejavu")
        files = [root / "DejaVuSans.ttf", root / "DejaVuSans-Bold.ttf"]
    for name, file in zip(["Body", "Bold"], files):
        pdfmetrics.registerFont(TTFont(name, str(file)))


ink = colors.HexColor("#183844")
muted = colors.HexColor("#526971")
green = colors.HexColor("#117C72")
palette = {"DONE": "#117C72", "IN_PROGRESS": "#D99C35", "TODO": "#9BAFBB",
           "REVIEW": "#8269AE", "BLOCKED": "#B55642", "CANCELLED": "#68737A", "BACKLOG": "#527FA0"}


class Overview(Flowable):
    def __init__(self, data):
        super().__init__()
        self.data = data
        self.height = 192

    def wrap(self, width, height):
        self.width = width
        return width, self.height

    def draw(self):
        c, w = self.canv, self.width
        items, entries = self.data["items"], self.data["entries"]
        counts = Counter(item["status"] for item in items)
        total = len(items)
        c.setFillColor(colors.HexColor("#EAF3F0"))
        c.roundRect(0, 112, w, 76, 8, fill=1, stroke=0)
        for i, (name, value) in enumerate([("Задач", total), ("Готово", counts["DONE"]),
                                            ("Записей", len(entries)), ("Фото", sum(e["photo"] for e in entries))]):
            x = 15 + i * w / 4
            c.setFillColor(ink)
            c.setFont("Bold", 24)
            c.drawString(x, 149, str(value))
            c.setFont("Body", 10)
            c.drawString(x, 128, name)
        c.setFillColor(ink)
        c.setFont("Bold", 11)
        c.drawString(0, 90, "Распределение задач по статусам")
        percentage = round(100 * counts["DONE"] / total) if total else 0
        c.drawRightString(w, 90, f"Готово {percentage}%")
        x = 0
        c.setFillColor(colors.HexColor("#E0E7E8"))
        c.rect(0, 67, w, 12, fill=1, stroke=0)
        active = [key for key in palette if counts[key]]
        for i, key in enumerate(active):
            width = w * counts[key] / total
            c.setFillColor(colors.HexColor(palette[key]))
            c.rect(x, 67, width, 12, fill=1, stroke=0)
            x += width
            lx, ly = (i % 3) * w / 3, 50 - (i // 3) * 17
            c.circle(lx + 3, ly + 3, 3, fill=1, stroke=0)
            c.setFillColor(muted)
            c.setFont("Body", 9)
            c.drawString(lx + 12, ly, f'{self.data["labels"][key]} · {counts[key]}')
        if not active:
            c.setFillColor(muted)
            c.setFont("Body", 10)
            c.drawString(0, 48, "В периоде нет задач.")


def paragraph(value, size=10, bold=False, color=ink, after=5, keep=False):
    style = ParagraphStyle("line", fontName="Bold" if bold else "Body", fontSize=size,
                           leading=size * 1.4, textColor=color, spaceAfter=after, keepWithNext=keep)
    return Paragraph(escape(str(value)).replace("\n", "<br/>"), style)


def render(data, output):
    register_fonts()
    doc = SimpleDocTemplate(output, pagesize=A4, leftMargin=44, rightMargin=44,
                            topMargin=52, bottomMargin=48, title=data["title"], author="Ordexa")
    story = [paragraph(data["title"], 27, True, after=1),
             paragraph(data["from"] + "  —  " + data["to"], 12, color=muted, after=12), Overview(data)]
    for section in data.get("sections", []):
        story.append(paragraph(section["title"], 13, True, keep=True))
        for line in section["lines"]:
            story.append(paragraph("• " + line))
        story.append(Spacer(1, 5))
    for title, rows in [("Задачи за период", data["items"]), ("Журнал работ", data["entries"])]:
        story.append(paragraph(title, 16, True, after=8, keep=True))
        if not rows:
            story.append(paragraph("Записей за период нет.", color=muted))
        day = None
        for row in rows:
            if row["day"] != day:
                day = row["day"]
                story.append(paragraph(".".join(reversed(day.split("-"))), 10, True, green, keep=True))
            if "number" in row:
                story.append(paragraph(f'#{row["number"]}   {row["title"]}  ·  {data["labels"][row["status"]]}'))
            else:
                attachment = " · фото" if row["photo"] else ""
                story.append(paragraph(row["author"] + attachment, 9, True, muted, after=2, keep=bool(row["text"])))
                if row["text"]:
                    story.append(paragraph(row["text"]))
        story.append(Spacer(1, 10))

    def frame(c, _doc):
        w, h = A4
        c.setFont("Bold", 9)
        c.setFillColor(green)
        c.drawString(50, h - 31, "ORDEXA")
        c.setStrokeColor(colors.HexColor("#C4D5D5"))
        c.line(50, 37, w - 50, 37)
        c.setFont("Body", 8)
        c.setFillColor(muted)
        c.drawString(50, 23, data["title"])
        c.drawRightString(w - 50, 23, str(c.getPageNumber()))

    doc.build(story, onFirstPage=frame, onLaterPages=frame)


if __name__ == "__main__":
    render(json.load(sys.stdin), sys.stdout.buffer)
