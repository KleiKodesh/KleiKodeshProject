"""Cross-mode comparison for library-catalog-check.yml (run in the compare job).

Usage: compare.py <main dir> <combined dir>
TREE : main-id rows (id < 50,000,000) of tree-main.tsv and tree-combined.tsv must be identical, per scope.
ORDER a: per query and kind, the combined list without library books equals the main list
         (Search is capped at 1000 results: a capped combined list must be a prefix of the main list).
"""
import sys
from collections import defaultdict

BAND = 50_000_000
main_dir, comb_dir = sys.argv[1], sys.argv[2]
failed = False


def read(path):
    with open(path, encoding="utf-8") as f:
        return [line.rstrip("\n").split("\t") for line in f if line.strip()]


# TREE
def tree(path):
    d = defaultdict(list)
    for scope, kind, i in read(path):
        d[(scope, kind)].append(int(i))
    return d


tm, tc = tree(f"{main_dir}/tree-main.tsv"), tree(f"{comb_dir}/tree-combined.tsv")
for key in sorted(set(tm) | set(tc)):
    a = sorted(tm.get(key, []))
    b = sorted(i for i in tc.get(key, []) if i < BAND)
    ok = a == b
    extra = len(tc.get(key, [])) - len(b)
    print(f"TREE compare | {key[0]:>10} {key[1]} | main {len(a)} ids | combined {len(b)} main-ids (+{extra} library) | {'PASS' if ok else 'FAIL'}")
    if not ok:
        failed = True
        print(f"RESULT FAIL tree {key}: only in main {sorted(set(a) - set(b))[:10]}, only in combined {sorted(set(b) - set(a))[:10]}")


# SEARCH order
def search(path):
    d = defaultdict(list)
    for row in read(path):
        d[(row[0], row[1])].append(tuple(row[2:]))
    return d


sm, sc = search(f"{main_dir}/search-main.tsv"), search(f"{comb_dir}/search-combined.tsv")
for key in sorted(set(sm) | set(sc)):
    kind, query = key
    a = sm.get(key, [])
    b = [r for r in sc.get(key, []) if int(r[0]) < BAND]
    capped = kind == "TOC" and len(sc.get(key, [])) >= 1000
    if capped:
        a = a[: len(b)]
    ok = a == b
    first = next((i + 1 for i, (x, y) in enumerate(zip(a, b)) if x != y), None)
    if first is None and len(a) != len(b):
        first = min(len(a), len(b)) + 1
    print(f"ORDER a | {kind:5} | {query:24} | main {len(sm.get(key, []))} | combined {len(sc.get(key, []))} ({len(sc.get(key, [])) - len(b)} library) | main-only order {'PASS' if ok else 'FAIL at rank ' + str(first)}{' (capped, prefix compared)' if capped else ''}")
    if not ok:
        failed = True
        i = (first or 1) - 1
        print(f"RESULT FAIL order a {key}: rank {first}: main {a[i] if i < len(a) else None} vs combined-without-library {b[i] if i < len(b) else None}")

print("RESULT compare | " + ("FAIL" if failed else "ALL CHECKS PASSED"))
sys.exit(1 if failed else 0)
