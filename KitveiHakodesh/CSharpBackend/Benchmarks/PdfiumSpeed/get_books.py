"""get_books.py OUT_DIR: Hebrew books from HebrewBooks that archive.org hosts, one PDF an item, for the speed trial. Never committed."""
import concurrent.futures as cf
import json
import os
import re
import sys
import urllib.parse
import urllib.request

out, MAX_FILE, MAX_ALL = sys.argv[1], 150_000_000, 900_000_000
os.makedirs(out, exist_ok=True)
get = lambda url: urllib.request.urlopen(url, timeout=60)
ids = set()
for query in ("identifier:hebrewbooks*", "hebrewbooks.org AND mediatype:texts"):
    url = "https://archive.org/advancedsearch.php?q=" + urllib.parse.quote(query) + "&fl%5B%5D=identifier&rows=100&output=json"
    ids |= {d["identifier"] for d in json.load(get(url))["response"]["docs"]}

def pick(item):
    files = json.load(get("https://archive.org/metadata/" + item)).get("files", [])
    pdfs = [f for f in files if f["name"].lower().endswith(".pdf") and 200_000 < int(f.get("size", 0)) < MAX_FILE]
    pdfs.sort(key=lambda f: ("Text PDF" not in f.get("format", ""), int(f["size"])))
    return (int(pdfs[0]["size"]), item, pdfs[0]["name"]) if pdfs else None

def load(book):
    size, item, name = book
    path = os.path.join(out, re.sub(r"[^A-Za-z0-9-]", "_", item) + ".pdf")
    try:
        with get(f"https://archive.org/download/{item}/{urllib.parse.quote(name)}") as r, open(path, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        return f"{size:>11,} {item}"
    except Exception as e:
        if os.path.exists(path):
            os.remove(path)
        return f"FAILED {item}: {e!r}"

with cf.ThreadPoolExecutor(6) as pool:
    books, total = [], 0
    for book in sorted(b for b in pool.map(pick, sorted(ids)) if b):
        if total + book[0] <= MAX_ALL:
            books.append(book)
            total += book[0]
    print(len(ids), "items,", len(books), "chosen", flush=True)
    for line in pool.map(load, books):
        print(line, flush=True)
