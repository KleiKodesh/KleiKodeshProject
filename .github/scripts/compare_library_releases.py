"""Do line ids mean the same line from one SeforimLibrary release to the next? The two newest releases that Pardes has
published semantic packs for, compared line by line.

    python compare_library_releases.py <work folder>

A pack names a line by its id alone, and the app searches with a pack of another release than the library's (as Pardes
does). A hit whose line is gone, or stands in another book, is left out by the app; a line that kept its id and its book
but holds another text cannot be told from the pack. This says how many of each there are, and fails when ids moved: a
line in another book, or over 1% of the shared lines with another text.

Each library is streamed (zayit_library_db.py), read once into (id, book, hash of the text) and deleted, so one is on the
disk at a time. GH_TOKEN (optional) lifts the API rate limit.
"""
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zayit_library_db as zayit  # noqa: E402

TAG = re.compile(r"^semantic-(?:f\d+-)?(\d+)-(v\d+-\d+)$")  # as the app reads them (SemanticPackReleases.cs)
ROW = np.dtype([("id", "<i8"), ("book", "<i8"), ("text", "<u8")])
MOST_CHANGED = 0.01


def libraries(tags):
    """The libraries of the packs, newest first."""
    found = {m.group(2) for m in map(TAG.match, tags) if m}
    return sorted(found, key=lambda v: int(v.rsplit("-", 1)[1]), reverse=True)


def read(db):
    """(rows ordered by line id, book id -> title) of a seforim.db."""
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    titles = dict(c.execute("SELECT id, title FROM book"))
    count = c.execute("SELECT COUNT(*) FROM line").fetchone()[0]
    rows = np.zeros(count, ROW)
    for i, (line, book, text) in enumerate(c.execute("SELECT id, bookId, content FROM line ORDER BY id")):
        raw = text.encode() if isinstance(text, str) else (text or b"")
        rows[i] = (line, book, int.from_bytes(hashlib.blake2b(raw, digest_size=8).digest(), "little"))
    c.close()
    return rows, titles


def compare(old, new, old_titles, new_titles):
    """Counts of the older library's lines in the newer one."""
    _, a, b = np.intersect1d(old["id"], new["id"], assume_unique=True, return_indices=True)
    x, y = old[a], new[b]
    renamed = {i for i, t in old_titles.items() if new_titles.get(i, t) != t}
    same_book = x["book"] == y["book"]
    return {
        "lines": len(old), "gone": len(old) - len(x), "added": len(new) - len(y), "shared": len(x),
        "otherBook": int((~same_book).sum()),
        "bookRetitled": int(np.isin(x["book"][same_book], list(renamed)).sum()),
        "otherText": int((same_book & (x["text"] != y["text"])).sum()),
    }


def main():
    work = sys.argv[1]
    with zayit.get("https://api.github.com/repos/efrul/Pardes/releases?per_page=100") as r:
        releases = json.load(r)
    found = libraries(r["tag_name"] for r in releases)
    print("libraries with semantic packs:", ", ".join(found) or "none")
    if len(found) < 2:
        print("::notice::Pardes has packs for one library release only: nothing to compare yet")
        return 0
    read_libraries = []
    for tag in (found[1], found[0]):
        db = os.path.join(work, tag, "seforim.db")
        subprocess.run([sys.executable, zayit.__file__, tag, db], check=True)
        read_libraries.append(read(db))
        os.remove(db)
    (old, old_titles), (new, new_titles) = read_libraries
    counts = compare(old, new, old_titles, new_titles)
    print(f"{found[1]} -> {found[0]}: {json.dumps(counts)}")
    moved = counts["otherBook"] > 0 or counts["otherText"] > MOST_CHANGED * max(1, counts["shared"])
    print("FAIL line ids moved between the releases" if moved else "ALL OK: line ids are kept")
    return 1 if moved else 0


if __name__ == "__main__":
    sys.exit(main())
