"""Issue #403 probe: sizes, indexes, plans and cold/warm times of the book-view queries on Otzaria's seforim.db.
Usage: python seforim-db-probe.py <seforim.db> [drop-caches command]"""
# Run: on push to these paths (a head commit without [skip ci]) or by hand.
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

# The link statements behind a TOC section's commentary (the panel now reads them through
# getCommentaryWindow's GROUP BY counts and windows; these are the old three, kept as a reference).
cols = [r[1] for r in q("PRAGMA table_info(link)")]
declared = next((f"l.{c}" for c in cols if c in ("baseProvenance", "isDeclaredBase")), "0")
print("== link declared-base column:", declared, "targetLineIndex:", "targetLineIndex" in cols)
RANGE = "(SELECT id FROM line WHERE bookId = :b AND lineIndex >= :f AND lineIndex < :t)"
FWD = f"""SELECT DISTINCT l.targetBookId, l.connectionTypeId, l.targetLineId, l.targetLineIndex AS lineIndex
FROM link l WHERE l.sourceLineId IN {RANGE}{hidden(0)}
ORDER BY l.targetBookId, l.connectionTypeId, lineIndex, l.targetLineId"""
DEP = "'COMMENTARY','SUPER_COMMENTARY','TARGUM','MIDRASH','PARSHANUT','DIBUR_HAMATCHIL'"
INC = f"""SELECT DISTINCT l.sourceBookId, l.connectionTypeId, l.sourceLineId, ln.lineIndex
FROM link l JOIN line ln ON ln.id = l.sourceLineId
WHERE l.targetLineId IN {RANGE} AND l.sourceBookId != l.targetBookId
  AND l.connectionTypeId NOT IN (SELECT ct.id FROM connection_type ct WHERE ct.name IN ({DEP})){hidden(1)}
ORDER BY l.sourceBookId, l.connectionTypeId, ln.lineIndex, l.sourceLineId"""
REV = f"""SELECT DISTINCT l.sourceBookId, l.sourceLineId, ln.lineIndex
FROM link l JOIN line ln ON ln.id = l.sourceLineId
WHERE l.targetLineId IN {RANGE}
  AND l.connectionTypeId IN (SELECT ct.id FROM connection_type ct WHERE ct.name IN ({DEP}))
  AND l.sourceBookId != l.targetBookId
  AND ({declared} > 0
    OR ((SELECT cc.ancestorId FROM book src JOIN category_closure cc ON cc.descendantId = src.categoryId
           JOIN category c ON c.id = cc.ancestorId AND c.level = 0 WHERE src.id = l.sourceBookId)
      = (SELECT cc.ancestorId FROM book tb JOIN category_closure cc ON cc.descendantId = tb.categoryId
           JOIN category c ON c.id = cc.ancestorId AND c.level = 0 WHERE tb.id = l.targetBookId)
        AND (SELECT tb2.isBaseBook FROM book tb2 WHERE tb2.id = l.targetBookId) = 0))"""
INC_LINKONLY = f"""SELECT DISTINCT l.sourceBookId, l.connectionTypeId, l.sourceLineId
FROM link l
WHERE l.targetLineId IN {RANGE} AND l.sourceBookId != l.targetBookId
  AND l.connectionTypeId NOT IN (SELECT ct.id FROM connection_type ct WHERE ct.name IN ({DEP})){hidden(1)}"""
# The link rows read in rowid order: their ids come from the target-line index (covering), SQLite sorts
# them for the IN, then probes link by rowid ascending - the trick that sped up the anchor queries.
INC_BYID = f"""SELECT DISTINCT l.sourceBookId, l.connectionTypeId, l.sourceLineId, ln.lineIndex
FROM link l JOIN line ln ON ln.id = l.sourceLineId
WHERE l.id IN (SELECT id FROM link WHERE targetLineId IN {RANGE}) AND l.sourceBookId != l.targetBookId
  AND l.connectionTypeId NOT IN (SELECT ct.id FROM connection_type ct WHERE ct.name IN ({DEP})){hidden(1)}
ORDER BY l.sourceBookId, l.connectionTypeId, ln.lineIndex, l.sourceLineId"""
# The same, and the source lines also looked up in id order (materialized links first).
INC_BYID_SORTED = f"""WITH k AS MATERIALIZED (
  SELECT DISTINCT l.sourceBookId, l.connectionTypeId, l.sourceLineId FROM link l
  WHERE l.id IN (SELECT id FROM link WHERE targetLineId IN {RANGE}) AND l.sourceBookId != l.targetBookId
    AND l.connectionTypeId NOT IN (SELECT ct.id FROM connection_type ct WHERE ct.name IN ({DEP})){hidden(1)}
  ORDER BY l.sourceLineId)
SELECT k.sourceBookId, k.connectionTypeId, k.sourceLineId, ln.lineIndex FROM k JOIN line ln ON ln.id = k.sourceLineId
ORDER BY k.sourceBookId, k.connectionTypeId, ln.lineIndex, k.sourceLineId"""
TOC = """SELECT te.level, l.lineIndex, tt.text FROM tocEntry te JOIN tocText tt ON tt.id = te.textId
LEFT JOIN line l ON l.id = te.lineId WHERE te.bookId = ? ORDER BY te.id"""
def timed_named(label, sql, args):
    t = time.perf_counter(); rows = con.execute(sql, args).fetchall(); ms = (time.perf_counter() - t) * 1000
    print(f"  {label}: {ms:.0f} ms, {len(rows)} rows")
    return rows
for title in ("בראשית", "ברכות", "משנה ברורה"):
    bid = book(title)
    if bid is None: continue
    toc = [e for e in q(TOC, bid) if e[1] is not None]
    lines_total = q("SELECT count(*) FROM line WHERE bookId = ?", bid)[0][0]
    for k in range(min(2, len(toc))):
        level, start, text = toc[k]
        end = next((e[1] for e in toc[k + 1:] if e[0] <= level), lines_total)
        args = {"b": bid, "f": start, "t": end}
        print(f"== commentary list: {title} ({bid}) TOC '{text}' level {level}, lines [{start}, {end})")
        base_rows = None
        for name, sql in (("incoming groups", INC), ("incoming, link rows only", INC_LINKONLY),
                          ("incoming, links by id", INC_BYID), ("incoming, links by id, lines sorted", INC_BYID_SORTED)):
            for row in con.execute("EXPLAIN QUERY PLAN " + sql, args).fetchall(): print(f"  {name} plan:", row[3])
            cold(); rows = timed_named(f"{name} cold", sql, args); timed_named(f"{name} warm", sql, args)
            if name == "incoming groups": base_rows = rows
            elif len(rows[0]) == 4 if rows else True: print(f"  {name}: same rows: {rows == base_rows}")
