#!/usr/bin/env python3
"""Compares the PDF glyph live test's captures with PDFium (pypdfium2), with the pdf.js fork's own check
(test/pdfium_subst/compare.py: ink ratio 0.9-1.1, centroid 1.5 px, ink box 3 px per text box).

Each capture: {"name", "png", "pdf", "page", "boxes", "scale"}. The PDFium render is made at the scale pdf.js
drew at, with the fork's "no system fonts" setup (render_pdfium.py), and cropped or
padded with white to the capture's size. Exits non-zero when any capture fails.

Usage: app_compare.py TEST_DIR CAPTURES.json FORK_SUBST_DIR
"""
import json
import os
import subprocess
import sys

import pypdfium2 as pdfium
from PIL import Image

test_dir, captures_path, fork_dir = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, fork_dir)
import render_pdfium  # noqa: E402

render_pdfium.install_empty_font_info()
with open(captures_path) as f:
    captures = json.load(f)
failed = []
docs = {}
for cap in captures:
    doc = docs.get(cap["pdf"]) or docs.setdefault(cap["pdf"], pdfium.PdfDocument(os.path.join(test_dir, cap["pdf"])))
    page = doc[cap["page"]]
    shot = Image.open(os.path.join(test_dir, cap["png"])).convert("RGB")
    w, h = shot.size
    # The scale pdf.js drew at (the canvas size is rounded, so its width / page width is not exact).
    scale = cap["scale"]
    ref = page.render(scale=scale, optimize_mode="lcd").to_pil().convert("RGB")
    canvas = Image.new("RGB", (w, h), "white")
    canvas.paste(ref.crop((0, 0, min(w, ref.width), min(h, ref.height))), (0, 0))
    ref_path = os.path.join(test_dir, f"{cap['name']}.pdfium.png")
    canvas.save(ref_path)
    print(f"\n=== {cap['name']}: {cap['pdf']} page {cap['page'] + 1}, capture {w}x{h}, scale {scale:.4f}, "
          f"PDFium render {ref.width}x{ref.height}", flush=True)
    r = subprocess.run([sys.executable, os.path.join(fork_dir, "compare.py"), os.path.join(test_dir, cap["png"]),
                        ref_path, os.path.join(test_dir, cap["boxes"]), str(cap["page"]), str(scale), "0", "1"])
    if r.returncode:
        failed.append(cap["name"])
print(f"\nRESULT compare: {len(captures) - len(failed)} of {len(captures)} captures match PDFium"
      + (f"; failed: {', '.join(failed)}" if failed else ""))
sys.exit(1 if failed or not captures else 0)
