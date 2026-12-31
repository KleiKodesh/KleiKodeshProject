# unittest.py : checks every style option of hebnum.c's formatter without Word (HebnumFormat export).
import ctypes, os, sys
sys.stdout.reconfigure(encoding="utf-8")
d = ctypes.WinDLL(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "Native", "WordPatches%d.dll" % (ctypes.sizeof(ctypes.c_void_p) * 8)))
fmt, cfg = d.HebnumFormat, d.HebnumConfigure
fmt.argtypes = [ctypes.c_long, ctypes.c_int, ctypes.c_int, ctypes.c_wchar_p, ctypes.c_int]
def run(n, nfc=45, ctx=0):
    b = ctypes.create_unicode_buffer(1200); r = fmt(n, nfc, ctx, b, 1200)
    return b.value if r >= 0 else "<office>"
fails = 0
def check(label, n, want, nfc=45, ctx=0):
    global fails
    got = run(n, nfc, ctx); ok = got == want
    if not ok: fails += 1
    print(f"{'ok  ' if ok else 'FAIL'} {label:28} {n:7} -> {got}" + ("" if ok else f"   (want {want})"))
# enabled, marks, footNone, taboo, thousands, alpha
cfg(1, 0, 0, 0, 0, 0)
for n, w in [(1,"א"),(15,"טו"),(16,"טז"),(115,"קטו"),(270,"רע"),(392,"שצב"),(393,"שצג"),(400,"ת"),(500,"תק"),(999,"תתקצט"),
             (1000,"א׳"),(1393,"א׳שצג"),(5787,"ה׳תשפז"),(5015,"ה׳טו")]:
    check("plain", n, w)
cfg(1, 1, 0, 0, 0, 0)
for n, w in [(1,"א׳"),(15,"ט״ו"),(393,"שצ״ג"),(400,"ת׳"),(1000,"א׳"),(5787,"ה׳תשפ״ז"),(5001,"ה׳א׳")]:
    check("gershayim", n, w)
cfg(1, 1, 1, 0, 0, 0); check("footnote ctx, none", 393, "שצג", ctx=1); check("general ctx", 393, "שצ״ג")
cfg(1, 2, 0, 0, 0, 0)
for n, w in [(1,"א'"),(393,'שצ"ג'),(5787,"ה'תשפ\"ז")]: check("ascii", n, w)
cfg(1, 0, 0, 1, 0, 0)
for n, w in [(270,"ער"),(304,"דש"),(272,"רעב"),(1270,"א׳ער")]: check("taboo common", n, w)
cfg(1, 0, 0, 2, 0, 0)
for n, w in [(270,"ער"),(272,"ערב"),(274,"עדר"),(298,"רחצ"),(304,"דש"),(344,"שדמ"),(670,"תער"),(698,"תרחצ")]: check("taboo full", n, w)
cfg(1, 1, 0, 0, 1, 0); check("thousands geresh+space", 5787, "ה׳ תשפ״ז")
cfg(1, 1, 0, 0, 2, 0); check("thousands dropped", 5787, "תשפ״ז"); check("thousands dropped, x000", 5000, "ה׳")
cfg(1, 1, 0, 0, 3, 0)
for n, w in [(1000,"אלף"),(1393,"אלף שצ״ג"),(2000,"אלפיים"),(5787,"ה׳ אלפים תשפ״ז")]: check("thousands word", n, w)
cfg(1, 0, 0, 0, 4, 0); check("thousands repeat tav", 1000, "תתר"); check("thousands repeat tav", 1393, "תתתקצג")
cfg(1, 0, 0, 0, 0, 0)
check("hebrew2 word", 23, "‏תא", nfc=47); check("hebrew2 word", 392, "‏" + "ת"*17 + "צ", nfc=47)
cfg(1, 1, 0, 0, 0, 1); check("hebrew2 gematria", 22, "כ״ב", nfc=47); check("hebrew2 gematria", 23, "כ״ג", nfc=47)
cfg(1, 0, 0, 0, 0, 0); check("roman untouched", 5, "<office>", nfc=2)
print("FAILURES:", fails)
raise SystemExit(1 if fails else 0)
