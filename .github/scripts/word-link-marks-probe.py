"""Issue #403: what the lookup of a window's word-link marks (link_anchor) costs, four ways, on Otzaria's seforim.db.
Usage: python word-link-marks-probe.py <seforim.db> [drop-caches command]. Adds a copy of link_anchor to the file.
  now       Kitvei HaKodesh (SeforimDbSqlStrings GetWordLinkAnchorsForLines + GetIncomingWordLinkAnchorsForLines)
  by type   the same, the incoming links looked up by connection type without LINKER
  otzaria   the shape of Otzaria's own lookup (database_library_provider.dart _loadAnchoredSourceLines: which lines have marks)
  by line   link_anchor with the line of each mark and an index on it"""
import os, sqlite3, statistics, subprocess, sys, time

db, drop = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else None)
def connect(): return sqlite3.connect(db)
con = connect()
q = lambda sql, *a: con.execute(sql, a).fetchall()
print("sqlite", sqlite3.sqlite_version, "schema", q("PRAGMA user_version"), "stat1", q("SELECT count(*) FROM sqlite_master WHERE name='sqlite_stat1'"))
hidden = lambda side: f" AND NOT EXISTS (SELECT 1 FROM link_suppressed_side ss WHERE ss.linkId = l.id AND ss.side = {side})"
print("== marks by side and link type")
for row in q("SELECT la.side, ct.name, count(*) FROM link_anchor la JOIN link l ON l.id = la.linkId JOIN connection_type ct ON ct.id = l.connectionTypeId GROUP BY 1, 2 ORDER BY 1, 3 DESC"): print("  ", row)
print("== links by type", q("SELECT ct.name, count(*) FROM link l JOIN connection_type ct ON ct.id = l.connectionTypeId GROUP BY 1 ORDER BY 2 DESC"))

print("== building the table by line")
t = time.time(); before = q("PRAGMA page_count")[0][0]
con.executescript("""CREATE TABLE mark_by_line (linkId INTEGER NOT NULL, side INTEGER NOT NULL, charStart INTEGER NOT NULL, charEnd INTEGER, label TEXT, lineId INTEGER NOT NULL, PRIMARY KEY (linkId, side, charStart));
INSERT INTO mark_by_line SELECT la.linkId, la.side, la.charStart, la.charEnd, la.label, CASE la.side WHEN 0 THEN l.sourceLineId ELSE l.targetLineId END FROM link_anchor la JOIN link l ON l.id = la.linkId;""")
con.commit(); table = q("PRAGMA page_count")[0][0]
con.execute("CREATE INDEX idx_mark_line ON mark_by_line(lineId, side)"); con.commit()
page = q("PRAGMA page_size")[0][0]; after = q("PRAGMA page_count")[0][0]
print(f"  {time.time() - t:.0f} s; the whole second table {(table - before) * page / 1e6:.0f} MB, its index {(after - table) * page / 1e6:.0f} MB; file {os.path.getsize(db) / 1e6:.0f} MB")
try: print("  link_anchor today:", q("SELECT sum(pgsize) / 1000000 FROM dbstat WHERE name LIKE '%link_anchor%'"), "MB")
except sqlite3.Error as e: print("  no dbstat:", e)

COLS = "la.charStart, la.charEnd, la.label"
def queries(ids):
    marks = ",".join("?" * len(ids))
    forward = f"""SELECT l.sourceLineId, {COLS}, l.targetBookId, l.targetLineId, l.targetLineIndex, l.sourceBookId, b.title FROM link l
      JOIN link_anchor la ON la.linkId = l.id AND la.side = 0 LEFT JOIN book b ON b.id = l.targetBookId WHERE l.sourceLineId IN ({marks}) ORDER BY l.sourceLineId, la.charStart"""
    incoming = lambda links: f"""SELECT l.targetLineId, {COLS}, l.sourceBookId, l.sourceLineId, sl.lineIndex, l.targetBookId, b.title FROM link_anchor la
      JOIN link l ON l.id = la.linkId JOIN line sl ON sl.id = l.sourceLineId LEFT JOIN book b ON b.id = l.sourceBookId
      WHERE la.side = 1 AND la.linkId IN ({links}) AND l.sourceBookId != l.targetBookId{hidden(1)} ORDER BY l.targetLineId, la.charStart"""
    otz = f"""SELECT l.sourceLineId FROM link l WHERE l.sourceLineId IN ({marks}) AND EXISTS (SELECT 1 FROM link_anchor la WHERE la.linkId = l.id AND la.side = 0){hidden(0)}
      UNION SELECT l.targetLineId FROM connection_type ct CROSS JOIN link l ON l.connectionTypeId = ct.id AND l.targetLineId IN ({marks})
      WHERE ct.name != 'LINKER' AND l.sourceBookId != l.targetBookId{hidden(1)} AND EXISTS (SELECT 1 FROM link_anchor la WHERE la.linkId = l.id AND la.side = 1)"""
    return {
        "forward, now": (forward, ids),
        "forward, by line": (f"""SELECT la.lineId, {COLS}, l.targetBookId, l.targetLineId, l.targetLineIndex, l.sourceBookId, b.title FROM mark_by_line la
          CROSS JOIN link l ON l.id = la.linkId LEFT JOIN book b ON b.id = l.targetBookId WHERE la.lineId IN ({marks}) AND la.side = 0 ORDER BY la.lineId, la.charStart""", ids),
        "incoming, now": (incoming(f"SELECT id FROM link WHERE targetLineId IN ({marks})"), ids),
        "incoming, by type": (incoming(f"SELECT il.id FROM connection_type ct CROSS JOIN link il ON il.connectionTypeId = ct.id WHERE ct.name != 'LINKER' AND il.targetLineId IN ({marks})"), ids),
        "incoming, by line": (f"""SELECT la.lineId, {COLS}, l.sourceBookId, l.sourceLineId, sl.lineIndex, l.targetBookId, b.title FROM mark_by_line la
          CROSS JOIN link l ON l.id = la.linkId JOIN line sl ON sl.id = l.sourceLineId LEFT JOIN book b ON b.id = l.sourceBookId
          WHERE la.lineId IN ({marks}) AND la.side = 1 AND l.sourceBookId != l.targetBookId{hidden(1)} ORDER BY la.lineId, la.charStart""", ids),
        "otzaria, lines with marks": (otz, ids + ids),
        "inline notes": (f"SELECT lineId, noteIndex, charPos, hasMarker, body FROM line_note WHERE lineId IN ({marks}) ORDER BY lineId, noteIndex", ids),
    }
def once(sql, args, cold):
    global con
    if cold and drop:
        con.close(); subprocess.run(drop, shell=True, check=False); con = connect()
        con.execute("SELECT count(*) FROM connection_type").fetchall()
    t = time.perf_counter(); rows = con.execute(sql, args).fetchall()
    return (time.perf_counter() - t) * 1000, rows

for title in ("בראשית", "ברכות", "שבת", "משנה ברורה", "מגן אברהם", "רשי על בראשית", 'רש"י על בראשית'):
    found = q("SELECT id FROM book WHERE title = ? ORDER BY id LIMIT 1", title)
    if not found: print("== no book", title); continue
    ids = [r[0] for r in q("SELECT id FROM line WHERE bookId = ? AND lineIndex < 200 ORDER BY lineIndex", found[0][0])]
    marks = ",".join("?" * len(ids))
    print(f"== {title} ({found[0][0]}), {len(ids)} lines; links out", q(f"SELECT count(*) FROM link WHERE sourceLineId IN ({marks})", *ids)[0][0], "in", q(f"SELECT ct.name, count(*) FROM link l JOIN connection_type ct ON ct.id = l.connectionTypeId WHERE l.targetLineId IN ({marks}) GROUP BY 1 ORDER BY 2 DESC", *ids))
    answers = {}
    for name, (sql, args) in queries(ids).items():
        cold = [once(sql, args, True)[0] for _ in range(3)] if drop else [0]
        once(sql, args, False)
        warm = [once(sql, args, False) for _ in range(7)]
        answers[name] = sorted(map(repr, warm[0][1]))
        print(f"  {name}: warm {statistics.median(w[0] for w in warm):.1f} ms, cold {statistics.median(cold):.0f} ms, {len(warm[0][1])} rows")
    print("  same rows: forward", answers["forward, now"] == answers["forward, by line"], "| incoming by type", answers["incoming, now"] == answers["incoming, by type"], "| by line", answers["incoming, now"] == answers["incoming, by line"])
