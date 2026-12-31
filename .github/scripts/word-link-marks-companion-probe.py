"""Issue #403: what a companion file for the word-link marks would hold and save, on Otzaria's seforim.db.
Usage: python word-link-marks-companion-probe.py <seforim.db> [drop-caches command]. Writes marks.db beside it.
  now   both lookups as Kitvei HaKodesh runs them, on all 200 lines
  map   a bit per line and side (which lines have a mark), then the same lookups on those lines only
  table line -> link (lineId, side, linkId), then the marks of those links"""
import os, random, sqlite3, statistics, subprocess, sys, time

db, drop = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else None)
side_file = os.path.join(os.path.dirname(os.path.abspath(db)), "marks.db")
def connect():
    c = sqlite3.connect(db); c.execute("ATTACH ? AS comp", (side_file,)); return c
con = connect(); q = lambda sql, *a: con.execute(sql, a).fetchall()
CHUNK = 4096
def build(name, make):
    if drop: subprocess.run(drop, shell=True, check=False)
    t = time.time(); before = os.path.getsize(side_file) if os.path.exists(side_file) else 0
    make(); con.commit(); print(f"built {name}: {time.time() - t:.1f} s with a cold file, {(os.path.getsize(side_file) - before) / 1e6:.1f} MB")
def make_map():
    bits = {}
    for side, line in con.execute("SELECT la.side, CASE la.side WHEN 0 THEN l.sourceLineId ELSE l.targetLineId END FROM link_anchor la JOIN link l ON l.id = la.linkId"):
        b = bits.setdefault((line // CHUNK, side), bytearray(CHUNK // 8)); b[line % CHUNK >> 3] |= 1 << (line & 7)
    con.execute("CREATE TABLE comp.mark_map (chunk INTEGER, side INTEGER, bits BLOB, PRIMARY KEY (chunk, side))")
    con.executemany("INSERT INTO comp.mark_map VALUES (?, ?, ?)", [(c, s, bytes(b)) for (c, s), b in sorted(bits.items())])
    print("  chunks", len(bits), "lines with marks", {s: sum(bin(int.from_bytes(b, 'big')).count('1') for (c, z), b in bits.items() if z == s) for s in (0, 1)})
def make_table():
    con.execute("CREATE TABLE comp.mark_line (lineId INTEGER, side INTEGER, linkId INTEGER, PRIMARY KEY (lineId, side, linkId)) WITHOUT ROWID")
    con.execute("INSERT INTO comp.mark_line SELECT DISTINCT CASE la.side WHEN 0 THEN l.sourceLineId ELSE l.targetLineId END AS line, la.side, la.linkId FROM link_anchor la JOIN link l ON l.id = la.linkId ORDER BY 1, 2, 3")
build("map", make_map); build("table", make_table)

COLS = "la.charStart, la.charEnd, la.label"; P = lambda ids: ",".join("?" * len(ids))
HID = " AND NOT EXISTS (SELECT 1 FROM link_suppressed_side ss WHERE ss.linkId = l.id AND ss.side = 1)"
F = f"SELECT l.sourceLineId, {COLS}, l.targetBookId, l.targetLineId, l.targetLineIndex, l.sourceBookId, b.title FROM "
I = f"SELECT l.targetLineId, {COLS}, l.sourceBookId, l.sourceLineId, sl.lineIndex, l.targetBookId, b.title FROM "
def forward(ids): return con.execute(F + f"link l JOIN link_anchor la ON la.linkId = l.id AND la.side = 0 LEFT JOIN book b ON b.id = l.targetBookId WHERE l.sourceLineId IN ({P(ids)}) ORDER BY l.sourceLineId, la.charStart", ids).fetchall() if ids else []
def incoming(ids): return con.execute(I + f"link_anchor la JOIN link l ON l.id = la.linkId JOIN line sl ON sl.id = l.sourceLineId LEFT JOIN book b ON b.id = l.sourceBookId WHERE la.side = 1 AND la.linkId IN (SELECT id FROM link WHERE targetLineId IN ({P(ids)})) AND l.sourceBookId != l.targetBookId{HID} ORDER BY l.targetLineId, la.charStart", ids).fetchall() if ids else []
def now(ids): return forward(ids), incoming(ids)
def by_map(ids):
    bits = {(c, s): b for c, s, b in con.execute("SELECT chunk, side, bits FROM comp.mark_map WHERE chunk BETWEEN ? AND ?", (min(ids) // CHUNK, max(ids) // CHUNK))}
    has = lambda i, s: (b := bits.get((i // CHUNK, s))) is not None and b[i % CHUNK >> 3] >> (i & 7) & 1
    return forward([i for i in ids if has(i, 0)]), incoming([i for i in ids if has(i, 1)])
def by_table(ids):
    f = con.execute(F + f"comp.mark_line m CROSS JOIN link_anchor la ON la.linkId = m.linkId AND la.side = 0 CROSS JOIN link l ON l.id = m.linkId LEFT JOIN book b ON b.id = l.targetBookId WHERE m.lineId IN ({P(ids)}) AND m.side = 0 ORDER BY l.sourceLineId, la.charStart", ids).fetchall()
    i = con.execute(I + f"comp.mark_line m CROSS JOIN link_anchor la ON la.linkId = m.linkId AND la.side = 1 CROSS JOIN link l ON l.id = m.linkId JOIN line sl ON sl.id = l.sourceLineId LEFT JOIN book b ON b.id = l.sourceBookId WHERE m.lineId IN ({P(ids)}) AND m.side = 1 AND l.sourceBookId != l.targetBookId{HID} ORDER BY l.targetLineId, la.charStart", ids).fetchall()
    return f, i
ways = {"now": now, "map": by_map, "table": by_table}
def cold(way, ids):
    global con
    if drop:
        con.close(); subprocess.run(drop, shell=True, check=False); con = connect(); con.execute("SELECT count(*) FROM connection_type").fetchall(); con.execute("SELECT count(*) FROM comp.sqlite_master").fetchall()
    t = time.perf_counter(); way(ids); return (time.perf_counter() - t) * 1000
def warm(way, ids):
    rows = way(ids); times = []
    for _ in range(5): t = time.perf_counter(); way(ids); times.append((time.perf_counter() - t) * 1000)
    return statistics.median(times), rows

random.seed(403)
named = [(r[0], 0) for t in ("בראשית", "ברכות", "שבת", "משנה ברורה", "מגן אברהם") for r in q("SELECT id FROM book WHERE title = ? ORDER BY id LIMIT 1", t)]
linked = q("SELECT DISTINCT sourceBookId FROM (SELECT sourceBookId FROM link WHERE id % 997 = 0 UNION ALL SELECT targetBookId FROM link WHERE id % 997 = 0)")
picks = named + [(b, None) for (b,) in random.sample(linked, 40)]
totals = {w: ([], []) for w in ways}; wrong = 0
for n, (book, start) in enumerate(picks):
    count = q("SELECT max(lineIndex) FROM line WHERE bookId = ?", book)[0][0] or 0
    start = random.randrange(max(1, count - 200)) if start is None else start
    ids = [r[0] for r in q("SELECT id FROM line WHERE bookId = ? AND lineIndex >= ? AND lineIndex < ? ORDER BY lineIndex", book, start, start + 200)]
    if not ids: continue
    out, answers = [], []
    for name, way in ways.items():
        c = statistics.median(cold(way, ids) for _ in range(2)); w, rows = warm(way, ids)
        totals[name][0].append(c); totals[name][1].append(w); answers.append([sorted(map(repr, r)) for r in rows]); out.append(f"{name} {c:.0f}/{w:.1f}")
    same = answers[0] == answers[1] == answers[2]; wrong += not same
    print(f"book {book} from line {start}: marks {len(answers[0][0])}+{len(answers[0][1])}; cold/warm ms: {'  '.join(out)}{'' if same else '  DIFFERENT ROWS'}")
for name, (c, w) in totals.items(): print(f"ALL {len(c)} windows, {name}: cold median {statistics.median(c):.0f} max {max(c):.0f} mean {statistics.mean(c):.0f}; warm median {statistics.median(w):.1f} max {max(w):.1f} mean {statistics.mean(w):.1f}")
sys.exit(f"{wrong} windows with different rows" if wrong else 0)
