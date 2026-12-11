"""Book TOC lazy-read probe: the indexes and query plans the service's by-window TOC reads use,
and whether every book's TOC rows have the shape a by-parent read relies on.
Usage: python book-toc-lazy-probe.py <seforim.db> [drop-caches command]"""
import sqlite3, subprocess, sys, time
from collections import defaultdict

db, drop = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else None)
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
q = lambda sql, *a: con.execute(sql, a).fetchall()

print("== indexes")
for name, tbl, sql in q("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('tocEntry','alt_toc_entry','alt_toc_structure','line','tocText','book') ORDER BY tbl_name"):
    print(f"  {tbl}.{name}: {sql}")
for t in ("tocEntry", "alt_toc_entry", "line"):
    print(f"== {t}:", q(f"SELECT sql FROM sqlite_master WHERE name='{t}'")[0][0])

big = q("SELECT bookId, COUNT(*) n FROM tocEntry GROUP BY bookId ORDER BY n DESC LIMIT 1")[0][0]
mid_line = q("SELECT MAX(lineIndex)/2 FROM line WHERE bookId=?", big)[0][0]
some_parent = q("SELECT parentId FROM tocEntry WHERE bookId=? AND parentId IS NOT NULL LIMIT 1", big)[0][0]
some_struct = q("SELECT id FROM alt_toc_structure ORDER BY id LIMIT 1")[0][0]
print("== biggest book", big, "mid line", mid_line)

PLANS = {
  "roots": ("SELECT te.id FROM tocEntry te WHERE te.bookId=? AND te.parentId IS NULL ORDER BY te.id", (big,)),
  "children": ("SELECT te.id, tt.text, l.lineIndex FROM tocEntry te JOIN tocText tt ON tt.id=te.textId LEFT JOIN line l ON l.id=te.lineId WHERE te.parentId=? ORDER BY te.id", (some_parent,)),
  "children count": ("SELECT COUNT(*) FROM tocEntry WHERE parentId=?", (some_parent,)),
  "by id": ("SELECT te.id FROM tocEntry te WHERE te.id=?", (some_parent,)),
  "count": ("SELECT COUNT(*) FROM tocEntry WHERE bookId=?", (big,)),
  "at line (line walk)": ("SELECT te.id FROM line l JOIN tocEntry te ON te.lineId=l.id WHERE l.bookId=? AND l.lineIndex<=? ORDER BY l.lineIndex DESC, te.id DESC LIMIT 1", (big, mid_line)),
  "in line range": ("SELECT te.id FROM line l JOIN tocEntry te ON te.lineId=l.id WHERE l.bookId=? AND l.lineIndex BETWEEN ? AND ? ORDER BY te.id", (big, mid_line, mid_line + 200)),
  "landmarks": ("SELECT te.level, l.lineIndex FROM tocEntry te JOIN line l ON l.id=te.lineId WHERE te.bookId=?", (big,)),
  "alt roots": ("SELECT ae.id FROM alt_toc_entry ae WHERE ae.structureId=? AND ae.parentId IS NULL ORDER BY ae.id", (some_struct,)),
  "alt children": ("SELECT ae.id FROM alt_toc_entry ae WHERE ae.parentId=? ORDER BY ae.id", (some_parent,)),
  "alt at line": ("SELECT ae.id FROM line l JOIN alt_toc_entry ae ON ae.lineId=l.id WHERE l.bookId=? AND ae.structureId=? AND l.lineIndex<=? ORDER BY l.lineIndex DESC, ae.id DESC LIMIT 1", (big, some_struct, mid_line)),
}
for label, (sql, args) in PLANS.items():
    plan = " | ".join(r[3] for r in q("EXPLAIN QUERY PLAN " + sql, *args))
    if drop: subprocess.run(drop, shell=True, check=False)
    t = time.perf_counter(); n = len(q(sql, *args)); cold = (time.perf_counter() - t) * 1000
    t = time.perf_counter(); q(sql, *args); warm = (time.perf_counter() - t) * 1000
    print(f"  {label}: cold {cold:.1f} ms warm {warm:.2f} ms rows {n}\n      plan: {plan}")

def shape(table, group_col):
    rows = q(f"SELECT t.{group_col}, t.id, t.parentId, t.hasChildren, l.lineIndex, t.lineId FROM {table} t LEFT JOIN line l ON l.id=t.lineId ORDER BY t.{group_col}, t.id")
    groups = defaultdict(list)
    for g, i, p, hc, li, lid in rows: groups[g].append((i, p, hc, li, lid))
    bad = defaultdict(list)
    max_roots = (0, None)
    for g, items in groups.items():
        ids = {i for i, *_ in items}
        kids = defaultdict(int)
        for i, p, *_ in items:
            if p is not None: kids[p] += 1
        roots = sum(1 for _, p, *_ in items if p is None)
        if roots > max_roots[0]: max_roots = (roots, g)
        for i, p, hc, li, lid in items:
            if p is not None and p not in ids: bad["orphan"].append(g)
            if hc == 0 and kids.get(i): bad["leaf flag with children"].append(g)
            if hc != 0 and not kids.get(i): bad["children flag without children"].append(g)
            if lid is not None and li is None: bad["line missing"].append(g)
        # pre-order: walking rows in id order, each row's parent is on the open-ancestor stack
        stack = []
        for i, p, *_ in items:
            while stack and stack[-1] != p: stack.pop()
            if p is not None and not stack: bad["not pre-order"].append(g); break
            stack.append(i)
        # line order (main only matters): lines non-decreasing in row order
        last = -1
        for i, p, hc, li, lid in items:
            if li is None: continue
            if li < last: bad["lines out of row order"].append(g); break
            last = li
    print(f"== {table} per {group_col}: groups {len(groups)}, rows {len(rows)}, max roots {max_roots}")
    for k, v in bad.items():
        u = sorted(set(v))
        print(f"  {k}: {len(v)} rows in {len(u)} groups, e.g. {u[:15]}")

shape("tocEntry", "bookId")
shape("alt_toc_entry", "structureId")
print("== alt structures per book max:", q("SELECT bookId, COUNT(*) n FROM alt_toc_structure GROUP BY bookId ORDER BY n DESC LIMIT 3"))
print("== tocEntry lineId in another book:", q("SELECT COUNT(*) FROM tocEntry te JOIN line l ON l.id=te.lineId WHERE l.bookId != te.bookId")[0][0])
print("== tocEntry rows sharing a line (same book):", q("SELECT COUNT(*) FROM (SELECT lineId FROM tocEntry WHERE lineId IS NOT NULL GROUP BY lineId HAVING COUNT(*)>1)")[0][0])
