"""Regenerate src/rpgpunk/sheet_layout.json from the blank RTG fillable sheet.

The layout (every form field's page and rectangle) lets pdf_import read *flattened* copies of the
sheet, where the values are plain text: each text fragment is placed into the field whose box it
falls in. Run: uv run python scripts/build_sheet_layout.py "example sheets/RTG-CPR-CharacterSheet-Fillable.pdf"
"""

import json
import sys
from pathlib import Path

from pypdf import PdfReader


def full_name(annot) -> str | None:
    parts = []
    node = annot
    while node is not None:
        t = node.get("/T")
        if t is not None:
            parts.append(str(t))
        parent = node.get("/Parent")
        node = parent.get_object() if parent is not None else None
    return ".".join(reversed(parts)) or None


def main(src: str) -> None:
    reader = PdfReader(src)
    pages = []
    fields = []
    for i, page in enumerate(reader.pages):
        box = [float(v) for v in page.mediabox]
        pages.append({"w": box[2] - box[0], "h": box[3] - box[1]})
        for ref in page.get("/Annots") or []:
            a = ref.get_object()
            if a.get("/Subtype") != "/Widget":
                continue
            name = full_name(a)
            if not name:
                continue
            ft = a.get("/FT") or (a.get("/Parent") and a["/Parent"].get_object().get("/FT"))
            if ft == "/Btn":
                continue  # checkboxes don't print as text
            x0, y0, x1, y1 = (round(float(v), 1) for v in a["/Rect"])
            fields.append({"name": name, "page": i, "rect": [min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)]})
    out = Path(__file__).resolve().parent.parent / "src" / "rpgpunk" / "sheet_layout.json"
    out.write_text(json.dumps({"pages": pages, "fields": fields}, separators=(",", ":")))
    print(f"wrote {len(fields)} fields on {len(pages)} pages to {out}")


if __name__ == "__main__":
    main(sys.argv[1])
