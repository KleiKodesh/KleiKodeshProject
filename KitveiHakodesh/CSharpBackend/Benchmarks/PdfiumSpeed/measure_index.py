"""measure_index.py BENCH_OLD BENCH_NEW PDF_DIR WORK ROUNDS [full|options]: the app's own indexing (PdfIndexBench: folder pass, helper processes, engine,
merge) with the old and the new pdfium.dll, turn by turn. Time, processor time and most memory of all its processes together
(a Windows job object): reserved (committed) and in RAM (working sets, 20 looks a second). options = the new DLL's allocator
(mimalloc) with several settings, given as environment variables the helper processes inherit. Prints a Markdown report; the index (documents, search hits) must be the same."""
import ctypes
import ctypes.wintypes as w
import glob
import os
import re
import shutil
import statistics
import subprocess
import sys
import threading

builds = {"old": os.path.abspath(sys.argv[1]), "new": os.path.abspath(sys.argv[2])}
pdfs, work, rounds, full = os.path.abspath(sys.argv[3]), os.path.abspath(sys.argv[4]), int(sys.argv[5]), "full" in sys.argv[6:]
k = ctypes.WinDLL("kernel32", use_last_error=True)
k.CreateJobObjectW.restype = w.HANDLE
k.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
k.QueryInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD, ctypes.c_void_p]

class Accounting(ctypes.Structure):
    _fields_ = [("user", ctypes.c_int64), ("kernel", ctypes.c_int64), ("puser", ctypes.c_int64), ("pkernel", ctypes.c_int64),
                ("faults", w.DWORD), ("processes", w.DWORD), ("active", w.DWORD), ("terminated", w.DWORD)]

class Extended(ctypes.Structure):
    _fields_ = [("basic", ctypes.c_byte * 64), ("io", ctypes.c_uint64 * 6), ("plimit", ctypes.c_size_t), ("jlimit", ctypes.c_size_t),
                ("ppeak", ctypes.c_size_t), ("jpeak", ctypes.c_size_t)]

class Memory(ctypes.Structure):
    _fields_ = [("cb", w.DWORD), ("faults", w.DWORD), ("peakws", ctypes.c_size_t), ("ws", ctypes.c_size_t), ("rest", ctypes.c_size_t * 6)]

class Pids(ctypes.Structure):
    _fields_ = [("assigned", w.DWORD), ("listed", w.DWORD), ("ids", ctypes.c_size_t * 64)]

k.OpenProcess.restype = w.HANDLE
k.K32GetProcessMemoryInfo.argtypes = [w.HANDLE, ctypes.c_void_p, w.DWORD]
k.CloseHandle.argtypes = [w.HANDLE]

def in_ram(job):
    p, total = Pids(), 0
    k.QueryInformationJobObject(job, 3, ctypes.byref(p), ctypes.sizeof(p), None)
    for pid in p.ids[:p.listed]:
        h = k.OpenProcess(0x1000, False, int(pid))
        if h:
            m = Memory(cb=ctypes.sizeof(Memory))
            if k.K32GetProcessMemoryInfo(h, ctypes.byref(m), ctypes.sizeof(m)):
                total += m.ws
            k.CloseHandle(h)
    return total / 1048576

def run(build, part, settings=None):
    shutil.rmtree(work, ignore_errors=True)
    job = k.CreateJobObjectW(None, None)
    p = subprocess.Popen([os.path.join(builds[build], "PdfIndexBench.exe"), pdfs, work, build] + ([part] if part else []),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                         env={**os.environ, **(settings or {})})
    if not k.AssignProcessToJobObject(job, int(p._handle)):
        sys.exit(f"no job object: {ctypes.get_last_error()}")
    ram, over = [0.0], threading.Event()
    def look():
        while not over.wait(0.05):
            ram[0] = max(ram[0], in_ram(job))
    watcher = threading.Thread(target=look)
    watcher.start()
    try:
        out = p.communicate(timeout=1500)[0]
    finally:
        over.set()
        watcher.join()
    a, e = Accounting(), Extended()
    if not k.QueryInformationJobObject(job, 1, ctypes.byref(a), ctypes.sizeof(a), None) or not k.QueryInformationJobObject(job, 9, ctypes.byref(e), ctypes.sizeof(e), None):
        sys.exit(f"no accounting: {ctypes.get_last_error()}")
    k.CloseHandle(w.HANDLE(job))
    if p.returncode or "FAIL" in out:
        print(out[-3000:])
        sys.exit(f"{build} {part} failed: {p.returncode}")
    r = {m[1]: float(m[2]) / 1000 for m in re.finditer(r"^RESULT \S+ (\S+) (\d+) ms", out, re.M)}
    r.update(cpu=(a.user + a.kernel) / 1e7, memory=e.jpeak / 1048576, ram=ram[0], processes=a.processes,
             index=re.findall(r"^DIGEST \S+ index (\w+)", out, re.M)[-1], out=out)
    return r

files = glob.glob(os.path.join(pdfs, "*.pdf"))
for f in files:   # both builds read the files from the disk cache alike
    with open(f, "rb") as h:
        while h.read(1 << 24):
            pass
size = sum(map(os.path.getsize, files)) / 1048576
if "options" in sys.argv[6:]:
    P, C, E, R = "MIMALLOC_PURGE_DELAY", "MIMALLOC_PAGE_COMMIT_ON_DEMAND", "MIMALLOC_ARENA_EAGER_COMMIT", "MIMALLOC_PAGE_FULL_RETAIN"
    ways = {"old DLL": ("old", {}), "new DLL as it is": ("new", {}), "give back at once": ("new", {P: "0"}), "give back after 50 ms": ("new", {P: "50"}),
            "reserve on demand": ("new", {C: "1"}), "on demand, 50 ms": ("new", {C: "1", P: "50"}), "no early reserve, 50 ms": ("new", {E: "0", P: "50"}),
            "all: on demand, no early reserve, keep none, at once": ("new", {C: "1", E: "0", R: "0", P: "0"})}
    seen = {name: [] for name in ways}
    for i in range(rounds):
        for name in list(ways)[:: 1 if i % 2 == 0 else -1]:
            seen[name].append(run(ways[name][0], "pipeline", ways[name][1]))
    print(f"### Allocator settings, {os.path.basename(pdfs)}: {len(files)} PDFs, {size:.0f} MB, {rounds} rounds, median\n")
    print("| | time, s | processor time, s | most reserved, MB | most in RAM, MB | settings |\n|---|---|---|---|---|---|")
    for name, v in seen.items():
        m = lambda key: statistics.median(x[key] for x in v)
        print(f"| {name} | {m('pipeline.total'):.1f} | {m('cpu'):.1f} | {m('memory'):.0f} | {m('ram'):.0f} | {' '.join('='.join(x) for x in ways[name][1].items())} |")
    alike = len({x["index"] for v in seen.values() for x in v}) == 1
    print(f"\nIndex: {'the same with all' if alike else 'DIFFERS'}")
    sys.exit(0 if alike else 1)
got = {"old": [], "new": []}
for i in range(rounds):
    for b in (("old", "new") if i % 2 == 0 else ("new", "old")):
        got[b].append(run(b, "pipeline"))
stages = {b: run(b, "" if full else "stages") for b in ("old", "new")}
pages = re.search(r"(\d+) pages read, (\d+) with text", stages["old"]["out"])
print(f"### {os.path.basename(pdfs)}: {len(files)} PDFs, {size:.0f} MB, {pages[1]} pages read ({pages[2]} with text)\n")
print("Whole indexing in the app, " + re.search(r"(\d+ PDF readers at once)", got["old"][0]["out"])[1] + f", {rounds} rounds, median (range)\n")
print("| | old | new | change |\n|---|---|---|---|")
for key, name, unit in (("pipeline.total", "Time to a finished index", "s"), ("cpu", "Processor time, all processes", "s"), ("memory", "Most memory reserved, all processes", "MB"), ("ram", "Most in RAM, all processes", "MB")):
    v = {b: [r[key] for r in got[b]] for b in got}
    a, b = statistics.median(v["old"]), statistics.median(v["new"])
    d = 1 if unit == "s" else 0
    print(f"| {name} | " + " | ".join(f"{statistics.median(v[x]):.{d}f} {unit} ({min(v[x]):.{d}f}-{max(v[x]):.{d}f})" for x in ("old", "new")) + f" | {100 * (b / a - 1):+.0f}% |")
    if key == "pipeline.total":
        print(f"| Pages a second | {int(pages[1]) / a:.0f} | {int(pages[1]) / b:.0f} | x{a / b:.2f} |")
print("\nWhere the time goes, one PDF at a time, one run, s\n\n| | old | new |\n|---|---|---|")
for key in ("pdfium.open", "pdfium.load_page", "pdfium.text_load_page", "pdfium.get_text", "pdfium.close", "stage.extract", "stage.lines", "stage.put", "stage.commit", "stage.merge", "stage.fm", "stage.total"):
    print(f"| {key} | {stages['old'][key]:.1f} | {stages['new'][key]:.1f} |")
digests = {b: {r["index"] for r in got[b]} | {stages[b]["index"]} for b in got}
same = digests["old"] == digests["new"] and len(digests["old"]) == 1
print(f"\nIndex (documents, search hits): {'the same with both' if same else 'DIFFERS'}" + ("; paused, stopped and gone on with: passed with both" if full else ""))
sys.exit(0 if same else 1)
