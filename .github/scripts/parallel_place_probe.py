#!/usr/bin/env python3
"""Parallel-place probe: does a seforim.db hold the data the "parallel place" lookup needs?

Usage: parallel_place_probe.py <seforim.db> <label> [release-tag]
Prints ASCII only (no Hebrew is ever printed; names are mapped to ASCII labels).
Works on the Otzaria (schema 7) and the older Zayit DB: missing tables/columns are reported "absent".
"""
import sqlite3, sys, re, time, collections, unicodedata

DB, LABEL = sys.argv[1], sys.argv[2]
TAG = sys.argv[3] if len(sys.argv) > 3 else '?'
T0 = time.time()
c = sqlite3.connect('file:%s?mode=ro' % DB, uri=True)


def out(*a):
    s = ' '.join(str(x) for x in a)
    s = ''.join(ch if ord(ch) < 128 else '?' for ch in s)  # hard guarantee: ASCII only
    print(s, flush=True)


TABLES = {r[0] for r in c.execute("select name from sqlite_master where type='table'")}
def cols(t): return [r[1] for r in c.execute('pragma table_info(%s)' % t)] if t in TABLES else []
def cnt(t): return c.execute('select count(*) from %s' % t).fetchone()[0] if t in TABLES else None

# ---- Hebrew numbers / heRef parsing (from the local research: common.py, hp.py) ----
ONES = ['', '\u05d0', '\u05d1', '\u05d2', '\u05d3', '\u05d4', '\u05d5', '\u05d6', '\u05d7', '\u05d8']
TENS = ['', '\u05d9', '\u05db', '\u05dc', '\u05de', '\u05e0', '\u05e1', '\u05e2', '\u05e4', '\u05e6']
HUN = ['', '\u05e7', '\u05e8', '\u05e9', '\u05ea', '\u05ea\u05e7', '\u05ea\u05e8', '\u05ea\u05e9', '\u05ea\u05ea', '\u05ea\u05ea\u05e7']
def hn(n):
    if not (0 < n < 1000): return str(n)
    r = n % 100
    tail = '\u05d8\u05d5' if r == 15 else '\u05d8\u05d6' if r == 16 else TENS[r // 10] + ONES[r % 10]
    return HUN[n // 100] + tail
VAL = {**{ch: i for i, ch in enumerate(ONES) if ch}, **{ch: i * 10 for i, ch in enumerate(TENS) if ch},
       '\u05e7': 100, '\u05e8': 200, '\u05e9': 300, '\u05ea': 400}
def numval(w):
    if w.isdigit(): return int(w)
    if not w or any(ch not in VAL for ch in w): return None
    v = sum(VAL[ch] for ch in w)
    return v if hn(v) == w else None
PARTS = {'OC': '\u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd', 'YD': '\u05d9\u05d5\u05e8\u05d4 \u05d3\u05e2\u05d4',
         'EH': '\u05d0\u05d1\u05df \u05d4\u05e2\u05d6\u05e8', 'CM': '\u05d7\u05d5\u05e9\u05df \u05de\u05e9\u05e4\u05d8'}
def clean(s):
    s = re.sub('[\u0591-\u05c7]', '', unicodedata.normalize('NFC', s))
    s = re.sub('["\'\u05f4\u05f3\u05be\u2019\u201d\u201c]', '', s)
    return re.sub(r'\s+', ' ', s).strip()
def parse(h):
    """heRef -> (text fields, part, nums) | ('BAD',) | None"""
    if not h: return None
    nums, txt = [], []
    for x in (clean(x) for x in h.split(',')):
        if not x: continue
        v = numval(x)
        if v and (nums or txt): nums.append(v); continue
        if nums: return ('BAD',)
        txt.append(x)
    part = None
    for k, p in PARTS.items():
        if any(p in t for t in txt): part = k
    return (tuple(txt), part, nums)
def shape(h):
    p = parse(h)
    if p is None: return 'none'
    if p == ('BAD',): return 'mixed'
    return ','.join(['text'] * len(p[0]) + ['n%d' % (i + 1) for i in range(len(p[2]))])

# ---- books, found by Hebrew title (ids differ between DBs) ----
TITLES = [
    ('SA_OC', '\u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da, \u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd'),
    ('SA_YD', '\u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da, \u05d9\u05d5\u05e8\u05d4 \u05d3\u05e2\u05d4'),
    ('SA_EH', '\u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da, \u05d0\u05d1\u05df \u05d4\u05e2\u05d6\u05e8'),
    ('SA_CM', '\u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da, \u05d7\u05d5\u05e9\u05df \u05de\u05e9\u05e4\u05d8'),
    ('Tur', '\u05d8\u05d5\u05e8'),
    ('BY', '\u05d1\u05d9\u05ea \u05d9\u05d5\u05e1\u05e3'),
    ('Gra', '\u05d1\u05d9\u05d0\u05d5\u05e8 \u05d4\u05d2\u05e8"\u05d0 \u05e2\u05dc \u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da \u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd'),
    ('MB', '\u05de\u05e9\u05e0\u05d4 \u05d1\u05e8\u05d5\u05e8\u05d4'),
    ('Taz', '\u05d8\u05d5\u05e8\u05d9 \u05d6\u05d4\u05d1 \u05e2\u05dc \u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da \u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd'),
    ('MA', '\u05de\u05d2\u05df \u05d0\u05d1\u05e8\u05d4\u05dd'),
    ('Bach', '\u05d1"\u05d7'),
    ('Prisha', '\u05e4\u05e8\u05d9\u05e9\u05d4'),
    ('Drisha', '\u05d3\u05e8\u05d9\u05e9\u05d4'),
    ('DM', '\u05d3\u05e8\u05db\u05d9 \u05de\u05e9\u05d4'),
    ('SAHarav', '\u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da \u05d4\u05e8\u05d1'),
    ('AHS', '\u05e2\u05e8\u05d5\u05da \u05d4\u05e9\u05d5\u05dc\u05d7\u05df'),
    ('LevSerad', '\u05dc\u05d1\u05d5\u05e9\u05d9 \u05e9\u05e8\u05d3 \u05e2\u05dc \u05e9\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da \u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd'),
    ('KafHaChaim', '\u05db\u05e3 \u05d4\u05d7\u05d9\u05d9\u05dd \u05e2\u05dc \u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da \u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd'),
    ('BiurHal', '\u05d1\u05d9\u05d0\u05d5\u05e8 \u05d4\u05dc\u05db\u05d4'),
]
def sec(name): out('[t=%.0fs] %s' % (time.time() - T0, name))
BOOKC, LINEC, LINKC = cols('book'), cols('line'), cols('link')
LINE_HAS_HEREF = 'heRef' in LINEC
BOOK_HAS_HEREF = 'heRef' in BOOKC
ORDER = 'lineIndex' if 'lineIndex' in LINEC else 'id'
def tkey(s): return re.sub(r'[\W_]+', '', clean(s))
WANT = {tkey(t): lab for lab, t in TITLES}
cand = collections.defaultdict(set)  # label -> candidate ids (narrowed by title in Python)
tcol = 'title' if 'title' in BOOKC else 'null'
hcol = 'heRef' if BOOK_HAS_HEREF else 'null'
for bid, title, bh in c.execute('select id,%s,%s from book' % (tcol, hcol)):
    for t in {title, bh}:
        if t and tkey(t) in WANT: cand[WANT[tkey(t)]].add(bid)
allc = sorted(set().union(*cand.values())) if cand else []
NLINES = dict(c.execute('select bookId,count(*) from line where bookId in (%s) group by bookId' % ','.join(map(str, allc)))) if allc else {}
B = {lab: max(ids, key=lambda i: NLINES.get(i, 0)) for lab, ids in cand.items()}
FAM = sorted(set(B.values()))

out('=== parallel-place probe: %s  release=%s ===' % (LABEL, TAG))

# ---- 1. schema ----
sec('1. schema')
out('line.heRef:', 'present' if LINE_HAS_HEREF else 'absent', '| book.heRef:', 'present' if BOOK_HAS_HEREF else 'absent',
    '| book.title:', 'present' if 'title' in BOOKC else 'absent', '| line order by:', ORDER)
for t in ('link', 'line'):
    if t in TABLES:
        out('indexes %s:' % t, ' '.join('%s(%s)' % (r[1], ','.join(x[2] or '?' for x in c.execute('pragma index_info(%s)' % r[1])))
                                      for r in c.execute('pragma index_list(%s)' % t)) or 'none')
out('link columns:', ','.join(LINKC) if LINKC else 'absent', '| rows:', cnt('link'))
CT = {}
if 'connection_type' in TABLES:
    cc = cols('connection_type')
    namecol = 'name' if 'name' in cc else (cc[1] if len(cc) > 1 else cc[0])
    idcol = 'id' if 'id' in cc else cc[0]
    CT = {i: str(n) for i, n in c.execute('select %s,%s from connection_type' % (idcol, namecol))}
    out('connection_type:', ' '.join('%s=%s' % kv for kv in sorted(CT.items(), key=lambda kv: (not isinstance(kv[0], int), kv[0] if isinstance(kv[0], int) else 0, str(kv[0])))))
else:
    out('connection_type: absent')
for t in ['book_base_text', 'link_range', 'link_coverage', 'line_ref', 'line_content']:
    out('%s: %s' % (t, 'absent' if t not in TABLES else 'rows=%d cols=%s' % (cnt(t), ','.join(cols(t)))))
alts = sorted(t for t in TABLES if t.startswith('alt_toc') or t.startswith('line_alt_toc'))
out('alt_toc tables:', ' '.join('%s=%d' % (t, cnt(t)) for t in alts) if alts else 'absent')

TYPECOL = 'connectionTypeId' if 'connectionTypeId' in LINKC else ('connectionType' if 'connectionType' in LINKC else None)
WANTT = {'COMMENTARY', 'RELATED'}
if TYPECOL == 'connectionTypeId':
    GT = {i for i, n in CT.items() if n.upper() in WANTT}
    if not GT: out('GT empty: no connection_type named COMMENTARY/RELATED (names: %s)' % ' '.join(sorted(CT.values())))
elif TYPECOL:
    GT = WANTT | {w.lower() for w in WANTT}
else:
    GT = set(); out('GT empty: link has no connection type column')
def tname(v): return CT.get(v, str(v)) if TYPECOL == 'connectionTypeId' else str(v)
HAVE_LINKS = all(x in LINKC for x in ('sourceBookId', 'targetBookId', 'sourceLineId', 'targetLineId')) and TYPECOL

# ---- 2. library ----
sec('2. library')
if LINE_HAS_HEREF:
    rows = c.execute("select bookId,count(*),sum(heRef is not null and heRef<>'') from line group by bookId").fetchall()
    nl = sum(r[1] for r in rows); nf = sum(r[2] or 0 for r in rows)
    out('books=%d lines=%d linesWithHeRef=%.1f%% books>50%%=%d books>90%%=%d' % (
        len(rows), nl, 100.0 * nf / (nl or 1), sum(1 for b, n, f in rows if n and (f or 0) / n > .5),
        sum(1 for b, n, f in rows if n and (f or 0) / n > .9)))
else:
    out('books=%d lines=%d (line.heRef absent)' % (cnt('book'), cnt('line')))

# ---- family data: lines and links read ONCE ----
sec('loading family lines + links (one query each)')
R = collections.defaultdict(dict)   # book -> {lineId: parsed}
RAW = collections.defaultdict(list) # book -> heRefs in order (for shapes)
H = collections.defaultdict(dict)   # book -> {lineId: raw heRef}
if FAM and LINE_HAS_HEREF:
    for i, b, h in c.execute('select id,bookId,heRef from line where bookId in (%s) order by bookId,%s' % (','.join(map(str, FAM)), ORDER)):
        R[b][i] = parse(h); RAW[b].append(h); H[b][i] = h
LINKS = collections.defaultdict(list)  # (srcBook,tgtBook) -> [(srcLine,tgtLine,type)]
if FAM and HAVE_LINKS:
    F = ','.join(map(str, FAM))
    for sb, tb, sl, tl, ct in c.execute('select sourceBookId,targetBookId,sourceLineId,targetLineId,%s from link '
                                        'where sourceBookId in (%s) and targetBookId in (%s)' % (TYPECOL, F, F)):
        LINKS[(sb, tb)].append((sl, tl, ct))
out('family books=%d family lines=%d family<->family links=%d' % (len(FAM), sum(len(v) for v in R.values()), sum(len(v) for v in LINKS.values())))

def ok(p): return p and p != ('BAD',) and p[2]
DEFPART = {}
for lab, b in B.items():
    if lab.startswith('SA_'): DEFPART[b] = lab[3:]; continue
    pc = collections.Counter(p[1] for p in R[b].values() if ok(p) and p[1])
    DEFPART[b] = pc.most_common(1)[0][0] if pc else 'OC'

# ---- 3. SA family ----
sec('3. SA family (label id lines heRef% shape | links to SA/Tur by type)')
SA = {B[k] for k in ('SA_OC', 'SA_YD', 'SA_EH', 'SA_CM') if k in B}
TUR = {B['Tur']} if 'Tur' in B else set()
for lab, _ in TITLES:
    if lab not in B: out('%-10s NOT FOUND' % lab); continue
    b = B[lab]; n = NLINES.get(b, 0)
    hs = [h for h in RAW[b] if h]
    sh = collections.Counter(shape(h) for h in hs[:400])
    shs = ' '.join('%s:%d' % kv for kv in sh.most_common(2)) or '-'
    parts = []
    for tlab, tb in (('SA', SA), ('Tur', TUR)):
        if not tb or b in tb: continue
        m = collections.Counter()
        for x in tb:
            for key_ in ((b, x), (x, b)):
                for _, _, ct in LINKS.get(key_, ()): m[tname(ct)] += 1
        if m: parts.append('%s[%s]' % (tlab, ' '.join('%s=%d' % kv for kv in m.most_common(4))))
    ls = (' '.join(parts) or 'no links to SA/Tur') if HAVE_LINKS else 'links absent'
    out('%-10s id=%-6d lines=%-6d heRef=%5.1f%% part=%s shape=%s | %s' % (lab, b, n, 100.0 * len(hs) / (n or 1), DEFPART[b], shs, ls))

# ---- 4. simulation (sim3.py) ----
sec('4. simulation: lookup by (part,siman,seif) vs link ground truth (types commentary+related)')
if not (LINE_HAS_HEREF and HAVE_LINKS and GT):
    out('skipped: line.heRef, link columns or GT types absent')
else:
    out('note: missing heRef part = book default part; via() pairs use the first target per base line only')
    IDX = {}
    def key(p, b): return (p[1] or DEFPART[b],) + tuple(p[2][:2])
    for b in FAM:
        idx = {}
        for i, p in R[b].items():
            if not ok(p): continue
            k = key(p, b)
            idx.setdefault(k[:2], i)
            if len(k) > 2: idx.setdefault(k, i)
        IDX[b] = idx
    def links(A, Bk):
        for sl, tl, ct in LINKS.get((A, Bk), ()):
            if ct in GT: yield (sl, tl)
        for sl, tl, ct in LINKS.get((Bk, A), ()):
            if ct in GT: yield (tl, sl)
    def evalpairs(A, Bk, pairs, label):
        st = collections.Counter()
        for a, t in pairs:
            pa, pt = R[A].get(a), R[Bk].get(t)
            if not ok(pa) or not ok(pt): st['noref'] += 1; continue
            st['n'] += 1
            k = key(pa, A); idx = IDX[Bk]
            r = idx.get(k) if len(k) == 3 else None
            if r is None: r = idx.get(k[:2])
            if r is None: st['nomatch'] += 1; continue
            kr, kt = key(R[Bk][r], Bk), key(pt, Bk)
            if kr == kt: st['seif'] += 1
            if kr[:2] == kt[:2]: st['siman'] += 1
        n = st['n'] or 1
        out('%-26s n=%6d rightSiman=%5.1f exactSeif=%5.1f noMatch=%5.1f noRef=%d' % (
            label, st['n'], 100. * st['siman'] / n, 100. * st['seif'] / n, 100. * st['nomatch'] / n, st['noref']))
    SAP = [k for k in ('SA_OC', 'SA_YD', 'SA_EH', 'SA_CM') if k in B]
    COM = ['Gra', 'MB', 'Taz', 'MA', 'BiurHal', 'LevSerad', 'KafHaChaim', 'Tur', 'BY', 'AHS', 'SAHarav']
    for s in SAP:
        for x in COM:
            if x not in B: continue
            L = list(links(B[s], B[x]))
            if not L: continue
            evalpairs(B[s], B[x], L, '%s->%s' % (s, x))
            evalpairs(B[x], B[s], [(b, a) for a, b in L], '%s->%s' % (x, s))
    if 'Tur' in B:
        for x in ['BY', 'Bach', 'Prisha', 'Drisha', 'DM']:
            if x not in B: continue
            L = list(links(B[x], B['Tur']))
            if not L: out('%s<->Tur: no links' % x); continue
            evalpairs(B[x], B['Tur'], L, '%s->Tur' % x)
            evalpairs(B['Tur'], B[x], [(b, a) for a, b in L], 'Tur->%s' % x)
    def via(base, X, Y):
        if not all(k in B for k in (base, X, Y)): return
        mx, my = collections.defaultdict(list), collections.defaultdict(list)
        for a, b in links(B[base], B[X]): mx[a].append(b)
        for a, b in links(B[base], B[Y]): my[a].append(b)
        evalpairs(B[X], B[Y], [(xs[0], my[k][0]) for k, xs in mx.items() if k in my], '%s->%s via %s' % (X, Y, base))
    for X, Y in [('Gra', 'Taz'), ('Taz', 'Gra'), ('Gra', 'MB'), ('MB', 'MA'), ('MA', 'Taz'), ('KafHaChaim', 'MB'),
                 ('BiurHal', 'MB'), ('LevSerad', 'Taz')]: via('SA_OC', X, Y)
    for X, Y in [('BY', 'Bach'), ('Bach', 'Prisha'), ('DM', 'BY'), ('Drisha', 'Prisha')]: via('Tur', X, Y)

# ---- 5. heRef field meaning ----
sec('5. heRef field meaning (masked: N<int>=numeral field, T<md5:4>=text field, T..+N<int>=numeral word inside text)')
import hashlib
GERESH = re.compile('["\'\u05f3\u05f4]')
def mfield(x):
    cx = clean(x)
    if not cx: return 'E'
    v = numval(cx)
    if v is not None: return 'N%d' % v
    tag = 'T' + hashlib.md5(cx.encode('utf8')).hexdigest()[:4]
    ws = cx.split(' ')
    inner = [numval(w) for w in ws[1:]]
    inner = [v for v in inner if v is not None]
    return tag + ''.join('+N%d' % v for v in inner)
def mask(h):
    if not h: return '-'
    seps = ''.join(ch for ch in ',:.;|-' if ch in h)
    f = re.split('[%s]' % re.escape(seps), h) if seps else [h]
    return '%d[%s] %s' % (len(f), seps or 'none', ' '.join(mfield(x) for x in f))
def numstyle(b):
    st = collections.Counter()
    for h in (x for x in RAW[b] if x):
        seen_num = False
        for fi, x in enumerate(h.split(',')):
            raw = re.sub('[\u0591-\u05c7]', '', x).strip()
            if not raw: continue
            cx = clean(raw)
            if re.search(r'\d', raw): st['digits'] += 1
            v = numval(cx)
            if GERESH.search(raw) and v is not None: st['geresh'] += 1
            if fi > 0 and GERESH.search(raw) and v is None and len(cx) <= 4: st['geresh-not-numeral'] += 1
            if v and v > 400: st['>400'] += 1
            if v in (15, 16): st['15/16'] += 1
            if seen_num and v is None: st['after-numeral-not-numeral'] += 1
            if v is not None: seen_num = True
    return ' '.join('%s=%d' % kv for kv in sorted(st.items())) or 'none'
if not LINE_HAS_HEREF:
    out('skipped: line.heRef absent')
else:
    for lab, _ in TITLES:
        if lab not in B: continue
        b = B[lab]; hs = [h for h in RAW[b] if h]
        out('%s numerals: %s' % (lab, numstyle(b)))
        for k in range(3):
            if hs: out('   %s' % mask(hs[k * (len(hs) - 1) // 2]))
    PAIRS = []
    COMS = ['Gra', 'MB', 'Taz', 'MA', 'BiurHal', 'LevSerad', 'KafHaChaim', 'BY', 'AHS', 'SAHarav', 'Bach', 'Prisha', 'Drisha', 'DM']
    for x in COMS + ['Tur']:
        for base in ('SA_OC', 'Tur'):
            if x != base: PAIRS.append((x, base))
    PAIRS += [('SA_YD', 'Tur'), ('SA_EH', 'Tur'), ('SA_CM', 'Tur')]
    out('-- linked pairs (GT types; src | base), n1/n2 agreement')
    for x, base in PAIRS:
        if x not in B or base not in B or not HAVE_LINKS: continue
        A, Bk = B[x], B[base]
        L = sorted({(sl, tl) for sl, tl, ct in LINKS.get((A, Bk), ()) if ct in GT} |
                   {(tl, sl) for sl, tl, ct in LINKS.get((Bk, A), ()) if ct in GT})
        if not L: continue
        out('%s <-> %s: %d distinct linked line pairs' % (x, base, len(L)))
        for k in range(3):
            a, t = L[k * (len(L) - 1) // 2]
            out('   %s | %s' % (mask(H[A].get(a)), mask(H[Bk].get(t))))
        for i in (0, 1):
            st = collections.Counter(); off = collections.Counter(); n = 0; noff = 0
            for a, t in L:
                pa, pt = R[A].get(a), R[Bk].get(t)
                if not ok(pa) or not ok(pt) or len(pa[2]) <= i: continue
                n += 1; v = pa[2][i]
                if v == pt[2][0]: st['==b.n1'] += 1
                if len(pt[2]) > 1 and v == pt[2][1]: st['==b.n2'] += 1
                if len(pt[2]) > i: off[v - pt[2][i]] += 1; noff += 1
            if not n: out('   n%d: no parsed pairs' % (i + 1)); continue
            top = off.most_common(1)
            out('   src.n%d: n=%d ==base.n1 %.1f%% ==base.n2 %.1f%% offset_vs_base.n%d (over %d pairs) top=%s (%.1f%%)' % (
                i + 1, n, 100. * st['==b.n1'] / n, 100. * st['==b.n2'] / n, i + 1, noff,
                top[0][0] if top else '-', 100. * top[0][1] / noff if top else 0))

out('=== done in %.0f s ===' % (time.time() - T0))
