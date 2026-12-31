"""get_digital.py OUT_DIR: Hebrew PDFs made on computers (Word, Publisher, Acrobat, InDesign, Google Docs, ...) that people put on
archive.org, original files only. Never committed; only the number of files per program is printed, no names."""
import collections
import concurrent.futures as cf
import json
import os
import re
import sys
import urllib.parse
import urllib.request

from pypdf import PdfReader

out, MAX_FILES, MAX_ALL = sys.argv[1], 220, 600_000_000
os.makedirs(out, exist_ok=True)
get = lambda url: urllib.request.urlopen(url, timeout=45)
query = ('language:(heb OR Hebrew) AND mediatype:texts AND format:"Text PDF" AND publicdate:[2010-01-01 TO 2026-12-01] '
         'AND NOT collection:(americana OR toronto OR europeanlibraries OR JewishTheologicalSeminary)')
url = "https://archive.org/advancedsearch.php?q=" + urllib.parse.quote(query) + "&fl%5B%5D=identifier&rows=6000&sort%5B%5D=identifier+asc&output=json"
found = json.load(get(url))["response"]
ids = [d["identifier"] for d in found["docs"]]
ids = ids[::max(1, len(ids) // 1500)]

def pick(item):
    try:
        files = json.load(get("https://archive.org/metadata/" + item)).get("files", [])
    except Exception:
        return []
    return [(item, f["name"], int(f["size"])) for f in files if f.get("source") == "original" and f["name"].lower().endswith(".pdf")
            and 20_000 < int(f.get("size", 0)) < 12_000_000][:2]

def load(job):
    n, (item, name, _) = job
    path = os.path.join(out, f"d{n:03}.pdf")
    try:
        with get(f"https://archive.org/download/{item}/{urllib.parse.quote(name)}") as r:
            data = r.read()
        open(path, "wb").write(data)
        info = PdfReader(path).metadata or {}
        return re.sub(r"[\d.®©™()]+", "", str(info.get("/Producer") or "not said")).strip()[:40]
    except Exception as e:
        return f"unread by pypdf ({type(e).__name__})" if os.path.exists(path) else "FAILED download"

with cf.ThreadPoolExecutor(12) as pool:
    chosen, total = [], 0
    for files in pool.map(pick, ids):
        for f in files:
            if len(chosen) < MAX_FILES and total + f[2] <= MAX_ALL:
                chosen.append(f)
                total += f[2]
    print(f"{found['numFound']} items found, {len(ids)} looked at, {len(chosen)} files chosen, {total / 1e6:.0f} MB")
    for name, n in collections.Counter(pool.map(load, enumerate(chosen))).most_common(40):
        print(f"{n:>4} {name}")
