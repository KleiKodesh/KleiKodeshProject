"""dll_info.py OURS.dll THEIRS.dll CORE_DIR SCRIPTS_DIR: imports of both, and the app's PDFium calls missing from either."""
import ctypes
import glob
import hashlib
import os
import re
import sys

sys.path.insert(0, sys.argv[4])
from check_native_imports import read_pe

used = set()
for f in glob.glob(os.path.join(sys.argv[3], "**", "*.cs"), recursive=True):
    used |= set(re.findall(r'EntryPoint = "(FPDF[A-Za-z0-9_]+|FORM_[A-Za-z0-9_]+)"', open(f, encoding="utf-8-sig").read()))
for name, dll in (("ours", sys.argv[1]), ("theirs", sys.argv[2])):
    lib = ctypes.CDLL(os.path.abspath(dll))
    missing = sorted(u for u in used if not hasattr(lib, u))
    data = open(dll, "rb").read()
    print(f"- {name}: {len(data):,} bytes, sha256 {hashlib.sha256(data).hexdigest()}; imports {read_pe(dll)[1:]}; "
          f"app calls {len(used)}, missing: {missing or 'none'}")
