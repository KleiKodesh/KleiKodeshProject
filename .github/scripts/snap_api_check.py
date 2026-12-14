"""Check one twinui.pcshell.dll (+ its PDB) for the private snap interfaces we use.

Usage: python snap_api_check.py <dll> <pdb>   -> prints one JSON object.
Uses dbghelp.dll (System32) to read the PDB at the image's preferred base,
pefile for the image bytes and capstone to find RIP-relative GUID references.
"""
import ctypes, ctypes.wintypes as W, json, os, re, struct, sys, uuid
import capstone, pefile

DLL, PDB = sys.argv[1], sys.argv[2]

IID_SNAP2 = '1da3501e-cf8d-5263-a3c5-7f0e104a514a'
SID_SNAP2 = '4128efbd-072b-4d9c-ad0f-37a7e12dd9ab'  # = ISnapComponent's IID
IID_PRIV_POSITIONER = '02c44cbf-3831-4038-af3a-ddf1ada2f4b6'
IID_SERVICE_PROVIDER = '6d5140c1-7436-11ce-8034-00aa006009fa'  # separate WRL helper, may sit in between
IID_OLD = 'f5bca281-598d-4411-a252-74a25d86fc95'
SID_OLD = 'fff59320-db70-4865-8fed-8b502d692f12'
IID_AVC = '1841c6d7-4f9d-42c0-af41-8747538f10e5'
# Decorated signatures as seen on build 10.0.26300.
REF_ZORDER = '?SnapWindowWithZOrder@CShellSnapComponent@@UEAAJ_K0URect@Foundation@Windows@@W4SnapArrangementOptions@WindowSnapping@Shell@Internal@4@@Z'
REF_SNAPLOC = '?SnapToLocation@SnapServiceProvider@@UEAAJPEAUIApplicationView@@W4SNAP_LOCATION@@W4SNAP_TO_LOCATION_FLAGS@@PEAUtagRECT@@@Z'
REF_GETVIEW = '?GetViewForHwnd@ApplicationViewCollectionBase@@UEAAJPEAUHWND__@@PEAPEAUIApplicationView@@@Z'

pe = pefile.PE(DLL, fast_load=True)
BASE = pe.OPTIONAL_HEADER.ImageBase
SIZE = pe.OPTIONAL_HEADER.SizeOfImage
img = bytes(pe.get_memory_mapped_image())

dh = ctypes.WinDLL(r'C:\Windows\System32\dbghelp.dll')
proc = W.HANDLE(0x1234)
dh.SymSetOptions(0x4)  # deferred loads, keep decorated names
assert dh.SymInitialize(proc, None, False)
dh.SymLoadModuleExW.restype = ctypes.c_uint64
dh.SymLoadModuleExW.argtypes = [W.HANDLE, W.HANDLE, W.LPCWSTR, W.LPCWSTR, ctypes.c_uint64, W.DWORD, ctypes.c_void_p, W.DWORD]
if not dh.SymLoadModuleExW(proc, None, PDB, None, BASE, SIZE, None, 0):
    raise SystemExit('SymLoadModuleExW failed %d' % ctypes.GetLastError())


class SI(ctypes.Structure):
    _fields_ = [('SizeOfStruct', W.ULONG), ('TypeIndex', W.ULONG), ('Reserved', ctypes.c_uint64 * 2),
                ('Index', W.ULONG), ('Size', W.ULONG), ('ModBase', ctypes.c_uint64), ('Flags', W.ULONG),
                ('Value', ctypes.c_uint64), ('Address', ctypes.c_uint64), ('Register', W.ULONG),
                ('Scope', W.ULONG), ('Tag', W.ULONG), ('NameLen', W.ULONG), ('MaxNameLen', W.ULONG),
                ('Name', ctypes.c_char * 2000)]


CB = ctypes.WINFUNCTYPE(W.BOOL, ctypes.POINTER(SI), W.ULONG, ctypes.c_void_p)
syms = []


def _cb(p, sz, ctx):
    syms.append((p.contents.Address, p.contents.Name.decode(errors='replace')))
    return True


dh.SymEnumSymbols(proc, ctypes.c_uint64(BASE), b'*', CB(_cb), None)
by_addr = {}
for a, n in syms:
    by_addr.setdefault(a, n)
starts = sorted(by_addr)


def rd(a, n):
    return img[a - BASE:a - BASE + n]


def q(a):
    return struct.unpack('<Q', rd(a, 8))[0]


def gbytes(g):
    return uuid.UUID(g).bytes_le


def present(g):
    return gbytes(g) in img


cs = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
cs.detail = True


def func_refs_guid(func_names, g):
    """True if any function whose decorated name contains all parts references GUID g (RIP-relative)."""
    gb = gbytes(g)
    import bisect
    for a, n in by_addr.items():
        if not all(p in n for p in func_names):
            continue
        i = bisect.bisect_right(starts, a)
        end = starts[i] if i < len(starts) else a + 0x1000
        end = min(end, a + 0x4000)
        for ins in cs.disasm(rd(a, end - a), a):
            for op in ins.operands:
                if op.type == capstone.x86.X86_OP_MEM and op.mem.base == capstone.x86.X86_REG_RIP:
                    t = ins.address + ins.size + op.mem.disp
                    if BASE <= t < BASE + SIZE and rd(t, 16) == gb:
                        return True
    return False


def slots(iface_parts, method):
    """Vtables whose part after '6B' starts with one of iface_parts (the interface is the
    vtable's first one); return {slot: decorated method}."""
    hits = {}
    tag = '?' + method + '@'
    for a, n in by_addr.items():
        if not n.startswith('??_7') or n.startswith('??_7?$') or '@@6B' not in n:
            continue
        sub = n.split('@@6B', 1)[1]
        if not any(sub.startswith(p) or (sub.startswith('?$ImplementsHelper@')
                                                    and ('$00U' + p) in sub.split('@Details@', 1)[0] + '@') for p in iface_parts):
            continue
        for i in range(80):
            t = q(a + 8 * i)
            if not (BASE <= t < BASE + SIZE):
                break
            nm = by_addr.get(t, '')
            if i > 0 and nm.startswith('??_7'):
                break
            if tag in nm:
                hits.setdefault(i, nm)
    return hits


def fmt(h):
    return ','.join(str(k) for k in sorted(h)) if h else '-'


def func_range(a):
    import bisect
    i = bisect.bisect_right(starts, a)
    end = starts[i] if i < len(starts) else a + 0x1000
    return a, min(end, a + 0x4000)


def func_guids(a):
    """GUIDs a function compares or references, in code order. Handles the WRL inline compare
    (cmp dword [reg], imm32 then the other 12 bytes loaded RIP-relative, or all four dwords as
    immediates) and plain RIP-relative GUIDs."""
    out = []
    start, end = func_range(a)
    pending = None
    parts = {}
    for ins in cs.disasm(rd(start, end - start), start):
        if ins.mnemonic == 'cmp' and len(ins.operands) == 2 and ins.operands[0].type == capstone.x86.X86_OP_MEM \
                and ins.operands[0].mem.disp in (0, 4, 8, 12) and ins.operands[0].size == 4 \
                and ins.operands[0].mem.index == capstone.x86.X86_REG_INVALID \
                and ins.operands[0].mem.base not in (capstone.x86.X86_REG_RIP, capstone.x86.X86_REG_RSP) \
                and ins.operands[1].type == capstone.x86.X86_OP_IMM:
            disp = ins.operands[0].mem.disp
            imm = ins.operands[1].imm & 0xffffffff
            base = ins.operands[0].mem.base
            if disp == 0:
                pending = imm
                parts = {0: imm, 'base': base}
            elif disp - 4 in parts and parts.get('base') == base:
                # All four dwords compared as immediates (no RIP-relative load), e.g. 28000.3784.
                parts[disp] = imm
                if disp == 12:
                    g = str(uuid.UUID(bytes_le=struct.pack('<4I', *(parts[k] for k in (0, 4, 8, 12)))))
                    if g not in out:
                        out.append(g)
                    parts = {}
                    pending = None
            continue
        for op in ins.operands:
            if op.type == capstone.x86.X86_OP_MEM and op.mem.base == capstone.x86.X86_REG_RIP:
                t = ins.address + ins.size + op.mem.disp
                if not (BASE <= t < BASE + SIZE):
                    continue
                hit = pending is not None and struct.unpack('<I', rd(t - 4, 4))[0] == pending
                pending = None
                parts = {}
                if hit:
                    g = str(uuid.UUID(bytes_le=bytes(rd(t - 4, 16))))
                elif by_addr.get(t, '').startswith('_GUID_'):
                    g = str(uuid.UUID(bytes_le=bytes(rd(t, 16))))
                else:
                    continue
                if g not in out:
                    out.append(g)
    return out


def call_targets(a):
    start, end = func_range(a)
    out = []
    for ins in cs.disasm(rd(start, end - start), start):
        if ins.mnemonic in ('call', 'jmp') and ins.op_str.startswith('0x'):
            t = int(ins.op_str, 16)
            if BASE <= t < BASE + SIZE and t in by_addr and not (start <= t < end):
                out.append(t)
    return out


def guids_following_calls(a, depth=2):
    """func_guids(a); if ISnapComponent's IID is not among them, also look in the functions it
    calls / jumps to (identical-code folding can leave the compare under another name)."""
    gl = func_guids(a)
    if SID_SNAP2 in gl or depth == 0:
        if SID_SNAP2 in gl and os.environ.get('SNAP_DUMP') == 'true':
            print('GUIDS from %x %s: %s' % (a, by_addr.get(a, '')[:200], ' '.join(gl)), file=sys.stderr)
        return gl
    for t in call_targets(a):
        sub = guids_following_calls(t, depth - 1)
        if SID_SNAP2 in sub:
            return sub
    return gl


def snap2_iids():
    """IIDs CShellSnapComponent accepts for ISnapComponent / ISnapComponent2. WRL compares the
    class's interfaces in template order (ISnapComponent, then ISnapComponent2, ...) in CanCastTo,
    or inlined in QueryInterface; ISnapComponent's IID is 4128efbd on every build seen, so
    ISnapComponent2's IID is the GUID compared right after it. Returns {iface: iid}."""
    res = {}
    for a, n in by_addr.items():
        if not n.startswith(('?CanCastTo@', '?QueryInterface@', '??$AsIID@')) or 'UISnapComponent2@' not in n:
            continue
        if n.startswith('?CanCastTo@') and '$00UISnapComponent2@' in n:
            # Helper whose list starts at ISnapComponent2 (24H2+ split): first compare = its IID.
            gl = func_guids(a)
            if len(gl) >= 2 and gl[1] == IID_PRIV_POSITIONER:
                g = gl[0]
                res['ISnapComponent2'] = 'CONFLICT' if res.get('ISnapComponent2', g) != g else g
            continue
        gl = [g for g in guids_following_calls(a) if g != IID_SERVICE_PROVIDER]
        if SID_SNAP2 not in gl:
            continue
        i = gl.index(SID_SNAP2)
        found = {'ISnapComponent': SID_SNAP2}
        # Template order is ISnapComponent, ISnapComponent2, IPriviledgedPositioner (02c44cbf on
        # every build seen): only trust the GUID in between when that neighbour confirms it.
        if i + 2 < len(gl) and gl[i + 2].startswith(IID_PRIV_POSITIONER):
            found['ISnapComponent2'] = gl[i + 1]
        for k, g in found.items():
            res[k] = 'CONFLICT' if res.get(k, g) != g else g
    return res


def init_guids():
    # RuntimeClassInitialize; on builds where it is inlined, the constructor.
    for pre in ('?RuntimeClassInitialize@CShellSnapComponent@@', '??0CShellSnapComponent@@'):
        for a, n in by_addr.items():
            if n.startswith(pre):
                gl = func_guids(a)
                if gl:
                    return gl + ([] if pre.startswith('?R') else ['(ctor)'])
    return []


ver = ''
try:
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_RESOURCE']])
    for fi in pe.VS_FIXEDFILEINFO or []:
        ms, ls = fi.FileVersionMS, fi.FileVersionLS
        ver = '%d.%d.%d.%d' % (ms >> 16, ms & 0xffff, ls >> 16, ls & 0xffff)
except Exception as e:  # noqa
    ver = 'err:%s' % e

SNAP2 = ['ISnapComponent2@']
z = slots(SNAP2, 'SnapWindowWithZOrder')
g = slots(SNAP2, 'SnapWindowWithGuidedSnapAssist')
o = slots(['ISnapServiceProvider@@'], 'SnapToLocation')
v = slots(['?$ChainInterfaces@UIApplicationViewCollectionManagement@@UIApplicationViewCollection@@',
           'IApplicationViewCollection@@'], 'GetViewForHwnd')


def norm(n):
    # Method + parameter list; drop the class name and this-adjustor thunk letter (U / W<n>).
    m, tail = n[1:].split('@', 1)
    tail = tail.split('@@', 1)[1]
    return m + ':' + re.sub(r'^(U|W\d+)', '', tail)


def sig(h, ref):
    if not h:
        return '-'
    bad = sorted(set(x for x in h.values() if norm(x) != norm(ref)))
    return 'y' if not bad else 'CHANGED:' + ';'.join(bad)




def dump():
    import os
    if os.environ.get('SNAP_DUMP') != 'true':
        return
    for a, n in sorted(by_addr.items()):
        if not ((n.startswith('?CanCastTo@') and 'UISnapComponent2@' in n)
                or (n.startswith(('?QueryInterface@', '??$AsIID@')) and 'UISnapComponent2@' in n)
                or ('Initialize@CShellSnapComponent@@' in n)
                or n.startswith('??0CShellSnapComponent@@')):
            continue
        print('FUNC %x %s' % (a, n[:400]), file=sys.stderr)
        start, end = func_range(a)
        for ins in cs.disasm(rd(start, end - start), start):
            line = '  %x %s %s' % (ins.address, ins.mnemonic, ins.op_str)
            for op in ins.operands:
                if op.type == capstone.x86.X86_OP_MEM and op.mem.base == capstone.x86.X86_REG_RIP:
                    t = ins.address + ins.size + op.mem.disp
                    if BASE <= t < BASE + SIZE:
                        line += '  ; %s g=%s g-4=%s' % (by_addr.get(t, '')[:120], uuid.UUID(bytes_le=bytes(rd(t, 16))),
                                                       uuid.UUID(bytes_le=bytes(rd(t - 4, 16))))
            if ins.mnemonic in ('call', 'jmp') and ins.op_str.startswith('0x'):
                line += '  ; ' + by_addr.get(int(ins.op_str, 16), '')[:160]
            print(line, file=sys.stderr)


dump()
ci = snap2_iids()
print(json.dumps({
    'snap2_found_iid': ci.get('ISnapComponent2', '-'),
    'snap1_found_iid': ci.get('ISnapComponent', '-'),
    'init_guids': ' '.join(g[:8] for g in init_guids()) or '-',
    'file_version': ver,
    'symbols': len(by_addr),
    'snap2_iid': 'y' if present(IID_SNAP2) else 'n',
    'snap2_sid_pair': 'y' if SID_SNAP2[:8] in [g[:8] for g in init_guids()] else 'n',
    'zorder_slot': fmt(z),
    'zorder_sig': sig(z, REF_ZORDER),
    'guided_slot': fmt(g),
    'old_iid': 'y' if present(IID_OLD) else 'n',
    'old_sid': 'y' if present(SID_OLD) else 'n',
    'snaploc_slot': fmt(o),
    'snaploc_sig': sig(o, REF_SNAPLOC),
    'avc_iid': 'y' if present(IID_AVC) else 'n',
    'getview_slot': fmt(v),
    'getview_sig': sig(v, REF_GETVIEW),
}))
