"""unittest.py - VjFixBand: mirror a band inside the section only for RTL (wdir 4)."""
import ctypes, os
d = ctypes.WinDLL(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "Native", "WordPatches%d.dll" % (ctypes.sizeof(ctypes.c_void_p) * 8)))
f = d.VjFixBand; f.argtypes = [ctypes.POINTER(ctypes.c_int)] * 2 + [ctypes.c_int]
def run(rect, sect, wdir):
    r = (ctypes.c_int * 4)(*rect); s = (ctypes.c_int * 4)(*sect); ok = f(r, s, wdir); return ok, list(r)
cases = [  # live values from bug.docx: section du 2438349, column widths 1145446 / 1292903
    (([0, 0, 1145446, 9], [0, 0, 2438349, 9], 4), (1, [1292903, 0, 1145446, 9])),
    (([1145446, 0, 1292903, 9], [0, 0, 2438349, 9], 4), (1, [0, 0, 1292903, 9])),
    (([0, 0, 2438349, 9], [0, 0, 2438349, 9], 4), (1, [0, 0, 2438349, 9])),
    (([100, 0, 50, 9], [100, 0, 400, 9], 4), (1, [450, 0, 50, 9])),
    (([0, 0, 1145446, 9], [0, 0, 2438349, 9], 0), (0, [0, 0, 1145446, 9])),
    (([0, 0, 1145446, 9], [0, 0, 2438349, 9], 5), (0, [0, 0, 1145446, 9])),
]
bad = 0
for args, want in cases:
    got = run(*args)
    if got != want: bad += 1; print("FAIL", args, got, "want", want)
print(f"{len(cases) - bad}/{len(cases)} passed")
raise SystemExit(1 if bad else 0)
