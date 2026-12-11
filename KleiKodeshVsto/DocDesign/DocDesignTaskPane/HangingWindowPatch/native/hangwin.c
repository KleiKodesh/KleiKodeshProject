// hangwin.dll - clean "window" (hanging indent under the first word) for KleiKodesh DocDesign.
// Research: KleiKodeshVsto\MsWordPatch\FINDINGS.md, case 4.
//
// A window paragraph is stored as a plain hanging indent: first-line indent -W, left indent W + 2k twips, where
// k = window lines (1 or 2). Without this DLL Word shows a normal hanging indent of the W the add-in measured.
//
// 1. Window end. Per line, Word decides "is this the paragraph's first line?" in WWLIB!ApplyPapToLine(Legacy) and sets
//    bit 7 of lslinerestr+0x20, which makes Line Services add the first-line indent. We set that bit also on every line
//    after the window, so those lines get -W too and run at full width.
// 2. Native W (follows edits). While line 1 is fetched (LserrFetchRun) we note the cp of its first space; when
//    FormatLineCore has built line 1 we ask Word for that cp's position (LserrQueryLineCpPpointCore) = W in page units.
//    Line 1 does not depend on W (its indent is only the 2k-twip marker). W is cached by first-line cp and written into
//    the paragraph client's twips (left W + 2k, first -W) before Word builds the paragraph's lspap (LserrFetchPap*).
//    Word's stored paragraph properties are not touched. A changed first word shows from the next layout of the
//    paragraph, which Word does right after an edit.
// The marker is read in exact twips from Word's paragraph client: +0x1ac left, +0x1b0 first (FLILS+0x1d0 -> paraclient).
// All hooked functions are found by RVA and checked against their exact prologue bytes; on any other build nothing is
// patched (all or none).
#include <windows.h>
#include <tlhelp32.h>

typedef unsigned __int64 Q;
typedef void (*PFN_APL)(Q,Q,Q,Q,Q,Q,Q);                 // ApplyPapToLine(FLILS*, GRFLO, lslinerestr*, long cp, ...)
typedef void (*PFN_APLLEG)(Q,Q,Q,Q,Q,Q,Q,Q,Q);          // ApplyPapToLineLegacy(FLILS*, GRFLO, lslinerestr*, long cp, ...)
typedef LONG (*PFN_FP)(Q,Q,Q,Q,Q,Q,Q);                  // LserrFetchPap(paraclient, FIGU&, long, long, CPOS& (cp at +0), CSO&, lspap*)
typedef LONG (*PFN_FPLEG)(Q,Q,Q,Q,Q);                   // LserrFetchPapLegacy(paraclient, FIGU&, long cp, long, lspap*)
typedef LONG (*PFN_FR)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);            // LserrFetchRun(ols*, paraclient*, recreate*, span, long cp, ..., LSFETCHRESULT*)
typedef void (*PFN_FLC)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q); // FormatLineCore(..., arg16 = TCntPtr<FLILS const>* out)
typedef LONG (*PFN_CPMIN)(Q);                           // FLILS::CpMin
typedef LONG (*PFN_QRY)(Q, LONG, int, DWORD, void*, LONG*, void*);   // LserrQueryLineCpPpointCore(FLILS*, cp, 1, depth, sub*, &depth, lscell*)
static PFN_APL g_apl; static PFN_APLLEG g_aplLeg; static PFN_FP g_fp; static PFN_FPLEG g_fpLeg; static PFN_FR g_fr; static PFN_FLC g_flc;
static PFN_CPMIN g_cpMin; static PFN_QRY g_query;
typedef void (*PFN_DOD)(Q);                            // DOD::~DOD(this)
static PFN_DOD g_dod;
#define RVA_CPMIN 0x67188
#define RVA_QUERY 0x4bff0
static volatile LONG g_enabled = 1;
static volatile LONG g_calls, g_flagged, g_window, g_measured, g_applied;

#define FIRSTLINE_BIT 0x80
#define KMAX 3
#define FLILS_PARACLIENT 0x1d0      // FLILS::Plsparaclient (WWLIB build checked by the prologues)
#define PC_LEFT 0x1ac               // paragraph left indent, twips
#define PC_FIRST 0x1b0              // paragraph first-line indent, twips
#define FMT_FIRST 0x30              // ILsFormatter: lspap copy at +0x10 -> first-line indent
#define FMT_LEFT 0x34               //   left indent (page units)
#define PAGE_UNITS_PER_TWIP 204.8   // page-layout passes; other passes use device units (~140/inch)

// Marker in twips: first < 0 and left + first = 2k (k = 1..3). Returns k, 0 = not a window paragraph.
__declspec(dllexport) int HangWinWindowOf(LONG left, LONG first) {
    if (first >= 0) return 0;
    LONG extra = left + first;
    if (extra != 2 && extra != 4 && extra != 6) return 0;
    return (int)(extra / 2);
}

// Pure decision, exported for unit tests. Returns 1 when the line must be marked "first line" (full width).
__declspec(dllexport) int HangWinDecide(int window, int isFirst, LONG cp, LONG* first, LONG* n, LONG* cps) {
    if (isFirst) { *first = cp; *n = 0; return 0; }
    if (window <= 0 || *first < 0 || cp <= *first) return 0;
    if (window > KMAX) window = KMAX;
    for (LONG i = 0; i < *n; i++) if (cps[i] == cp) return 0;          // a window line seen before (re-format)
    if (*n < window) {                                                  // keep the `window` smallest cps after line 1
        LONG i = *n;
        while (i > 0 && cps[i - 1] > cp) { cps[i] = cps[i - 1]; i--; }
        cps[i] = cp; (*n)++;
        return 0;
    }
    return cp > cps[*n - 1];
}

// Window paragraphs seen, shared by all layout passes and threads. Keyed exactly by document + the paragraph's
// first-line cp, which Word itself keeps on the paraclient (CpFirstLineTemp, what ApplyPapToLine compares the line cp
// with), so no line is ever matched to a neighbouring or out-of-date paragraph.
// cps = the first k line starts after line 1 (the window lines); w = native W in twips (0 = not measured yet).
typedef struct { Q doc; LONG k, firstCp, n, cps[KMAX], w; } PARA;
// Hash table, open addressing, grows (doubles) at 3/4 full: no limit, no live entry is ever dropped. ~40 bytes a
// paragraph. A document's entries are removed when Word destroys its DOD (document closed), and the table shrinks.
static PARA* g_para; static int g_cap, g_count; static SRWLOCK g_lock = SRWLOCK_INIT;
static int Home(Q doc, LONG firstCp, int cap) { unsigned long long h = (doc ^ (doc >> 17)) * 0x9E3779B97F4A7C15ull ^ (unsigned)firstCp * 0x85EBCA6Bu; return (int)((h ^ (h >> 29)) & (unsigned)(cap - 1)); }

// Document of a paraclient: [[pc+8]+0xf0] = DOD*.
#define PC_DOCOBJ 0x8
#define DOCOBJ_DOD 0xf0
static Q DocOf(Q pc) { Q d = 0; __try { Q o = *(Q*)(pc + PC_DOCOBJ); if (o) d = *(Q*)(o + DOCOBJ_DOD); } __except (EXCEPTION_EXECUTE_HANDLER) {} return d; }

// The paragraph's first-line cp, as ApplyPapToLine gets it (Am::FUseParaClientExtraProp ? extraprop : deprecated).
typedef BOOLEAN (*PFN_FUSE)(void); typedef Q (*PFN_GETEXT)(Q); typedef LONG (*PFN_CPFIRST)(Q);
static PFN_FUSE g_fUseExt; static PFN_GETEXT g_getExt; static PFN_CPFIRST g_cpFirstExt, g_cpFirstDep;
#define RVA_FUSEEXT 0x67800
#define RVA_GETEXT 0x67820
#define RVA_CPFIRSTEXT 0x55350
#define RVA_CPFIRSTDEP 0x1489350
static LONG ParaFirstCp(Q pc) {
    LONG cp = -1;
    __try { cp = g_fUseExt() ? g_cpFirstExt(g_getExt(pc)) : g_cpFirstDep(pc); } __except (EXCEPTION_EXECUTE_HANDLER) { cp = -1; }
    return cp;
}

static int Find(Q doc, LONG firstCp) {                  // lock held
    if (!g_cap) return -1;
    for (int i = Home(doc, firstCp, g_cap); g_para[i].k; i = (i + 1) & (g_cap - 1))
        if (g_para[i].doc == doc && g_para[i].firstCp == firstCp) return i;
    return -1;
}
static int Slot(PARA* t, int cap, Q doc, LONG firstCp) {
    int i = Home(doc, firstCp, cap); while (t[i].k) i = (i + 1) & (cap - 1); return i;
}
static int Insert(Q doc, LONG firstCp, LONG k) {        // lock held; not found before. -1 only if out of memory
    if ((g_count + 1) * 4 > g_cap * 3) {
        int cap = g_cap ? g_cap * 2 : 4096;
        PARA* t = (PARA*)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, (SIZE_T)cap * sizeof(PARA));
        if (!t) return -1;
        for (int j = 0; j < g_cap; j++) if (g_para[j].k) t[Slot(t, cap, g_para[j].doc, g_para[j].firstCp)] = g_para[j];
        if (g_para) HeapFree(GetProcessHeap(), 0, g_para);
        g_para = t; g_cap = cap;
    }
    int i = Slot(g_para, g_cap, doc, firstCp);
    g_para[i].doc = doc; g_para[i].firstCp = firstCp; g_para[i].w = 0; g_para[i].n = 0; g_para[i].k = k;
    g_count++;
    return i;
}

#ifdef HANGWIN_RESEARCH
#include <stdio.h>
static char g_log[64 << 20]; static volatile LONG g_logn;
static void Logf(const char* fmt, ...) { char b[600]; va_list a; va_start(a, fmt); int n = vsprintf(b, fmt, a); va_end(a);
    LONG at = InterlockedExchangeAdd(&g_logn, n); if (at + n < (LONG)sizeof g_log) memcpy(g_log + at, b, n); }
__declspec(dllexport) int WINAPI HangWinDump(int unused) {
    (void)unused; FILE* f = fopen("C:\\Users\\Admin\\AppData\\Local\\Temp\\claude\\s\\144392805684\\scratchpad\\probe.txt", "wb");
    if (!f) return 0; fwrite(g_log, 1, g_logn < (LONG)sizeof g_log ? g_logn : (LONG)sizeof g_log, f); fclose(f); return g_logn; }
#define LOGF(...) Logf(__VA_ARGS__)
#else
#define LOGF(...) ((void)0)
#endif
static __declspec(thread) LONG t_firstCp = -1, t_spaceCp = -1;   // line 1 being built on this thread, its first space

static void AfterLine(Q flils, Q restr, LONG cp) {
    InterlockedIncrement(&g_calls);
    if (!restr || !flils || !g_enabled) return;
    LONG left, first; Q pc;
    __try {
        pc = *(Q*)(flils + FLILS_PARACLIENT); if (!pc) return;
        left = *(LONG*)(pc + PC_LEFT); first = *(LONG*)(pc + PC_FIRST);
    } __except (EXCEPTION_EXECUTE_HANDLER) { return; }
    int k = HangWinWindowOf(left, first);
    if (!k) return;
    InterlockedIncrement(&g_window);
    Q doc = DocOf(pc); LONG paraCp = ParaFirstCp(pc);
    if (!doc || paraCp < 0 || cp < paraCp) return;
    DWORD* flags = (DWORD*)(restr + 0x20);
    int flag = 0;
    AcquireSRWLockExclusive(&g_lock);
    int i = Find(doc, paraCp);
    if (i < 0) i = Insert(doc, paraCp, k);
    if (i < 0) { ReleaseSRWLockExclusive(&g_lock); return; }
    if (g_para[i].k != k) { g_para[i].k = k; g_para[i].n = 0; }
    if (cp == paraCp) { t_firstCp = cp; t_spaceCp = -1; g_para[i].n = 0; }
    else flag = HangWinDecide(k, 0, cp, &g_para[i].firstCp, &g_para[i].n, g_para[i].cps);
    ReleaseSRWLockExclusive(&g_lock);
    LOGF("L doc=%llx para=%ld cp=%ld k=%d first=%d flag=%d\n", doc, paraCp, cp, k, (*flags & FIRSTLINE_BIT) != 0, flag);
    if (flag) { *flags |= FIRSTLINE_BIT; InterlockedIncrement(&g_flagged); }
}

// Word destroys a document (DOD::~DOD): drop its entries; rebuild the table at a size fitting what is left.
static void Forget(Q doc) {
    AcquireSRWLockExclusive(&g_lock);
    int gone = 0;
    for (int j = 0; j < g_cap; j++) if (g_para[j].k && g_para[j].doc == doc) gone++;
    if (gone) {
        int left = g_count - gone, cap = 4096;
        while (left * 4 > cap * 3 / 2) cap *= 2;                        // at most ~3/8 full after the rebuild
        PARA* t = left ? (PARA*)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, (SIZE_T)cap * sizeof(PARA)) : NULL;
        if (t || !left) {
            for (int j = 0; j < g_cap; j++)
                if (g_para[j].k && g_para[j].doc != doc) t[Slot(t, cap, g_para[j].doc, g_para[j].firstCp)] = g_para[j];
            HeapFree(GetProcessHeap(), 0, g_para);
            g_para = t; g_cap = t ? cap : 0; g_count = left;
        } else {                                                        // out of memory: mark dead entries harmlessly
            for (int j = 0; j < g_cap; j++) if (g_para[j].k && g_para[j].doc == doc) g_para[j].doc = 0;
        }
    }
    ReleaseSRWLockExclusive(&g_lock);
}
static void HookDod(Q self) { Forget(self); g_dod(self); }

// Before Word builds the lspap: put the measured W into the paraclient's twips (sum, i.e. k, unchanged).
static void ApplyW(Q pc, LONG paraCp) {
    if (!pc || paraCp < 0 || !g_enabled) return;
    __try {
        LONG* l = (LONG*)(pc + PC_LEFT); LONG* f = (LONG*)(pc + PC_FIRST);
        LONG k = HangWinWindowOf(*l, *f); if (!k) return;
        Q doc = DocOf(pc); if (!doc) return;
        AcquireSRWLockShared(&g_lock);
        int i = Find(doc, paraCp);
        LONG w = i >= 0 ? g_para[i].w : 0;
        ReleaseSRWLockShared(&g_lock);
        LOGF("A t=%lu doc=%llx para=%ld k=%ld left=%ld first=%ld w=%ld\n", GetCurrentThreadId(), doc, paraCp, k, *l, *f, w);
        if (w > 0 && w != -*f) { *l = w + 2 * k; *f = -w; InterlockedIncrement(&g_applied); }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
static void HookApl(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7) { g_apl(a1, a2, a3, a4, a5, a6, a7); AfterLine(a1, a3, (LONG)a4); }
static void HookAplLeg(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9) {
    g_aplLeg(a1, a2, a3, a4, a5, a6, a7, a8, a9); AfterLine(a1, a3, (LONG)a4);
}
static LONG HookFp(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7) {
    LONG cp = -1; __try { if (a5) cp = *(LONG*)a5; } __except (EXCEPTION_EXECUTE_HANDLER) {}
    ApplyW(a1, cp);
    return g_fp(a1, a2, a3, a4, a5, a6, a7);
}
static LONG HookFpLeg(Q a1, Q a2, Q a3, Q a4, Q a5) { if (a1) ApplyW(a1, ParaFirstCp(a1)); return g_fpLeg(a1, a2, a3, a4, a5); }

// Text of line 1 of a window paragraph: note the cp of its first space.
static LONG HookFr(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10) {
    LONG e = g_fr(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10);
    if (e || t_firstCp < 0 || t_spaceCp != -1 || !a10) return e;
    __try {
        const WCHAR* w = *(const WCHAR**)a10; LONG n = *(LONG*)(a10 + 8), cp = (LONG)a5;
        if (w && cp >= t_firstCp)
            for (LONG i = 0; i < n && i < 4096; i++) if (w[i] == 0x20) { t_spaceCp = cp + i; break; }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
    return e;
}
// Line built: if it is line 1 of a window paragraph (page units), measure W = position of the cp after the first space.
static void HookFlc(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15, Q a16) {
    g_flc(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16);
    if (t_spaceCp < 0 || !a16 || !g_enabled) return;
    LONG firstCp = t_firstCp, spaceCp = t_spaceCp;
    __try {
        Q flils = *(Q*)a16; if (!flils) return;
        LOGF("F first=%ld space=%ld cpmin=%ld\n", firstCp, spaceCp, g_cpMin(flils));
        if (g_cpMin(flils) != firstCp) return;
        t_spaceCp = -2;                                                 // once per line 1
        Q pc = *(Q*)(flils + FLILS_PARACLIENT); if (!pc) return;
        LONG left = *(LONG*)(pc + PC_LEFT), first = *(LONG*)(pc + PC_FIRST);
        LONG k = HangWinWindowOf(left, first); if (!k) return;
        static __declspec(thread) BYTE sub[16 * 0x100], cell[0x200];
        LONG depth = 0;
        memset(cell, 0, sizeof cell);
#ifdef HANGWIN_RESEARCH
        for (LONG c = spaceCp - 1; c <= spaceCp + 2; c++) {
            LONG d2 = 0; memset(cell, 0, sizeof cell);
            LONG e2 = g_query(flils, c, 1, 16, sub, &d2, cell); LONG* cl = (LONG*)cell;
            LOGF("Q first=%ld cp=%ld e=%ld d=%ld cell=%ld %ld %ld %ld %ld %ld %ld %ld %ld %ld %ld %ld\n", firstCp, c, e2, d2,
                 cl[0], cl[1], cl[2], cl[3], cl[4], cl[5], cl[6], cl[7], cl[8], cl[9], cl[10], cl[11]);
        }
        depth = 0; memset(cell, 0, sizeof cell);
#endif
        if (g_query(flils, spaceCp + 1, 1, 16, sub, &depth, cell) != 0) return;
        // depth > 1: the first word sits in a nested run of the other direction (e.g. English in an RTL paragraph);
        // u is then not the distance from the line start. Keep the add-in's W for such paragraphs.
        if (depth != 1) {
            AcquireSRWLockExclusive(&g_lock); int i = Find(DocOf(pc), firstCp); if (i >= 0) g_para[i].w = 0; ReleaseSRWLockExclusive(&g_lock);
            return;
        }
        LONG u = *(LONG*)(cell + 8);
        LOGF("U first=%ld u=%ld\n", firstCp, u);
        if (u < 5000) return;                                           // device-unit pass: page passes measure
        LONG w = (LONG)(u / PAGE_UNITS_PER_TWIP + 0.5) - 2 * k;         // line 1 starts at the 2k-twip marker
        if (w <= 0 || w > 14400) return;
        AcquireSRWLockExclusive(&g_lock);
        int i = Find(DocOf(pc), firstCp);
        if (i >= 0) g_para[i].w = w;
        LOGF("M t=%lu doc=%llx first=%ld space=%ld u=%ld w=%ld slot=%d\n", GetCurrentThreadId(), DocOf(pc), firstCp, spaceCp, u, w, i);
        ReleaseSRWLockExclusive(&g_lock);
        InterlockedIncrement(&g_measured);
        // Use it in this layout too: the paraclient (later passes) and the formatter's lspap copy (lines 2.. of this one).
        if (w != -first) {
            *(LONG*)(pc + PC_LEFT) = w + 2 * k; *(LONG*)(pc + PC_FIRST) = -w;
            if (a14) {
                LONG* ff = (LONG*)(a14 + FMT_FIRST); LONG* fl = (LONG*)(a14 + FMT_LEFT);
                LONG sum = *ff + *fl, want = (LONG)((w + 2 * k) * PAGE_UNITS_PER_TWIP + 0.5);
                if (*fl > 5000 && (*fl > (LONG)(left * PAGE_UNITS_PER_TWIP) - 1000 && *fl < (LONG)(left * PAGE_UNITS_PER_TWIP) + 1000)) { *fl = want; *ff = sum - want; }
            }
            InterlockedIncrement(&g_applied);
        }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
}

// Called by the add-in. Returns 1 when the hooks are installed (Word build recognised), else 0.
__declspec(dllexport) int WINAPI HangWinConfigure(int enabled) { InterlockedExchange(&g_enabled, enabled ? 1 : 0); return g_apl != NULL; }
// Diagnostics: 0 lines seen, 1 flagged full width, 2 lines in window paragraphs, 3 W measured, 4 W applied, 5 entries in the table, 6 table slots.
__declspec(dllexport) int WINAPI HangWinCount(int what) {
    switch (what) { case 1: return g_flagged; case 2: return g_window; case 3: return g_measured; case 4: return g_applied; case 5: return g_count; case 6: return g_cap; default: return g_calls; }
}

// ---- install -------------------------------------------------------------------------------------------------------
typedef struct { DWORD rva; BYTE len; BYTE bytes[20]; void* hook; void** orig; BYTE* target; BYTE* tramp; } HOOKDEF;
static HOOKDEF g_defs[] = {
    { 0x19f7e10, 16, { 0x48,0x89,0x5c,0x24,0x10, 0x55, 0x56, 0x57, 0x41,0x54, 0x41,0x55, 0x41,0x56, 0x41,0x57 },
      (void*)HookApl, (void**)&g_apl },                                                     // ApplyPapToLine
    { 0x00510a8, 16, { 0x48,0x89,0x5c,0x24,0x10, 0x55, 0x56, 0x57, 0x41,0x54, 0x41,0x55, 0x41,0x56, 0x41,0x57 },
      (void*)HookAplLeg, (void**)&g_aplLeg },                                               // ApplyPapToLineLegacy
    { 0x19feefc, 18, { 0x40,0x53, 0x55, 0x56, 0x57, 0x41,0x56, 0x48,0x83,0xec,0x30, 0x80,0xb9,0x11,0x01,0x00,0x00,0x00 },
      (void*)HookFp, (void**)&g_fp },                                                       // LserrFetchPap
    { 0x0039ca0, 20, { 0x40,0x53, 0x55, 0x56, 0x57, 0x41,0x56, 0x41,0x57, 0x48,0x83,0xec,0x28, 0x80,0xb9,0x11,0x01,0x00,0x00,0x00 },
      (void*)HookFpLeg, (void**)&g_fpLeg },                                                 // LserrFetchPapLegacy
    { 0x0055860, 15, { 0x40,0x53, 0x55, 0x56, 0x57, 0x48,0x83,0xec,0x68, 0x49,0x8b,0xf1, 0x49,0x8b,0xe8 },
      (void*)HookFr, (void**)&g_fr },                                                       // LserrFetchRun
    { 0x006c120, 15, { 0x48,0x8b,0xc4, 0x55, 0x53, 0x56, 0x57, 0x41,0x54, 0x41,0x55, 0x41,0x56, 0x41,0x57 },
      (void*)HookFlc, (void**)&g_flc },                                                     // FormatLineCore
    { 0x0f2ec80, 14, { 0x40,0x53, 0x55, 0x56, 0x57, 0x41,0x56, 0x48,0x83,0xec,0x20, 0x48,0x8b,0xd9 },
      (void*)HookDod, (void**)&g_dod },                                                     // DOD::~DOD
};
#define NDEFS (sizeof g_defs / sizeof g_defs[0])

// Other threads of Word are paused while the jumps are written, so none runs half-written bytes.
static int SuspendOthers(HANDLE* th, int max) {
    int n = 0; DWORD me = GetCurrentThreadId(), pid = GetCurrentProcessId();
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    THREADENTRY32 te; te.dwSize = sizeof te;
    for (BOOL ok = Thread32First(snap, &te); ok && n < max; ok = Thread32Next(snap, &te)) {
        if (te.th32OwnerProcessID != pid || te.th32ThreadID == me) continue;
        HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT, FALSE, te.th32ThreadID);
        if (!h) continue;
        if (SuspendThread(h) == (DWORD)-1) { CloseHandle(h); continue; }
        th[n++] = h;
    }
    CloseHandle(snap);
    return n;
}
static BOOL AnyInside(HANDLE* th, int n, BYTE* p, int len) {
    for (int i = 0; i < n; i++) {
        CONTEXT c; c.ContextFlags = CONTEXT_CONTROL;
        if (GetThreadContext(th[i], &c) && c.Rip > (DWORD64)p && c.Rip < (DWORD64)(p + len)) return TRUE;
    }
    return FALSE;
}
static void ResumeAll(HANDLE* th, int n) { for (int i = 0; i < n; i++) { ResumeThread(th[i]); CloseHandle(th[i]); } }

static BOOL Install(void) {
    BYTE* wwlib = (BYTE*)GetModuleHandleW(L"wwlib.dll");
    if (!wwlib) return FALSE;
    __try {
        for (int i = 0; i < (int)NDEFS; i++)
            if (memcmp(wwlib + g_defs[i].rva, g_defs[i].bytes, g_defs[i].len) != 0) return FALSE;   // unknown build
    } __except (EXCEPTION_EXECUTE_HANDLER) { return FALSE; }
    static const BYTE cpMinBytes[] = { 0x40,0x53, 0x48,0x83,0xec,0x20, 0x48,0x8b,0xd9 };            // FLILS::CpMin
    static const BYTE queryBytes[] = { 0x48,0x8b,0xc4, 0x48,0x89,0x58,0x18, 0x55, 0x56, 0x57 };   // LserrQueryLineCpPpointCore
    static const BYTE fUseBytes[] = { 0x8a,0x05 };                                              // Am::FUseParaClientExtraProp
    static const BYTE getExtBytes[] = { 0x48,0x89,0x5c,0x24,0x08, 0x57, 0x48,0x83,0xec,0x20, 0x48,0x8d,0x59,0x08 };   // ParaClientExtrapropGetOrCreate
    static const BYTE cpExtBytes[] = { 0x40,0x53, 0x48,0x83,0xec,0x20, 0x48,0x8b,0xd9, 0x48,0x8b,0x49,0x68 };   // ParaClientExtraProperty::CpFirstLineTemp
    static const BYTE cpDepBytes[] = { 0x40,0x53, 0x48,0x83,0xec,0x20, 0x48,0x8b,0xd9, 0x48,0x8b,0x89,0x98,0x02,0x00,0x00 };   // lsparaclient::CpFirstLineTemp_Deprecated
    if (memcmp(wwlib + RVA_CPMIN, cpMinBytes, sizeof cpMinBytes) || memcmp(wwlib + RVA_QUERY, queryBytes, sizeof queryBytes)
        || memcmp(wwlib + RVA_FUSEEXT, fUseBytes, sizeof fUseBytes) || memcmp(wwlib + RVA_GETEXT, getExtBytes, sizeof getExtBytes)
        || memcmp(wwlib + RVA_CPFIRSTEXT, cpExtBytes, sizeof cpExtBytes) || memcmp(wwlib + RVA_CPFIRSTDEP, cpDepBytes, sizeof cpDepBytes)) return FALSE;
    g_fUseExt = (PFN_FUSE)(wwlib + RVA_FUSEEXT); g_getExt = (PFN_GETEXT)(wwlib + RVA_GETEXT);
    g_cpFirstExt = (PFN_CPFIRST)(wwlib + RVA_CPFIRSTEXT); g_cpFirstDep = (PFN_CPFIRST)(wwlib + RVA_CPFIRSTDEP);
    g_cpMin = (PFN_CPMIN)(wwlib + RVA_CPMIN); g_query = (PFN_QRY)(wwlib + RVA_QUERY);
    for (int i = 0; i < (int)NDEFS; i++) {
        HOOKDEF* d = &g_defs[i];
        d->target = wwlib + d->rva;
        d->tramp = (BYTE*)VirtualAlloc(NULL, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
        if (!d->tramp) return FALSE;
        memcpy(d->tramp, d->target, d->len);
        d->tramp[d->len] = 0xFF; d->tramp[d->len + 1] = 0x25; *(DWORD*)(d->tramp + d->len + 2) = 0;   // jmp [rip+0]
        *(ULONG_PTR*)(d->tramp + d->len + 6) = (ULONG_PTR)(d->target + d->len);
        DWORD old; VirtualProtect(d->tramp, 64, PAGE_EXECUTE_READ, &old);
        *d->orig = d->tramp;                                            // set before the jumps go live
    }
    DWORD olds[NDEFS];
    for (int i = 0; i < (int)NDEFS; i++)
        if (!VirtualProtect(g_defs[i].target, g_defs[i].len, PAGE_EXECUTE_READWRITE, &olds[i])) {
            for (int j = 0; j < i; j++) VirtualProtect(g_defs[j].target, g_defs[j].len, olds[j], &olds[j]);
            return FALSE;
        }
    HANDLE th[256]; int nth = SuspendOthers(th, 256);
    BOOL busy = FALSE;
    for (int i = 0; i < (int)NDEFS && !busy; i++) busy = AnyInside(th, nth, g_defs[i].target, g_defs[i].len);
    if (!busy)
        for (int i = 0; i < (int)NDEFS; i++) {
            BYTE patch[20]; patch[0] = 0xFF; patch[1] = 0x25; *(DWORD*)(patch + 2) = 0;
            *(ULONG_PTR*)(patch + 6) = (ULONG_PTR)g_defs[i].hook;
            for (int b = 14; b < g_defs[i].len; b++) patch[b] = 0x90;
            memcpy(g_defs[i].target, patch, g_defs[i].len);
        }
    ResumeAll(th, nth);
    for (int i = 0; i < (int)NDEFS; i++) {
        VirtualProtect(g_defs[i].target, g_defs[i].len, olds[i], &olds[i]);
        FlushInstructionCache(GetCurrentProcess(), g_defs[i].target, g_defs[i].len);
    }
    if (busy) { g_apl = NULL; return FALSE; }                           // a thread was mid-prologue: Word left as is
    return TRUE;
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
