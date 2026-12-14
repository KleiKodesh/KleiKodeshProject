#!/usr/bin/env python3
"""A Hebrew test PDF for the PDF glyph live test: an embedded TrueType Hebrew font (subset by fpdf2),
a few lines of plain everyday words, and its boxes JSON (compare.py's format). The text is never printed.

Usage: make_hebrew.py OUT_DIR FONT.ttf
"""
import json
import os
import sys

from fpdf import FPDF

out_dir, font = sys.argv[1], sys.argv[2]
W, H = 595, 842
# Everyday words only (house, book, new, big, table, window, light, road), as code points.
WORDS = ["בית", "ספר", "חדש", "גדול",
         "שולחן", "חלון", "אור", "דרך"]
pdf = FPDF(unit="pt", format=(W, H))
pdf.add_page()
pdf.add_font("heb", fname=font)
boxes = []
y = 60
for i, size in enumerate((12, 18, 28, 40)):
    pdf.set_font("heb", size=size)
    words = WORDS[i:] + WORDS[:i]
    # The whole line inside its box (drawn at x 40..W-60, box x 30..W-30): a line that runs past the box edge or off the page compares
    # partial glyphs, which move with the canvas size rounding.
    while pdf.get_string_width(" ".join(words)) > W - 100:
        words.pop()
    line = " ".join(words)
    pdf.text(40, y, line)
    # PDF units, y up: from just above the ascent to below the descent.
    boxes.append({"label": f"hebrew {size}pt", "x0": 30, "x1": W - 30, "y0": H - y - size * 0.45, "y1": H - y + size * 1.15})
    y += size * 2.2
pdf.output(os.path.join(out_dir, "hebrew.pdf"))
with open(os.path.join(out_dir, "hebrew_boxes.json"), "w") as f:
    json.dump({"pages": [{"page": [W, H], "boxes": boxes}]}, f, indent=1)
print("hebrew.pdf written:", len(boxes), "lines")
