"""Snap routes probe: per Windows build, which direct snap entry points and COM proxies exist.

  plan <out.json>          Winbindex -> one job per chosen build, with msdl keys for every probed file
  run  <plan.json> <i>     job i: download files (+PDBs) from msdl.microsoft.com, print findings

Winbindex is used ONLY to list builds and file timestamp / SizeOfImage. Binaries and PDBs come only
from msdl.microsoft.com. Prints: which snap IIDs each proxy/stub DLL embeds, exports and PDB symbols
that look like snap / arrange calls, and the GUIDs referenced by every function whose name contains
'SnapComponent' or 'SnapService' (to find the service ID it is proffered under).
"""
import ctypes, gzip, json, os, re, struct, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from snap_api_builds import fetch, pdb_url, build_key, SYM  # noqa: E402

FILES = ['PCShellCommonProxyStub.dll', 'OneCoreUAPCommonProxyStub.dll', 'twinui.pcshell.dll',
         'twinui.dll', 'user32.dll', 'win32u.dll', 'explorer.exe']
PDB_FILES = {'twinui.pcshell.dll', 'twinui.dll', 'user32.dll', 'win32u.dll', 'explorer.exe'}
BUILDS = {  # winver -> wanted OS builds ('last' = newest in index)
    '1809': ['last'], '21H2': ['last'], '22H2': ['last'], '11-21H2': ['first', 'last'],
    '11-22H2': ['22621.317', '22621.2283', '22621.2428', '22621.4317', 'last'],
    '11-23H2': ['last'], '11-24H2': ['26100.1', '26100.4202', 'last'], '11-25H2': ['last'],
}
IIDS = {
    'S2_1da3501e': '1da3501e-cf8d-5263-a3c5-7f0e104a514a', 'S2_552e606d': None, 'S2_5e9e5234': None,
    'S2_013c1002': None, 'S2_35599429': None,
    'ISnapComponent_SID': '4128efbd-072b-4d9c-ad0f-37a7e12dd9ab',
    'ISnapServiceProvider': 'f5bca281-598d-4411-a252-74a25d86fc95',
    'SID_SnapServiceProvider': 'fff59320-db70-4865-8fed-8b502d692f12',
    'IApplicationViewCollection': '1841c6d7-4f9d-42c0-af41-8747538f10e5',
    'IPriviledgedPositioner': '02c44cbf-3831-4038-af3a-ddf1ada2f4b6',
}
NAME_RX = re.compile(r'snap|arrang|tiling|tiled|maximizestate|setwindowtile|dock', re.I)
CODE_RX = re.compile(r'SnapComponent|SnapService|SnapToLocation', re.I)
PARTIAL = {}  # full IIDs known only by prefix are resolved from the DLL text (prefix match on GUID strings)


def index(name):
    url = ('https://raw.githubusercontent.com/m417z/winbindex/gh-pages/data/by_filename_compressed/'
           '%s.json.gz' % name.lower())
    data = json.loads(gzip.decompress(fetch(url)))
    rows = {}
    for e in data.values():
        fi = e.get('fileInfo') or {}
        if fi.get('machineType') != 34404 or not fi.get('timestamp') or not fi.get('virtualSize'):
            continue
        for wv, ups in (e.get('windowsVersions') or {}).items():
            for kb, u in ups.items():
                rv = ((u.get('windowsVersionInfo') if kb == 'BASE' else u.get('updateInfo')) or {}).get('releaseVersion') or ''
                if not rv and kb == 'BASE':
                    rv = '.'.join(fi.get('version', '').split(' ')[0].split('.')[2:4])
                if rv:
                    rows[(wv, rv)] = '%08X%x' % (fi['timestamp'], fi['virtualSize'])
    return rows


def pick(rows_by_file):
    main = rows_by_file['twinui.pcshell.dll']
    jobs = []
    for wv, wants in BUILDS.items():
        have = sorted({rv for (w, rv) in main if w == wv}, key=build_key)
        if not have:
            print('::warning::no builds for', wv)
            continue
        for want in wants:
            rv = have[0] if want == 'first' else have[-1] if want == 'last' else want
            if rv not in have:
                print('::warning::%s %s not in index' % (wv, rv))
                continue
            files = {}
            for f, rows in rows_by_file.items():
                # newest file version at or before this OS build within the same release
                cands = sorted((r for (w, r) in rows if w == wv and build_key(r) <= build_key(rv)), key=build_key)
                if cands:
                    files[f] = {'key': rows[(wv, cands[-1])], 'at': cands[-1]}
            jobs.append({'winver': wv, 'os_build': rv, 'files': files})
    return jobs


def plan(out):
    rows = {f: index(f) for f in FILES}
    jobs = pick(rows)
    only = [x.strip() for x in os.environ.get('SNAP_ONLY', '').split(',') if x.strip()]
    if only:
        jobs = [j for j in jobs if j['os_build'] in only]
    json.dump(jobs, open(out, 'w'))
    for j in jobs:
        print(j['winver'], j['os_build'], {f: v['at'] for f, v in j['files'].items()})
    gh = os.environ.get('GITHUB_OUTPUT')
    if gh:
        open(gh, 'a').write('jobs=%s\n' % json.dumps(list(range(len(jobs)))))


GUID_STR = re.compile(rb'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')


def iid_hits(b):
    hits = [k for k, g in IIDS.items() if g and uuid.UUID(g).bytes_le in b]
    # prefix-only IIDs: scan every 16-byte window whose first dword matches
    for k in IIDS:
        if IIDS[k] is None:
            pre = struct.pack('<I', int(k.split('_')[1], 16))
            i = b.find(pre)
            while 0 <= i <= len(b) - 16:
                g = str(uuid.UUID(bytes_le=bytes(b[i:i + 16])))
                hits.append('%s=%s@%x' % (k, g, i))
                i = b.find(pre, i + 1)
                if len(hits) > 40:
                    break
    return hits


def exports(pe):
    pe.parse_data_directories(directories=[0])
    out = []
    for s in getattr(pe, 'DIRECTORY_ENTRY_EXPORT', None).symbols if hasattr(pe, 'DIRECTORY_ENTRY_EXPORT') else []:
        if s.name and NAME_RX.search(s.name.decode(errors='replace')):
            out.append(s.name.decode())
    return out


def pdb_symbols(path, pdb):
    import pefile
    import ctypes.wintypes as W
    pe = pefile.PE(path, fast_load=True)
    base, size = pe.OPTIONAL_HEADER.ImageBase, pe.OPTIONAL_HEADER.SizeOfImage
    dh = ctypes.WinDLL(r'C:\Windows\System32\dbghelp.dll')
    proc = W.HANDLE(0x4321 + (hash(path) & 0xfff))
    dh.SymSetOptions(0x4)
    dh.SymInitialize(proc, None, False)
    dh.SymLoadModuleExW.restype = ctypes.c_uint64
    dh.SymLoadModuleExW.argtypes = [W.HANDLE, W.HANDLE, W.LPCWSTR, W.LPCWSTR, ctypes.c_uint64, W.DWORD, ctypes.c_void_p, W.DWORD]
    if not dh.SymLoadModuleExW(proc, None, pdb, None, base, size, None, 0):
        return [], {}

    class SI(ctypes.Structure):
        _fields_ = [('SizeOfStruct', W.ULONG), ('TypeIndex', W.ULONG), ('Reserved', ctypes.c_uint64 * 2),
                    ('Index', W.ULONG), ('Size', W.ULONG), ('ModBase', ctypes.c_uint64), ('Flags', W.ULONG),
                    ('Value', ctypes.c_uint64), ('Address', ctypes.c_uint64), ('Register', W.ULONG),
                    ('Scope', W.ULONG), ('Tag', W.ULONG), ('NameLen', W.ULONG), ('MaxNameLen', W.ULONG),
                    ('Name', ctypes.c_char * 2000)]
    syms = []
    CB = ctypes.WINFUNCTYPE(W.BOOL, ctypes.POINTER(SI), W.ULONG, ctypes.c_void_p)
    cb = CB(lambda p, sz, c: syms.append((p.contents.Address, p.contents.Name.decode(errors='replace'))) or True)
    dh.SymEnumSymbols(proc, ctypes.c_uint64(base), b'*', cb, None)
    dh.SymCleanup(proc)
    names = sorted({n for _, n in syms if NAME_RX.search(n)})
    guids = code_guids(pe, base, syms) if path.lower().endswith('pcshell.dll') or 'twinui' in path.lower() else {}
    return names, guids


def code_guids(pe, base, syms):
    """GUIDs RIP-referenced by functions whose names match CODE_RX (factory/proffer code)."""
    import capstone
    img = bytes(pe.get_memory_mapped_image())
    starts = sorted({a for a, _ in syms})
    nxt = {a: b for a, b in zip(starts, starts[1:])}
    gname = {}
    for a, n in syms:
        gname.setdefault(a, n)
    cs = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
    cs.detail = True
    out = {}
    for a, n in syms:
        if not CODE_RX.search(n) or a not in nxt or nxt[a] - a > 0x4000 or a - base >= len(img):
            continue
        refs = set()
        for ins in cs.disasm(img[a - base:nxt[a] - base], a):
            for op in ins.operands:
                if op.type == capstone.x86.X86_OP_MEM and op.mem.base == capstone.x86.X86_REG_RIP:
                    t = ins.address + ins.size + op.mem.disp
                    tn = gname.get(t, '')
                    if 0 <= t - base <= len(img) - 16 and ('GUID' in tn or 'IID' in tn or '_uuidof' in tn or not tn):
                        g = str(uuid.UUID(bytes_le=img[t - base:t - base + 16]))
                        if tn or g.count('0') < 20:
                            refs.add('%s %s' % (g, tn[:80]))
        if refs:
            out[n[:200]] = sorted(refs)
    return out


def run(plan_file, i):
    import pefile
    job = json.load(open(plan_file))[i]
    work = os.path.join(os.environ.get('RUNNER_TEMP', '.'), 'probe')
    os.makedirs(work, exist_ok=True)
    print('== %s %s' % (job['winver'], job['os_build']))
    for f in FILES:
        info = job['files'].get(f)
        if not info:
            print('[%s] not in this release' % f)
            continue
        try:
            b = fetch('%s/%s/%s/%s' % (SYM, f, info['key'], f))
        except Exception as e:  # noqa
            print('[%s] download failed %r' % (f, e))
            continue
        p = os.path.join(work, f)
        open(p, 'wb').write(b)
        print('[%s] file from %s, %d bytes, IIDs: %s' % (f, info['at'], len(b), iid_hits(b)))
        if f.endswith('ProxyStub.dll'):
            continue
        pe = pefile.PE(p, fast_load=True)
        print('[%s] exports matching: %s' % (f, exports(pe)))
        if f in PDB_FILES:
            try:
                pp = p + '.pdb'
                open(pp, 'wb').write(fetch(pdb_url(b)))
                names, guids = pdb_symbols(p, pp)
                print('::group::[%s] %d PDB symbols matching' % (f, len(names)))
                print('\n'.join(names))
                print('::endgroup::')
                if guids:
                    print('::group::[%s] GUIDs used by SnapComponent/SnapService functions' % f)
                    for n, g in guids.items():
                        print(n)
                        for x in g:
                            print('    ' + x)
                    print('::endgroup::')
            except Exception as e:  # noqa
                print('[%s] PDB failed %r' % (f, e))


if __name__ == '__main__':
    if sys.argv[1] == 'plan':
        plan(sys.argv[2])
    else:
        run(sys.argv[2], int(sys.argv[3]))
