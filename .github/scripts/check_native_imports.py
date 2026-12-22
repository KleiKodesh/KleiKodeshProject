"""Checks that every native DLL / exe in an app output folder finds what it imports without
anything installed on the PC beyond Windows itself (root CLAUDE.md, "Native DLLs ship beside the app").
Windows means Windows 10 or later, the only Windows the app supports (user, 2026-12-22): its API sets
(api-ms-win-crt-* = the Universal CRT) and ucrtbase.dll are part of it, so they are never shipped.

    python -I -X utf8 .github/scripts/check_native_imports.py FOLDER [FOLDER ...]

Run on a Windows runner. For every PE file under each FOLDER, each imported DLL must be:
  * Windows itself: an API set (api-ms-win-*, ext-ms-*) or a DLL in %WINDIR%\\System32 that is not a
    Visual C++ runtime (the runner has the redistributable installed; a user's PC may not), or
  * shipped beside the importing file (same folder, same machine type).
A Visual C++ runtime import (vcruntime*, msvcp*, vcomp*, ...) not beside the file fails: that file
would need the installed redistributable. Delay-loaded imports that resolve nowhere only warn (they
may be optional). Each FOLDER must hold seforim_search_native.dll with the four runtime DLLs it ships
with (vcruntime140, vcruntime140_1, msvcp140, vcomp140) beside it. Reads the PE tables itself.
"""
import os
import re
import struct
import sys

API_SET = re.compile(r"^(api-ms-win-|ext-ms-)", re.IGNORECASE)
VC_RUNTIME = re.compile(
    # msvcp140_1 / _2 / _atomic_wait / _codecvt_ids are the C++ runtime's; msvcp140_clr0400.dll is .NET Framework's.
    r"^(vcruntime\d+(_\d+)?d?|msvcp\d+(_\d+|_atomic_wait|_codecvt_ids)?d?|msvcr\d+d?|vcomp\d+d?|concrt\d+d?|vccorlib\d+d?"
    r"|mfcm?\d+u?d?|ucrtbased)\.dll$",
    re.IGNORECASE,
)
ENGINE = "seforim_search_native.dll"
ENGINE_RUNTIME = ("vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "vcomp140.dll")
MACHINES = {0x14C: "x86", 0x8664: "x64", 0xAA64: "arm64"}


def read_pe(path):
    """(machine, [imports], [delay imports]) or None when not a PE image."""
    with open(path, "rb") as f:
        data = f.read()
    if len(data) < 0x40 or data[:2] != b"MZ":
        return None
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe:pe + 4] != b"PE\0\0":
        return None
    machine, n_sections = struct.unpack_from("<HH", data, pe + 4)
    opt_size, = struct.unpack_from("<H", data, pe + 20)
    opt = pe + 24
    magic, = struct.unpack_from("<H", data, opt)
    pe32plus = magic == 0x20B
    dirs = opt + (112 if pe32plus else 96)
    n_dirs, = struct.unpack_from("<I", data, opt + (108 if pe32plus else 92))  # NumberOfRvaAndSizes
    sections = []
    for i in range(n_sections):
        s = opt + opt_size + 40 * i
        vsize, va, raw_size, raw = struct.unpack_from("<IIII", data, s + 8)
        sections.append((va, max(vsize, raw_size), raw))

    def off(rva):
        for va, size, raw in sections:
            if va <= rva < va + size:
                return rva - va + raw
        raise ValueError(f"RVA {rva:#x} in no section")

    def table(index, size, name_field):
        if index >= n_dirs:
            return []
        rva, _ = struct.unpack_from("<II", data, dirs + 8 * index)
        names = []
        if not rva:
            return names
        o = off(rva)
        while any(data[o:o + size]):
            n = off(struct.unpack_from("<I", data, o + name_field)[0])
            names.append(data[n:data.index(b"\0", n)].decode("ascii"))
            o += size
        return names

    return machine, table(1, 20, 12), table(13, 32, 4)


def main():
    roots = sys.argv[1:]
    if not roots:
        raise SystemExit(__doc__)
    system32 = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "System32")
    windows = {f.lower() for f in os.listdir(system32)} if os.path.isdir(system32) else set()
    if not windows:
        raise SystemExit(f"{system32} not found: run on Windows")
    errors, warnings = [], []
    for root in roots:
        engines = 0
        for folder, _, files in os.walk(root):
            beside = {f.lower(): os.path.join(folder, f) for f in files}
            for name in sorted(files):
                if not name.lower().endswith((".dll", ".exe")):
                    continue
                path = os.path.join(folder, name)
                try:
                    pe = read_pe(path)
                except (ValueError, struct.error) as e:
                    warnings.append(f"{path}: unreadable PE ({e})")
                    continue
                if pe is None:
                    continue
                machine, imports, delayed = pe
                own = []
                for dll, delay in [(d, False) for d in imports] + [(d, True) for d in delayed]:
                    low = dll.lower()
                    if API_SET.match(low):
                        continue
                    shipped = beside.get(low)
                    if shipped:
                        try:
                            other = read_pe(shipped)
                        except (ValueError, struct.error) as e:
                            errors.append(f"{path}: imports {dll}; the file beside it is not a readable PE image ({e})")
                            continue
                        if other is None:
                            errors.append(f"{path}: imports {dll}; the file beside it is not a PE image")
                            continue
                        if other[0] != machine:
                            errors.append(f"{path}: {dll} beside it is {MACHINES.get(other[0], hex(other[0]))}, "
                                          f"the file is {MACHINES.get(machine, hex(machine))}")
                        if not low.endswith(".dll") or low not in windows or VC_RUNTIME.match(low):
                            own.append(dll)
                        continue
                    if VC_RUNTIME.match(low):
                        errors.append(f"{path}: imports {dll} (Visual C++ runtime), not shipped beside it: "
                                      "it would need the installed redistributable")
                    elif low not in windows:
                        (warnings if delay else errors).append(
                            f"{path}: {'delay-' if delay else ''}imports {dll}, neither Windows nor beside it")
                if own:
                    print(f"{os.path.relpath(path, root)}: uses shipped {', '.join(sorted(set(own), key=str.lower))}")
                if name.lower() == ENGINE:
                    engines += 1
                    print(f"{os.path.relpath(path, root)} ({MACHINES.get(machine, hex(machine))}, "
                          f"{os.path.getsize(path)} bytes) imports {', '.join(imports)}")
                    for need in ENGINE_RUNTIME:
                        if need not in beside:
                            errors.append(f"{path}: {need} is not shipped beside the engine")
                        else:
                            print(f"  beside it: {need:20} {os.path.getsize(beside[need]):>9} bytes")
                    if "onnxruntime.dll" in beside:
                        print(f"  beside it: {'onnxruntime.dll':20} {os.path.getsize(beside['onnxruntime.dll']):>9} bytes")
        if engines == 0:
            errors.append(f"{root}: no {ENGINE} in it")
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"error: {e}")
    if errors:
        sys.exit(1)
    print("every native import resolves to Windows or a DLL shipped beside it")


if __name__ == "__main__":
    main()
