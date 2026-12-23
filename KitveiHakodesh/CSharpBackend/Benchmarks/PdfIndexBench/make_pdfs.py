#!/usr/bin/env python3
"""PDFs for the folder index PDF bench (Program.cs): Hebrew-heavy dense text pages in several sizes, half with the
text invisible over a grey fill (a scanned page's OCR layer), and a few scans without a text layer (blank pages:
the scan probe stops after the first pages). Everyday words only (never a Divine Name). Deterministic (seeded).

Usage: make_pdfs.py OUT_DIR FILES HEBREW_FONT.ttf [LATIN_FONT.ttf ...]
"""
import os
import random
import sys

from fpdf import FPDF

out_dir, files, fonts = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
os.makedirs(out_dir, exist_ok=True)
W, H = 595, 842
HEBREW = ("בית ספר חדש גדול שולחן חלון אור דרך מים לחם גן נהר עץ אבן ילד עיר שוק רחוב מורה תלמיד שאלה "
          "תשובה פרק דף שורה מילה מספר בוקר ערב יום לילה שנה חודש שבוע כתב קול ים הר שדה פרי חלב יין "
          "כסף זהב ברזל נר עט מכתב סוס כלב").split()
LATIN = "house book new big table window light road water bread garden river stone paper letter".split()
SIZES = [6, 18, 40, 90, 160, 12, 30, 60]

def lines_for(pdf, font, size, words, rng, count):
    pdf.set_font(font, size=size)
    out = []
    for _ in range(count):
        text = []
        while True:
            w = rng.choice(words)
            if pdf.get_string_width(" ".join(text + [w])) > W - 60:
                break
            text.append(w)
        out.append(" ".join(text))
    return out

total_pages = 0
for f in range(files):
    rng = random.Random(1000 + f)
    pdf = FPDF(unit="pt", format=(W, H))
    pdf.set_auto_page_break(False)
    names = []
    for i, path in enumerate(fonts):
        pdf.add_font(f"f{i}", fname=path)
        names.append(f"f{i}")
    scan = f % 16 == 15
    invisible = f % 2 == 1
    pages = SIZES[f % len(SIZES)]
    heb = lines_for(pdf, names[0], 10, HEBREW, rng, 120)
    lat = lines_for(pdf, names[(f % (len(names) - 1)) + 1] if len(names) > 1 else names[0], 8, LATIN, rng, 40)
    for p in range(pages):
        pdf.add_page()
        if scan or invisible:
            pdf.text_mode = 0
            pdf.set_fill_color(235, 235, 235)
            pdf.rect(0, 0, W, H, style="F")
        if scan:
            continue
        if invisible:
            pdf.text_mode = 3
        y = 30
        line = 0
        while y < H - 30:
            if line % 6 == 5:
                pdf.set_font(names[(f % (len(names) - 1)) + 1] if len(names) > 1 else names[0], size=8)
                s = rng.choice(lat)
            else:
                pdf.set_font(names[0], size=10)
                s = rng.choice(heb)
            pdf.text(30, y, s)
            y += 12
            line += 1
    pdf.output(os.path.join(out_dir, f"book{f:03}.pdf"))
    total_pages += pages
# one file PDFium cannot read (the failure path: put without text, reported)
with open(os.path.join(out_dir, "broken.pdf"), "wb") as broken:
    broken.write(b"%PDF-1.4\n" + bytes(range(256)) * 64)
print(f"{files} PDFs written, {total_pages} pages, and broken.pdf")
