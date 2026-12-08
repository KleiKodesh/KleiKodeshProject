"""Issue #403 probe: sizes, indexes, plans and cold/warm times of the book-view queries on Otzaria's seforim.db.
Usage: python seforim-db-probe.py <seforim.db> [drop-caches command]"""
import sqlite3, subprocess, sys, time

db, drop = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else None)
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
q = lambda sql, *a: con.execute(sql, a).fetchall()

print("== tables (rows)")
for (t,) in q("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
    print(f"  {t}: {q(f'SELECT count(*) FROM [{t}]')[0][0]}")
print("== indexes")
for name, tbl, sql in q("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' ORDER BY tbl_name"):
    print(f"  {tbl}.{name}: {sql}")
for t in ("link", "link_anchor", "link_suppressed_side"):
    print(f"== {t} columns:", [r[1] for r in q(f"PRAGMA table_info([{t}])")])

suppressed = bool(q("SELECT 1 FROM sqlite_master WHERE name='link_suppressed_side'"))
def hidden(side):
    return f" AND NOT EXISTS (SELECT 1 FROM link_suppressed_side ss WHERE ss.linkId = l.id AND ss.side = {side})" if suppressed else ""

TARGETS = f"""
SELECT l.targetBookId AS otherBookId, la.label, b.title FROM link l
JOIN link_anchor la ON la.linkId = l.id AND la.side = 0 LEFT JOIN book b ON b.id = l.targetBookId
WHERE l.sourceBookId = ?1 AND (la.charEnd IS NULL OR la.charEnd <= la.charStart){hidden(0)}
UNION
SELECT l.sourceBookId, la.label, b.title FROM link l
JOIN link_anchor la ON la.linkId = l.id AND la.side = 1 LEFT JOIN book b ON b.id = l.sourceBookId
WHERE l.targetBookId = ?1 AND l.sourceBookId != l.targetBookId AND (la.charEnd IS NULL OR la.charEnd <= la.charStart){hidden(1)}
ORDER BY otherBookId"""

def book(title):
    r = q("SELECT id FROM book WHERE title = ? ORDER BY id LIMIT 1", title)
    return r[0][0] if r else None

def timed(label, sql, *args):
    t = time.perf_counter(); rows = q(sql, *args); ms = (time.perf_counter() - t) * 1000
    print(f"  {label}: {ms:.0f} ms, {len(rows)} rows")
    return rows

def cold():
    if drop: subprocess.run(drop, shell=True, check=False)

books = {t: book(t) for t in ("בראשית", "ברכות", "משנה ברורה")}
print("== books", books)
for title, bid in books.items():
    if bid is None: continue
    print(f"== {title} ({bid})")
    print("  links as source:", q("SELECT count(*) FROM link WHERE sourceBookId=?", bid)[0][0],
          "as target:", q("SELECT count(*) FROM link WHERE targetBookId=?", bid)[0][0])
    for row in q("EXPLAIN QUERY PLAN " + TARGETS, bid): print("  plan:", row[3])
    cold(); timed("targets cold", TARGETS, bid); timed("targets warm", TARGETS, bid)

# getBookLineWindow's parts for a book's first 200 lines (useBookViewLinesTable PREFETCH_LINES), each cold then warm
LINES = "SELECT l.id, l.lineIndex, c.content FROM line l LEFT JOIN line_content c ON c.id = l.id WHERE l.bookId = ? AND l.lineIndex >= 0 ORDER BY l.lineIndex LIMIT 200"
def ids_sql(sql, n): return sql.replace("{ids}", ",".join("?" * n))
FORWARD = """SELECT l.sourceLineId, la.charStart, la.charEnd, la.label, l.targetBookId, l.targetLineId, l.targetLineIndex, l.sourceBookId, b.title
FROM link l JOIN link_anchor la ON la.linkId = l.id AND la.side = 0 LEFT JOIN book b ON b.id = l.targetBookId
WHERE l.sourceLineId IN ({ids}) ORDER BY l.sourceLineId, la.charStart"""
INCOMING = f"""SELECT l.targetLineId, la.charStart, la.charEnd, la.label, l.sourceBookId, l.sourceLineId, sl.lineIndex, l.targetBookId, b.title
FROM link l JOIN link_anchor la ON la.linkId = l.id AND la.side = 1 JOIN line sl ON sl.id = l.sourceLineId LEFT JOIN book b ON b.id = l.sourceBookId
WHERE l.targetLineId IN ({{ids}}) AND l.sourceBookId != l.targetBookId{hidden(1)} ORDER BY l.targetLineId, la.charStart"""
NOTES = "SELECT lineId, noteIndex, charPos, hasMarker, body FROM line_note WHERE lineId IN ({ids}) ORDER BY lineId, noteIndex"
for title in ("בראשית", "משנה ברורה", "רמבם הלכות"):
    bid = book(title)
    if bid is None: continue
    ids = [r[0] for r in q(LINES, bid)]
    print(f"== line window parts: {title} ({bid}), {len(ids)} lines;",
          "links from them:", q(ids_sql("SELECT count(*) FROM link WHERE sourceLineId IN ({ids})", len(ids)), *ids)[0][0],
          "links to them:", q(ids_sql("SELECT count(*) FROM link WHERE targetLineId IN ({ids})", len(ids)), *ids)[0][0])
    for name, sql in (("text", LINES), ("forward anchors", FORWARD), ("incoming anchors", INCOMING), ("inline notes", NOTES)):
        args = (bid,) if sql is LINES else ids
        full = sql if sql is LINES else ids_sql(sql, len(ids))
        for row in q("EXPLAIN QUERY PLAN " + full, *args): print(f"  {name} plan:", row[3])
        cold(); timed(f"{name} cold", full, *args); timed(f"{name} warm", full, *args)

# Rewrites: the link ids come from the index (covering), link_anchor is probed by them, and only the
# links that have an anchor are read from the big link table. Same rows (checked), cold then warm.
INCOMING2 = f"""SELECT l.targetLineId, la.charStart, la.charEnd, la.label, l.sourceBookId, l.sourceLineId, sl.lineIndex, l.targetBookId, b.title
FROM link_anchor la JOIN link l ON l.id = la.linkId JOIN line sl ON sl.id = l.sourceLineId LEFT JOIN book b ON b.id = l.sourceBookId
WHERE la.side = 1 AND la.linkId IN (SELECT id FROM link WHERE targetLineId IN ({{ids}}))
  AND l.sourceBookId != l.targetBookId{hidden(1)} ORDER BY l.targetLineId, la.charStart"""
FORWARD2 = """SELECT l.sourceLineId, la.charStart, la.charEnd, la.label, l.targetBookId, l.targetLineId, l.targetLineIndex, l.sourceBookId, b.title
FROM link_anchor la JOIN link l ON l.id = la.linkId LEFT JOIN book b ON b.id = l.targetBookId
WHERE la.side = 0 AND la.linkId IN (SELECT id FROM link WHERE sourceLineId IN ({ids})) ORDER BY l.sourceLineId, la.charStart"""
TARGETS2 = f"""
SELECT l.targetBookId AS otherBookId, la.label, b.title FROM link_anchor la
JOIN link l ON l.id = la.linkId LEFT JOIN book b ON b.id = l.targetBookId
WHERE la.side = 0 AND la.linkId IN (SELECT id FROM link WHERE sourceBookId = ?1)
  AND (la.charEnd IS NULL OR la.charEnd <= la.charStart){hidden(0)}
UNION
SELECT l.sourceBookId, la.label, b.title FROM link_anchor la
JOIN link l ON l.id = la.linkId LEFT JOIN book b ON b.id = l.sourceBookId
WHERE la.side = 1 AND la.linkId IN (SELECT id FROM link WHERE targetBookId = ?1)
  AND l.sourceBookId != l.targetBookId AND (la.charEnd IS NULL OR la.charEnd <= la.charStart){hidden(1)}
ORDER BY otherBookId"""
for title in ("בראשית", "משנה ברורה", "רמבם הלכות", "ברכות"):
    bid = book(title)
    if bid is None: continue
    ids = [r[0] for r in q(LINES, bid)]
    print(f"== rewrites: {title} ({bid})")
    for name, old, new, args in (
        ("incoming anchors", ids_sql(INCOMING, len(ids)), ids_sql(INCOMING2, len(ids)), ids),
        ("forward anchors", ids_sql(FORWARD, len(ids)), ids_sql(FORWARD2, len(ids)), ids),
        ("book targets", TARGETS, TARGETS2, [bid]),
    ):
        for row in q("EXPLAIN QUERY PLAN " + new, *args): print(f"  {name} new plan:", row[3])
        cold(); a = timed(f"{name} OLD cold", old, *args); timed(f"{name} OLD warm", old, *args)
        cold(); b = timed(f"{name} NEW cold", new, *args); timed(f"{name} NEW warm", new, *args)
        print(f"  {name}: same rows: {sorted(map(repr, a)) == sorted(map(repr, b))}")
