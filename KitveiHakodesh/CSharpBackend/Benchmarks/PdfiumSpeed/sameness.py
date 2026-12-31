"""sameness.py DRIVER OLD.dll NEW.dll WORK FOLDER...: every page of every PDF, old against new: text, character boxes, drawing.
The differences expected (Pdfium/README.md): lines without a Hebrew letter in a PDF marked right to left, and the same words in another
order in lines with Hebrew letters (counted, and how many of them are the old line turned around), where a punctuation mark may go to the
word on its other side. Anything else fails: a letter, digit or Hebrew word more, less or different.
Then damaged and password-protected copies: both must end alike. Text is never printed."""
import collections
import concurrent.futures as cf
import glob
import os
import random
import re
import subprocess
import sys
import unicodedata

from pypdf import PdfReader, PdfWriter

driver, old, new, work = map(os.path.abspath, sys.argv[1:5])
os.makedirs(work, exist_ok=True)
LETTER = lambda c: c >= "\u0590"   # the shortcut's own limit: a line with none of these is not turned around

def dump(dll, pdf, tag):
    out = os.path.join(work, tag)
    try:
        r = subprocess.run([driver, dll, "dump", out, pdf], capture_output=True, text=True, timeout=240)
        code, said = r.returncode, r.stdout.strip() if r.returncode else ""
    except subprocess.TimeoutExpired:
        code, said = "timeout", ""
    pages = []
    if code == 0:
        data, at = open(out + ".txt", "rb").read(), 0
        for line in open(out + ".tsv"):
            f = line.rstrip("\n").split("\t")
            n = int(f[3]) * 2
            pages.append((f[2], data[at:at + n], f[4], f[5]))
            at += n
    for e in (".txt", ".tsv"):
        if os.path.exists(out + e):
            os.remove(out + e)
    return (code, said), pages

def right_to_left(pdf):
    try:
        v = PdfReader(pdf).trailer["/Root"].get_object().get("/ViewerPreferences")
        return bool(v) and v.get_object().get("/Direction") == "/R2L"
    except Exception:
        return None

def expected(a, b):
    x, y = (t.decode("utf-16-le", "replace").split("\r\n") for t in (a, b))
    return len(x) == len(y) and all(p == q or not any(map(LETTER, p + q)) for p, q in zip(x, y))

def reordered(a, b, r2l):
    """Lines of the same words in another order: (all, of them turned around whole, with punctuation moved); None when anything else differs."""
    x, y = (t.decode("utf-16-le", "replace").rstrip("\0").split("\r\n") for t in (a, b))   # the last page text ends with a NUL
    hebrew = lambda s: sorted(re.findall("[\u05d0-\u05ea]+", s))
    # PDFium writes the sign \u00ae as R beside right-to-left words and as it is beside others
    letters = lambda s: sorted(c for c in unicodedata.normalize("NFKC", s.replace("\u00ae", "R")) if c.isalnum())
    # in a file marked right to left the lines without a Hebrew letter are the other expected difference
    lines = [(p, q) for p, q in zip(x, y) if p != q and not (r2l and not any(map(LETTER, p + q)))]
    if len(x) != len(y) or not all(any(map(LETTER, p)) and hebrew(p) == hebrew(q) and letters(p) == letters(q) for p, q in lines):
        return None
    return len(lines), sum(p.split() == q.split()[::-1] for p, q in lines), sum(sorted(p.split()) != sorted(q.split()) for p, q in lines)

def one(job):
    n, pdf = job
    (ca, a), (cb, b) = dump(old, pdf, f"{n}a"), dump(new, pdf, f"{n}b")
    c = collections.Counter(files=1, pages=len(a), characters=sum(max(0, int(p[0])) for p in a))
    if (ca, a) != (cb, b) and (ca != cb or len(a) != len(b)):
        # does each DLL end the same way every time, and in the same way as the other?
        again = [collections.Counter(str((r[0], len(r[1]))) for r in (dump(dll, pdf, f"{n}r") for _ in range(10))) for dll in (old, new)]
        if again[0] == again[1] and len(again[0]) == 1:
            (ca, a), (cb, b) = dump(old, pdf, f"{n}a"), dump(new, pdf, f"{n}b")
            c["alike 10 times of 10 after one odd end"] += 1
        else:
            return c + collections.Counter({"ends differ": 1}), f"10 times each: {dict(again[0])} / {dict(again[1])}"
    if ca != cb or len(a) != len(b):
        return c + collections.Counter({"ends differ": 1}), f"{ca} / {cb}, pages {len(a)} / {len(b)}"
    if ca[0] != 0:
        c["refused by both"] += 1
        return c, None
    r2l, why = right_to_left(pdf), None
    c["files marked right to left"] += r2l is True
    for i, (p, q) in enumerate(zip(a, b)):
        if p[3] != q[3]:
            c["drawing differs"] += 1
            why = f"page {i + 1} is drawn differently"
        if p[1] != q[1] or p[2] != q[2]:
            if r2l and expected(p[1], q[1]):
                c["expected text fix, pages"] += 1
            elif p[1] != q[1] and (lines := reordered(p[1], q[1], r2l)):
                c["words in order, pages"] += 1
                c["words in order, lines"] += lines[0]
                c["of them turned around whole"] += lines[1]
                c["of them with punctuation moved"] += lines[2]
            else:
                c["UNEXPECTED text or boxes, pages"] += 1
                why = f"page {i + 1}: text {'same' if p[1] == q[1] else 'differs'}, boxes {'same' if p[2] == q[2] else 'differ'}, marked {r2l}"
    return c, why

def group(name, pdfs):
    total = collections.Counter()
    with cf.ThreadPoolExecutor(3) as pool:
        for pdf, (c, why) in zip(pdfs, pool.map(one, ((f"{name}{i}", p) for i, p in enumerate(pdfs)))):
            total += c
            if why:
                print(f"  - {name} {os.path.basename(pdf)}: {why}")
    print(f"- **{name}**: " + ", ".join(f"{k} {v:,}" for k, v in total.items() if v), flush=True)
    return total["ends differ"] + total["drawing differs"] + total["UNEXPECTED text or boxes, pages"]

bad, small = 0, []
for folder in sys.argv[5:]:
    pdfs = sorted(glob.glob(os.path.join(folder, "*.pdf")))
    if not pdfs:
        sys.exit("no PDFs in " + folder)
    bad += group(os.path.basename(folder), pdfs)
    small += [p for p in pdfs if os.path.getsize(p) < 600_000][:20]
made = {k: os.path.join(work, k) for k in ("damaged", "password")}
for d in made.values():
    os.makedirs(d, exist_ok=True)
rng = random.Random(7)
for n, pdf in enumerate(small):
    data = open(pdf, "rb").read()
    def put(kind, content):
        open(os.path.join(made["damaged"], f"{n:02}-{kind}.pdf"), "wb").write(content)
    for part in (30, 70, 97):
        put(f"cut{part}", data[:len(data) * part // 100])
    for k in range(4):
        b = bytearray(data)
        for _ in range(3 * 4 ** k):
            b[rng.randrange(len(b))] = rng.randrange(256)
        put(f"bytes{k}", bytes(b))
    at = rng.randrange(len(data))
    put("hole", data[:at] + bytes(min(4096, len(data) - at)) + data[at + 4096:])
    for how in ("RC4-128", "AES-128", "AES-256"):
        for kind, user in (("owner", ""), ("user", "secret")):
            try:
                w = PdfWriter(clone_from=pdf)
                w.encrypt(user, "owner", algorithm=how)
                w.write(os.path.join(made["password"], f"{n:02}-{how}-{kind}.pdf"))
            except Exception:
                pass   # a source pypdf cannot copy
for k, d in made.items():
    bad += group(k, sorted(glob.glob(os.path.join(d, "*.pdf"))))
print(f"\n{'FAIL' if bad else 'PASS'}: {bad} unexpected differences")
sys.exit(1 if bad else 0)
