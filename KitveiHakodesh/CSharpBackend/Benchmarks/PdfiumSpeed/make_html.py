"""Hebrew test page for a browser or LibreOffice to print to PDF: make_html.py OUT.html FONT. Everyday words only. Seeded."""
import random
import sys

W = ("בית ספר חדש גדול שולחן חלון אור דרך מים לחם גן נהר עץ אבן ילד עיר שוק רחוב מורה תלמיד שאלה תשובה פרק דף שורה "
     "מילה מספר בוקר ערב יום לילה שנה חודש שבוע כתב").split()
r = random.Random(5)
out = [f'<!DOCTYPE html><html dir=rtl><meta charset=utf-8><style>body{{font:11pt "{sys.argv[2]}";text-align:justify}}</style>']
for _ in range(300):
    out.append("<h3>" + " ".join(r.choices(W, k=4)) + "</h3><p>" + " ".join(
        ("<b>%s</b>" % w if r.random() < .05 else w) + r.choice(["", "", "", ",", ":"]) for w in r.choices(W, k=230)) + "</p>")
open(sys.argv[1], "w", encoding="utf-8").write("".join(out))
