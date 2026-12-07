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
