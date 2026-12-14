#!/usr/bin/env python3
"""Dense multi-page text PDFs for the PDF speed rig (pdf-perf.mjs): small text in several embedded TrueType
fonts, a non-embedded standard font (PDFium's substitute path) and Hebrew words, ~8000 glyphs per page: dense.pdf (filled text) and dense_ocr.pdf (the same text invisible, render mode 3,
over a grey page-sized fill, like a scanned page with an OCR text layer).
The words are fixed everyday words (never a Divine Name); the text is never printed.

Usage: make_dense.py OUT_DIR PAGES FONT.ttf [FONT.ttf ...]   (the first font must have Hebrew glyphs)
"""
import os
import random
import sys

from fpdf import FPDF

out_dir, pages, fonts = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
W, H = 595, 842
LATIN = ("house book new big table window light road water bread garden river stone paper letter morning "
         "evening market street teacher student question answer chapter page line word number").split()
# Everyday Hebrew words (house, book, new, big, table, window, light, road, water, bread, garden, river), as code points.
HEBREW = ["בית", "ספר", "חדש", "גדול", "שולחן",
          "חלון", "אור", "דרך", "מים", "לחם",
          "גן", "נהר"]

def build(name, invisible):
  rng = random.Random(7)
  pdf = FPDF(unit="pt", format=(W, H))
  pdf.set_auto_page_break(False)
  names = []
  for i, f in enumerate(fonts):
      pdf.add_font(f"f{i}", fname=f)
      names.append(f"f{i}")
  glyphs = 0
  for p in range(pages):
      pdf.add_page()
      if invisible:
          pdf.text_mode = 0
          pdf.set_fill_color(235, 235, 235)
          pdf.rect(0, 0, W, H, style="F")
          pdf.text_mode = 3
      y = 30
      line = 0
      while y < H - 30:
          kind = line % 5
          if kind == 0:
              pdf.set_font("helvetica", size=7.5)  # standard font, not embedded
              words = LATIN
          elif kind == 1:
              pdf.set_font(names[0], size=8.5)  # Hebrew words, embedded font
              words = HEBREW
          else:
              pdf.set_font(names[(line + p) % len(names)], size=7 + (line % 3))
              words = LATIN
          text = []
          while True:
              w = rng.choice(words)
              if pdf.get_string_width(" ".join(text + [w])) > W - 60:
                  break
              text.append(w)
          s = " ".join(text)
          glyphs += len(s)
          pdf.text(30, y, s)
          y += 10.5
          line += 1
  pdf.output(os.path.join(out_dir, name))
  print(f"{name} written: {pages} pages, ~{glyphs // pages} glyphs per page, {len(fonts)} embedded fonts + helvetica")


build("dense.pdf", False)
build("dense_ocr.pdf", True)
