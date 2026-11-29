"""Builds Biographies.db from the "Toldot Gedolei Yisrael" application bundle.

Usage:
    python build_biographies_db.py BUNDLE.json.gz [--out Biographies.db]

BUNDLE is `biographies-app.json.gz` from the latest release of
https://github.com/abaye123/toldot-gedolei-yisrael (mirrored at
Otzaria/toldot-gedolei-yisrael), format `biographies-app` version 1.

The database is made to be small and queried page by page: every value that
repeats across entries (eras, places, relations, person names,
generations, honorifics, "mentioned in" texts, credits) is stored once in a
lookup table and referenced by id. Text is never split or rewritten.

Format `biographies-db`, version 1 (in `meta`).

Lookup tables, each (id INTEGER PRIMARY KEY, name TEXT), every value once:
    place       born / died place, burial place, region
    relation    family relation ("אביו", "בנו"...)
    person      names of teachers, students and family
    generation  generation labels
    honorific   honorifics
    mention     "mentioned in" texts

Tables:
    meta(key, value)      format, version, built, release, author, license,
                          attribution (the credit users must see), notice
                          (the NOTICE text), credits_md (CREDITS.md)
    era(id, key, label)   eras; id is the chronological order
    credit(id, key, name, author, author_site, publisher, site, license,
           license_url, attribution, required)
                          every source the entries use; required = 1 when
                          its attribution must be shown
    entry(id, key, era, name, honorific, generation, born_hebrew,
          born_gregorian, born_place, died_hebrew, died_gregorian, died_place,
          buried, mention, summary, remember)
                          one row per card; id is the bundle order (by era,
                          then by year); key the entry's stable id; era,
                          honorific, generation, *_place, buried and mention
                          are ids into their tables
    alias(entry, seq, name)               other names an entry is known by
    entry_region(entry, seq, place)
    entry_role(entry, seq, role)          roles as text (they rarely repeat)
    link(entry, seq, kind, person, relation, ref)
                          kind 0 teacher, 1 student, 2 family; ref is the
                          linked entry's id when it has one
    work(entry, seq, title, description)
    source(entry, seq, credit, title, url)
                          url in readable form (percent-escapes decoded, as
                          a browser shows it); the same address

Search: `SELECT id FROM entry INDEXED BY entry_name WHERE name LIKE ?
UNION SELECT entry FROM alias WHERE name LIKE ?` (about 5 ms).

List tables are keyed (entry, seq), so an entry's rows sit together on disk
and need no separate index; seq keeps the entry's order.

Licensing: the biographies are AGPL-3.0 with an attribution term (NOTICE):
abaye must be credited visibly to users. The collection is non-commercial
(CC BY-NC-SA sources). The database carries the credit, NOTICE, CREDITS.md
and every source's credit, so a copy never travels without them.
"""

import argparse
import gzip
import json
import sqlite3
from urllib.parse import unquote
from pathlib import Path

HERE = Path(__file__).resolve().parent
DB_FORMAT = "biographies-db"
DB_VERSION = 1
BUNDLE_FORMAT = "biographies-app"
BUNDLE_VERSION = 1
ATTRIBUTION = 'הביוגרפיות נערכו ע"י abaye'

LOOKUPS = ("place", "relation", "person", "generation", "honorific", "mention")

SCHEMA = "".join(
    f"CREATE TABLE {t} (id INTEGER PRIMARY KEY, name TEXT NOT NULL);\n" for t in LOOKUPS
) + """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE era (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, label TEXT NOT NULL);
CREATE TABLE credit (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    author TEXT, author_site TEXT, publisher TEXT, site TEXT,
    license TEXT, license_url TEXT, attribution TEXT, required INTEGER NOT NULL
);
CREATE TABLE entry (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, era INTEGER NOT NULL, name TEXT NOT NULL,
    honorific INTEGER, generation INTEGER,
    born_hebrew TEXT, born_gregorian TEXT, born_place INTEGER,
    died_hebrew TEXT, died_gregorian TEXT, died_place INTEGER,
    buried INTEGER, mention INTEGER, summary TEXT, remember TEXT
);
CREATE INDEX entry_era ON entry(era);
-- Name search (LIKE '%...%') scans this small index instead of the rows with the
-- long summaries: 25 ms -> 5 ms per search. Queries name it: INDEXED BY entry_name.
CREATE INDEX entry_name ON entry(name, id);
CREATE TABLE alias (entry INTEGER NOT NULL, seq INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY (entry, seq)) WITHOUT ROWID;
CREATE TABLE entry_region (entry INTEGER NOT NULL, seq INTEGER NOT NULL, place INTEGER NOT NULL, PRIMARY KEY (entry, seq)) WITHOUT ROWID;
CREATE TABLE entry_role (entry INTEGER NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY (entry, seq)) WITHOUT ROWID;
CREATE TABLE link (
    entry INTEGER NOT NULL, seq INTEGER NOT NULL, kind INTEGER NOT NULL, person INTEGER NOT NULL,
    relation INTEGER, ref INTEGER, PRIMARY KEY (entry, seq)
) WITHOUT ROWID;
CREATE TABLE work (entry INTEGER NOT NULL, seq INTEGER NOT NULL, title TEXT NOT NULL, description TEXT, PRIMARY KEY (entry, seq)) WITHOUT ROWID;
CREATE TABLE source (
    entry INTEGER NOT NULL, seq INTEGER NOT NULL, credit INTEGER NOT NULL, title TEXT, url TEXT NOT NULL,
    PRIMARY KEY (entry, seq)
) WITHOUT ROWID;
"""

LINK_KINDS = (("teachers", 0), ("students", 1), ("family", 2))


class Lookups:
    """Ids of the lookup tables' values, given out on first use."""

    def __init__(self):
        self.ids = {t: {} for t in LOOKUPS}

    def __call__(self, table, value):
        if value is None:
            return None
        ids = self.ids[table]
        return ids.setdefault(value, len(ids) + 1)

    def write(self, db):
        for table, ids in self.ids.items():
            db.executemany(f"INSERT INTO {table} VALUES (?, ?)", [(i, v) for v, i in ids.items()])


def read_bundle(path):
    bundle = json.loads(gzip.decompress(Path(path).read_bytes()).decode("utf-8"))
    if bundle.get("format") != BUNDLE_FORMAT or bundle.get("version") != BUNDLE_VERSION:
        raise SystemExit(f"Not a {BUNDLE_FORMAT} v{BUNDLE_VERSION} bundle: {bundle.get('format')} v{bundle.get('version')}")
    return bundle


def fill(db, bundle):
    meta = {
        "format": DB_FORMAT,
        "version": str(DB_VERSION),
        "built": bundle.get("built"),
        "release": bundle.get("release"),
        "author": bundle["author"],
        "license": bundle["license"],
        "attribution": ATTRIBUTION,
        "notice": (HERE / "NOTICE").read_text(encoding="utf-8"),
        "credits_md": (HERE / "CREDITS.md").read_text(encoding="utf-8"),
    }
    db.executemany("INSERT INTO meta VALUES (?, ?)", [(k, v) for k, v in meta.items() if v is not None])

    eras = bundle["eras"]
    era_ids = {e["key"]: i for i, e in enumerate(eras, 1)}
    db.executemany("INSERT INTO era VALUES (?, ?, ?)", [(i, e["key"], e["label"]) for i, e in enumerate(eras, 1)])

    credit_ids = {}
    for i, (key, c) in enumerate(bundle["credits"].items(), 1):
        credit_ids[key] = i
        db.execute(
            "INSERT INTO credit VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (i, key, c.get("name") or key, c.get("author"), c.get("author_site"), c.get("publisher"),
             c.get("site"), c.get("license"), c.get("license_url"), c.get("attribution"),
             1 if c.get("required") else 0),
        )

    entries = bundle["entries"]
    # Search normalizes only the query's geresh / gershayim to ASCII ' and " (BiographiesDbQueries).
    hebrew_marks = [n for e in entries for n in [e["name"], *e.get("known_as", [])] if "׳" in n or "״" in n]
    if hebrew_marks:
        raise SystemExit(f"Names with Hebrew geresh / gershayim; search expects ASCII: {hebrew_marks[:5]}")
    entry_ids = {e["id"]: i for i, e in enumerate(entries, 1)}
    lookup = Lookups()
    rows = {t: [] for t in ("entry", "alias", "entry_region", "entry_role", "link", "work", "source")}

    for i, e in enumerate(entries, 1):
        born, died = e.get("born") or {}, e.get("died") or {}
        rows["entry"].append((
            i, e["id"], era_ids[e["era"]], e["name"],
            lookup("honorific", e.get("honorific")), lookup("generation", e.get("generation")),
            born.get("hebrew"), born.get("gregorian"), lookup("place", born.get("place")),
            died.get("hebrew"), died.get("gregorian"), lookup("place", died.get("place")),
            lookup("place", e.get("buried")), lookup("mention", e.get("mentioned_in")),
            e.get("summary"), e.get("remember"),
        ))
        rows["alias"] += [(i, n, a) for n, a in enumerate(e.get("known_as", []), 1)]
        rows["entry_region"] += [(i, n, lookup("place", r)) for n, r in enumerate(e.get("region", []), 1)]
        rows["entry_role"] += [(i, n, r) for n, r in enumerate(e.get("roles", []), 1)]
        people = [(kind, p) for field, kind in LINK_KINDS for p in e.get(field, [])]
        rows["link"] += [
            (i, n, kind, lookup("person", p["name"]), lookup("relation", p.get("relation")),
             entry_ids.get(p.get("ref")))
            for n, (kind, p) in enumerate(people, 1)
        ]
        rows["work"] += [(i, n, w["title"], w.get("description")) for n, w in enumerate(e.get("works", []), 1)]
        rows["source"] += [
            (i, n, credit_ids[s["credit"]], s.get("title"), unquote(s["url"]))
            for n, s in enumerate(e.get("sources", []), 1)
        ]

    lookup.write(db)
    for table, values in rows.items():
        if values:
            db.executemany(f"INSERT INTO {table} VALUES ({', '.join('?' * len(values[0]))})", values)
    return len(entries)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("bundle")
    ap.add_argument("--out", default=str(HERE / "Biographies.db"))
    args = ap.parse_args()
    bundle = read_bundle(args.bundle)
    out = Path(args.out)
    out.unlink(missing_ok=True)
    db = sqlite3.connect(out)
    db.execute("PRAGMA page_size = 4096")
    db.executescript(SCHEMA)
    with db:
        count = fill(db, bundle)
    db.execute("VACUUM")
    db.close()
    print(f"{count} entries (release {bundle.get('release')}) -> {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
