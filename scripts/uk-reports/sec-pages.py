"""Turns Form 20-F reports saved from sec.gov (<id>.htm) into text split by the report's own page numbers.

    python3 sec-pages.py <folder with the .htm and url-<id>.txt files> <text folder>

sec.gov asks automated visitors for a contact email, so a person has to start those downloads.
"""
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

# How each report prints its page number, and whether that sits before ("start") or after ("end") the page's text.
FOOTERS = {
    "british-american-tobacco": (r"(\d{1,3})\s+British American Tobacco p\.l\.c\. Form 20-F 2025|British American Tobacco p\.l\.c\. Form 20-F 2025\s+(\d{1,3})", "start"),
    "haleon": (r"(\d{1,3})\s+Haleon Annual Report and Form 20-F 2025|Haleon Annual Report and Form 20-F 2025\s+(\d{1,3})", "end"),
    "national-grid": (r"National Grid plc\s+Annual Report and Accounts 2025/26\s+(\d{1,3})", "start"),
    "rio-tinto": (r"Annual Report on Form 20-F 2025\s+(\d{1,3})\s+riotinto\.com|(\d{1,3})\s+Annual Report on Form 20-F 2025", "start"),
    "unilever": (r"Unilever Annual Report on Form 20-F 2025\s+(\d{1,3})\b|(\d{1,3})\s+Unilever Annual Report on Form 20-F 2025", "start"),
}


class Text(HTMLParser):
    blocks = {"div", "p", "tr", "table", "li", "h1", "h2", "h3", "h4", "br", "hr"}
    hidden = {"script", "style", "ix:header"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        self.skip += tag in self.hidden
        self.out.append("\n" if tag in self.blocks else "  " if tag in {"td", "th"} else "")

    def handle_endtag(self, tag):
        self.skip -= tag in self.hidden
        self.out.append("\n" if tag in self.blocks else "")

    def handle_data(self, data):
        if not self.skip:
            self.out.append(re.sub(r"[\s\u200b]+", " ", data))


def pages(text, pattern, place):
    marks, last = [], 0
    for found in re.finditer(pattern, text):
        number = int(next(group for group in found.groups() if group))
        if last < number <= last + 4:  # skips the same words where they are not a page number
            marks.append((found.start(), number))
            last = number
    split = [""] * (last or 1)
    edges = [0, *(at for at, _ in marks), len(text)]
    for index, (_, number) in enumerate(marks):
        first = index + 1 if place == "start" else index
        split[number - 1] = text[edges[first]:edges[first + 1]]
    return split


source, target = map(Path, sys.argv[1:3])
for name, (pattern, place) in FOOTERS.items():
    parser = Text()
    parser.feed((source / f"{name}.htm").read_text(errors="ignore"))
    text = re.sub(r"\s*\n\s*", "\n", "".join(parser.out))
    split = pages(text, pattern, place)
    (target / f"{name}.txt").write_text("\f".join(split))
    (target / f"{name}.url").write_text((source / f"url-{name}.txt").read_text().strip())
    print(name, len(split), "pages")
