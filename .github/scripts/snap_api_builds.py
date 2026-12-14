"""Snap API survey across Windows builds (driver for snap-api-builds.yml).

  plan <shards> <out.json>        Winbindex index -> chosen builds, split into shards (matrix JSON)
  run  <plan.json> <shard> <out>  per build: DLL + PDB from msdl.microsoft.com, run snap_api_check.py
  table <dir>                     merge shard results, print the table

Winbindex (github.com/m417z/winbindex, gh-pages) is used ONLY to list builds and the file's
timestamp / SizeOfImage. Binaries and PDBs come only from Microsoft's symbol server.
"""
import gzip, json, os, struct, subprocess, sys, time, urllib.request

INDEX = ('https://raw.githubusercontent.com/m417z/winbindex/gh-pages/'
         'data/by_filename_compressed/twinui.pcshell.dll.json.gz')
SYM = 'https://msdl.microsoft.com/download/symbols'
NAME = 'twinui.pcshell.dll'
WIN11_PER_RELEASE = 4


def fetch(url, tries=4):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Microsoft-Symbol-Server/10.0'})
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise
            err = e
        except Exception as e:  # noqa
            err = e
        time.sleep(3 * (i + 1))
    raise err


def build_key(rv):
    try:
        return tuple(int(x) for x in rv.split('.'))
    except Exception:
        return (0,)


def plan(shards, out):
    data = json.loads(gzip.decompress(fetch(INDEX)))
    print('index entries:', len(data))
    sample = next(iter(data.values()))
    print('sample entry:', json.dumps(sample)[:1200])
    rows = {}  # (winver, os build) -> file info
    for sha, e in data.items():
        fi = e.get('fileInfo') or {}
        if fi.get('machineType') != 34404 or not fi.get('timestamp') or not fi.get('virtualSize'):
            continue
        for winver, ups in (e.get('windowsVersions') or {}).items():
            for kb, u in ups.items():
                if kb == 'BASE':
                    rv = (u.get('windowsVersionInfo') or {}).get('releaseVersion') or ''
                    if not rv:
                        rv = '.'.join(fi.get('version', '').split(' ')[0].split('.')[2:4])
                else:
                    rv = (u.get('updateInfo') or {}).get('releaseVersion') or ''
                if not rv:
                    continue
                rows[(winver, rv)] = {'winver': winver, 'kb': kb, 'os_build': rv,
                                      'timestamp': fi['timestamp'], 'size_of_image': fi['virtualSize'],
                                      'version': fi.get('version', '')}
    by_ver = {}
    for (wv, rv), r in rows.items():
        by_ver.setdefault(wv, []).append(r)
    chosen = []
    for wv, lst in sorted(by_ver.items()):
        lst.sort(key=lambda r: build_key(r['os_build']))
        if wv.startswith('11-'):
            n = len(lst)
            idx = sorted(set([0, n - 1] + [round(n * k / (WIN11_PER_RELEASE - 1)) for k in range(1, WIN11_PER_RELEASE - 1)]))
            chosen += [lst[min(i, n - 1)] for i in idx]
        else:
            chosen.append(lst[-1])
        print('%-8s %3d builds, newest %s' % (wv, len(lst), lst[-1]['os_build']))
    only = [x.strip() for x in os.environ.get('SNAP_ONLY', '').split(',') if x.strip()]
    if only:
        chosen = [r for r in sorted(rows.values(), key=lambda r: build_key(r['os_build'])) if r['os_build'] in only]
        if not chosen:
            print('::warning::no build matches', only)
    print('chosen:', len(chosen))
    parts = [chosen[i::shards] for i in range(shards)]
    json.dump(parts, open(out, 'w'))
    gh = os.environ.get('GITHUB_OUTPUT')
    if gh:
        with open(gh, 'a') as f:
            f.write('shards=%s\n' % json.dumps(list(range(len([p for p in parts if p])))))


def pdb_url(dll):
    i = dll.find(b'RSDS')
    if i < 0:
        raise ValueError('no RSDS record')
    g = dll[i + 4:i + 20]
    age = struct.unpack('<I', dll[i + 20:i + 24])[0]
    name = dll[i + 24:dll.index(b'\0', i + 24)].decode()
    g1, g2, g3 = struct.unpack('<IHH', g[:8])
    gs = '%08X%04X%04X' % (g1, g2, g3) + g[8:].hex().upper() + '%X' % age
    pdb = name.replace('\\', '/').split('/')[-1]
    return '%s/%s/%s/%s' % (SYM, pdb, gs, pdb)


def run(plan_file, shard, out):
    work = os.path.join(os.environ.get('RUNNER_TEMP', '.'), 'snapwork')
    os.makedirs(work, exist_ok=True)
    checker = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'snap_api_check.py')
    res = []
    for r in json.load(open(plan_file))[shard]:
        key = '%08X%x' % (r['timestamp'], r['size_of_image'])
        row = dict(r)
        try:
            dll = fetch('%s/%s/%s/%s' % (SYM, NAME, key, NAME))
            dp = os.path.join(work, key + '.dll')
            open(dp, 'wb').write(dll)
            pp = os.path.join(work, key + '.pdb')
            try:
                open(pp, 'wb').write(fetch(pdb_url(dll)))
                p = subprocess.run([sys.executable, checker, dp, pp], capture_output=True, text=True, timeout=600)
                if os.environ.get('SNAP_DUMP') == 'true':
                    print('::group::dump %s' % r['os_build'])
                    print(p.stderr)
                    print('::endgroup::')
                if p.returncode:
                    row['error'] = ((p.stderr or p.stdout).strip().splitlines() or ['exit %d' % p.returncode])[-1][:200]
                else:
                    row.update(json.loads(p.stdout.strip().splitlines()[-1]))
            finally:
                for f in (dp, pp):
                    if os.path.exists(f):
                        os.remove(f)
        except Exception as e:  # noqa
            row['error'] = repr(e)[:200]
        print(json.dumps(row), flush=True)
        res.append(row)
    json.dump(res, open(out, 'w'))


COLS = [('winver', 'Release'), ('os_build', 'OS build'), ('file_version', 'File version'),
        ('snap2_found_iid', 'S2 IID in CanCastTo'), ('snap1_found_iid', 'ISnapComponent IID'),
        ('init_guids', 'GUIDs in RuntimeClassInitialize'), ('snap2_iid', 'S2 IID 1da3501e'), ('snap2_sid_pair', 'S2 SID pair'), ('zorder_slot', 'ZOrder slot'),
        ('zorder_sig', 'ZOrder sig same'), ('guided_slot', 'Guided slot'),
        ('old_iid', 'Old IID'), ('old_sid', 'Old SID'), ('snaploc_slot', 'SnapToLoc slot'),
        ('snaploc_sig', 'SnapToLoc sig same'), ('avc_iid', 'AVC IID'), ('getview_slot', 'GetView slot'),
        ('getview_sig', 'GetView sig same')]


def verdict(r):
    if r.get('error'):
        return 'ERROR ' + r['error']
    if not r.get('symbols'):
        return 'ERROR no symbols'
    found = r.get('snap2_found_iid', '-')
    if found == '-':
        return 'S2 MISSING'
    shape = r.get('snap2_sid_pair') == 'y' and r.get('zorder_slot') == '7' and r.get('zorder_sig') == 'y'
    if not shape:
        return 'S2 DIFFERS'
    return 'S2 OK' if found.startswith('1da3501e') else 'S2 OTHER IID'


def table(d):
    rows = []
    for f in sorted(os.listdir(d)):
        for root, _, files in os.walk(os.path.join(d, f)):
            for x in files:
                if x.endswith('.json'):
                    rows += json.load(open(os.path.join(root, x)))
        if f.endswith('.json') and os.path.isfile(os.path.join(d, f)):
            rows += json.load(open(os.path.join(d, f)))

    def k(r):
        wv = r['winver']
        return (1 if wv.startswith('11-') else 0, wv, build_key(r['os_build']))
    rows.sort(key=k)
    print('rows:', len(rows))
    hdr = [h for _, h in COLS] + ['Verdict']
    body = [[str(r.get(c, '')) for c, _ in COLS] + [verdict(r)] for r in rows]
    w = [max(len(x) for x in col) for col in zip(hdr, *body)]
    line = lambda cells: '| ' + ' | '.join(c.ljust(n) for c, n in zip(cells, w)) + ' |'
    out = [line(hdr), '|' + '|'.join('-' * (n + 2) for n in w) + '|'] + [line(b) for b in body]
    print('\n'.join(out))
    s = os.environ.get('GITHUB_STEP_SUMMARY')
    if s:
        open(s, 'a', encoding='utf-8').write('\n'.join(out) + '\n')
    for r in rows:
        if r.get('snap2_found_iid', '-') not in ('-', '1da3501e-cf8d-5263-a3c5-7f0e104a514a'):
            print('%s %s ISnapComponent2 IID: %s' % (r['winver'], r['os_build'], r['snap2_found_iid']))
        for c in ('zorder_sig', 'snaploc_sig', 'getview_sig'):
            if str(r.get(c, '')).startswith('CHANGED'):
                print('%s %s %s: %s' % (r['winver'], r['os_build'], c, r[c]))


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'plan':
        plan(int(sys.argv[2]), sys.argv[3])
    elif cmd == 'run':
        run(sys.argv[2], int(sys.argv[3]), sys.argv[4])
    elif cmd == 'table':
        table(sys.argv[2])
