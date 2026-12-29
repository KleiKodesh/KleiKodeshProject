"""diagnose.py DRIVER OURS.dll THEIRS.dll PDF_DIR WORK: which pages' text differs, on which lines, and is /Direction /R2L the cause.
Lines holding Hebrew are never printed, only their length."""
import difflib
import glob
import os
import subprocess
import sys

from pypdf import PdfReader

driver, ours, theirs, root, work = map(os.path.abspath, sys.argv[1:6])
os.makedirs(work, exist_ok=True)

def dump(dll, pdf, tag):
    out = os.path.join(work, tag)
    r = subprocess.run([driver, dll, "dump", out, pdf], capture_output=True, text=True, timeout=300)
    if r.returncode:
        sys.exit(f"{pdf}: {r.stdout}")
    data, pages, at = open(out + ".txt", "rb").read(), [], 0
    for line in open(out + ".tsv"):
        n = int(line.split("\t")[3]) * 2
        pages.append(data[at:at + n].decode("utf-16-le", "replace").rstrip("\0"))
        at += n
    return pages

hebrew = lambda s: any("\u0590" <= c <= "\u07ff" or "\ufb1d" <= c <= "\ufdff" for c in s)
show = lambda s: f"<Hebrew in the line, {len(s)} characters>" if hebrew(s) else repr(s)

def tiny(path, r2l):
    text = b"BT /F1 12 Tf 50 700 Td (Page 12 of the book, see 34) Tj 0 -20 Td (1880.) Tj ET"
    objs = [b"<</Type/Catalog/Pages 2 0 R" + (b"/ViewerPreferences<</Direction/R2L>>" if r2l else b"") + b">>",
            b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(text), text), b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, at = b"%PDF-1.4\n", []
    for i, o in enumerate(objs):
        at.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i + 1, o)
    x = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % a for a in at)
    open(path, "wb").write(out + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % x)

print("## Same tiny page, with and without the right-to-left mark")
for r2l in (False, True):
    p = os.path.join(work, f"tiny-{r2l}.pdf")
    tiny(p, r2l)
    a, b = dump(ours, p, "a"), dump(theirs, p, "b")
    print(f"- R2L {r2l}: {'same' if a == b else 'DIFFERS'}; ours {a[0]!r}; theirs {b[0]!r}")
print("## Books")
counts = {}
for p in sorted(glob.glob(os.path.join(root, "*.pdf"))):
    try:
        mark = (PdfReader(p).trailer["/Root"].get_object().get("/ViewerPreferences") or {}).get_object().get("/Direction") if \
            PdfReader(p).trailer["/Root"].get_object().get("/ViewerPreferences") else None
    except Exception as e:
        mark = f"unread ({type(e).__name__})"
    a, again, b = dump(ours, p, "a"), dump(ours, p, "a2"), dump(theirs, p, "b")
    if a != again:
        print(f"- {os.path.basename(p)}: ours differs from itself")
    bad = [i for i, (x, y) in enumerate(zip(a, b)) if x != y]
    c = counts.setdefault(str(mark), [0, 0, 0, 0])
    for k, v in enumerate((1, len(a), bool(bad), len(bad))):
        c[k] += v
    for i in bad:
        print(f"- {os.path.basename(p)} page {i + 1}, Direction {mark}, same characters: {sorted(a[i]) == sorted(b[i])}")
        x, y = a[i].split("\r\n"), b[i].split("\r\n")
        for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, x, y, False).get_opcodes():
            if op != "equal":
                print(f"  - ours {[show(s) for s in x[i1:i2]][:3]} / theirs {[show(s) for s in y[j1:j2]][:3]}")
print("## By mark: files, pages, files that differ, pages that differ")
for k, v in counts.items():
    print(f"- {k}: {v}")
