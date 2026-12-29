"""compare.py DRIVER OURS.dll THEIRS.dll PDF_ROOT WORK: each folder of PDF_ROOT is a group. Same text, boxes and drawing?
CPU time, 5 rounds in alternating order, median. Prints a Markdown report."""
import glob
import os
import statistics
import subprocess
import sys

driver, ours, theirs, root, work = map(os.path.abspath, sys.argv[1:6])
os.makedirs(work, exist_ok=True)

def run(dll, *args):
    r = subprocess.run([driver, dll, *args], capture_output=True, text=True, timeout=300)
    if r.returncode:
        sys.exit(f"driver failed ({r.returncode}) on {dll}: {r.stdout}{r.stderr}")
    return r.stdout.split()

print("| PDFs | files / pages / characters | ours, s (range) | theirs, s (range) | less CPU | text | boxes | drawing | peak memory ours / theirs, MB |\n|---|---|---|---|---|---|---|---|---|")
bad = False
for group in sorted(os.listdir(root)):
    pdfs = sorted(p for p in glob.glob(os.path.join(root, group, "*.pdf")) if not p.endswith("broken.pdf"))
    if not pdfs:
        sys.exit(f"no PDFs in {group}")
    # a file neither DLL opens is left out (named); one that only one of them opens is a difference
    ok = []
    for p in pdfs:
        codes = [subprocess.run([driver, dll, "time", "1", p], capture_output=True, timeout=300).returncode for dll in (ours, theirs)]
        if codes == [0, 0]:
            ok.append(p)
        else:
            print(f"left out {os.path.basename(p)}: exit codes {codes}", file=sys.stderr)
            bad |= codes[0] != codes[1]
    pdfs, rows, chars = ok, {}, 0
    for key, dll in (("a", ours), ("b", theirs)):
        out = os.path.join(work, f"{group}-{key}")
        _, pages, chars, _ = run(dll, "dump", out, *pdfs)
        rows[key] = (open(out + ".txt", "rb").read(), [l.split("\t") for l in open(out + ".tsv").read().splitlines()])
    (ta, pa), (tb, pb) = rows["a"], rows["b"]
    same_text = ta == tb and [x[:4] for x in pa] == [x[:4] for x in pb] and len(ta) > 0
    boxes = sum(x[4] != y[4] for x, y in zip(pa, pb))
    drawn = sum(x[5] != y[5] for x, y in zip(pa, pb))
    bad |= not same_text
    reps = str(max(1, round(2 / max(0.02, float(run(ours, "time", "1", *pdfs)[0])))))
    t, mem = {ours: [], theirs: []}, {}
    for i in range(5):
        for dll in ((ours, theirs) if i % 2 == 0 else (theirs, ours)):
            r = run(dll, "time", reps, *pdfs)
            t[dll].append(float(r[0]))
            mem[dll] = max(mem.get(dll, 0), int(r[3]))
    a, b = statistics.median(t[ours]), statistics.median(t[theirs])
    f = lambda x: f"{statistics.median(x):.2f} ({min(x):.2f}-{max(x):.2f})"
    d = lambda n: "same" if n == 0 else f"{n} pages differ"
    print(f"| {group} | {len(pdfs)} / {pages} / {int(chars):,} | {f(t[ours])} | {f(t[theirs])} | {100 * (1 - b / a):.0f}% | "
          f"{'identical' if same_text else 'DIFFERS'} | {d(boxes)} | {d(drawn)} | {mem[ours]} / {mem[theirs]} |", flush=True)
sys.exit(1 if bad else 0)
