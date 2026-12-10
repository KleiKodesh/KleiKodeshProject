// hangwin.dll - clean "window" (hanging indent under the first word) for KleiKodesh DocDesign.
// Research: KleiKodeshVsto\MsWordPatch\FINDINGS.md, case 4.
//
// A window paragraph is stored as a plain hanging indent: first-line indent -W, left indent W + 2k twips, where
// k = window lines (1 or 2). Without this DLL Word shows a normal hanging indent.
// Per line, Word decides "is this the paragraph's first line?" in WWLIB!ApplyPapToLine / ApplyPapToLineLegacy and then
// sets bit 7 of lslinerestr+0x20, which makes Line Services add the first-line indent. We set that bit also on every
// line after the window, so those lines get -W too and run at full width.
// The marker is read in exact twips from Word's paragraph client: FLILS+0x1d0 -> paraclient, +0x1ac left, +0x1b0 first
// (the lspap copies are in layout or device units, where 2 twips can round away).
// Both functions are found by RVA and checked against their exact prologue bytes; on any other build nothing is patched.
#include <windows.h>
#include <tlhelp32.h>

typedef unsigned __int64 Q;
typedef void (*PFN_APL)(Q,Q,Q,Q,Q,Q,Q);                 // ApplyPapToLine(FLILS*, GRFLO, lslinerestr*, long cp, ...)
typedef void (*PFN_APLLEG)(Q,Q,Q,Q,Q,Q,Q,Q,Q);          // ApplyPapToLineLegacy(FLILS*, GRFLO, lslinerestr*, long cp, ...)
static PFN_APL g_apl; static PFN_APLLEG g_aplLeg;
static volatile LONG g_enabled = 1;
static volatile LONG g_calls, g_flagged, g_window;

#define FIRSTLINE_BIT 0x80
#define KMAX 3
#define FLILS_PARACLIENT 0x1d0      // FLILS::Plsparaclient (WWLIB build checked by the prologues)
#define PC_LEFT 0x1ac               // paragraph left indent, twips
#define PC_FIRST 0x1b0              // paragraph first-line indent, twips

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

// Window paragraphs seen, shared by all layout passes and threads (Word formats a paragraph's lines in several passes,
// interleaved, with a fresh paraclient per line on some): keyed by the first line's cp and the paragraph's indents.
// A line belongs to the entry with the same indents and the largest first-line cp below it.
typedef struct { LONG left, first, firstCp, n, cps[KMAX]; } PARA;
#define NPARA 128
static PARA g_para[NPARA]; static int g_paraNext; static SRWLOCK g_lock = SRWLOCK_INIT;

#ifdef HANGWIN_RESEARCH
void ResearchFirstLine(LONG cp);
#endif
static void AfterLine(Q flils, Q restr, LONG cp) {
    InterlockedIncrement(&g_calls);
    if (!restr || !flils || !g_enabled) return;
    LONG left, first;
    __try {
        Q pc = *(Q*)(flils + FLILS_PARACLIENT); if (!pc) return;
        left = *(LONG*)(pc + PC_LEFT); first = *(LONG*)(pc + PC_FIRST);
    } __except (EXCEPTION_EXECUTE_HANDLER) { return; }
    int k = HangWinWindowOf(left, first);
    if (!k) return;
    InterlockedIncrement(&g_window);
    DWORD* flags = (DWORD*)(restr + 0x20);
    int flag = 0;
    AcquireSRWLockExclusive(&g_lock);
    if (*flags & FIRSTLINE_BIT) {
#ifdef HANGWIN_RESEARCH
        ResearchFirstLine(cp);
#endif
        int i = 0; while (i < NPARA && !(g_para[i].firstCp == cp && g_para[i].left == left && g_para[i].first == first)) i++;
        if (i == NPARA) { i = g_paraNext; g_paraNext = (g_paraNext + 1) % NPARA; }
        g_para[i].left = left; g_para[i].first = first; g_para[i].firstCp = cp;
        if (g_para[i].n > k) g_para[i].n = 0;
    } else {
        int best = -1;
        for (int i = 0; i < NPARA; i++)
            if (g_para[i].left == left && g_para[i].first == first && g_para[i].firstCp < cp && (g_para[i].left || g_para[i].first)
                && (best < 0 || g_para[i].firstCp > g_para[best].firstCp)) best = i;
        if (best >= 0) flag = HangWinDecide(k, 0, cp, &g_para[best].firstCp, &g_para[best].n, g_para[best].cps);
    }
    ReleaseSRWLockExclusive(&g_lock);
    if (flag) { *flags |= FIRSTLINE_BIT; InterlockedIncrement(&g_flagged); }
}

static void HookApl(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7) { g_apl(a1, a2, a3, a4, a5, a6, a7); AfterLine(a1, a3, (LONG)a4); }
static void HookAplLeg(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9) {
    g_aplLeg(a1, a2, a3, a4, a5, a6, a7, a8, a9); AfterLine(a1, a3, (LONG)a4);
}

#ifdef HANGWIN_RESEARCH
#include <stdio.h>
typedef LONG (*PFN_FR)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);   // LserrFetchRun(ols*, paraclient*, recreate*, lsspan, cp, ul, int, lsstyle*, addinfo*, LSFETCHRESULT*)
static PFN_FR g_fr;
static char g_log[200000]; static volatile LONG g_logn;
static void Log(const char* s) { LONG n = (LONG)strlen(s); LONG at = InterlockedExchangeAdd(&g_logn, n) ; if (at + n < (LONG)sizeof g_log) memcpy(g_log + at, s, n); }
__declspec(dllexport) int WINAPI HangWinDump(int unused) {
    (void)unused; FILE* f = fopen("C:\\Users\\Public\\Documents\\KleiKodeshProject\\KleiKodeshVsto\\MsWordPatch\\hangfirst\\probe.txt", "wb");
    if (!f) return 0; LONG n = g_logn < (LONG)sizeof g_log ? g_logn : (LONG)sizeof g_log; fwrite(g_log, 1, n, f); fclose(f); return n;
}
typedef void (*PFN_FLC)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);   // FormatLineCore(..., TCntPtr<FLILS const>* out) - 16 args
typedef LONG (*PFN_CPMIN)(Q);
typedef LONG (*PFN_QRY)(Q, LONG, int, DWORD, void*, LONG*, void*);   // LserrQueryLineCpPpointCore
static PFN_FLC g_flc;
static __declspec(thread) LONG t_firstCp = -1, t_spaceCp = -1;
void ResearchFirstLine(LONG cp) { t_firstCp = cp; t_spaceCp = -1; }
static LONG HookFr(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10) {
    LONG e = g_fr(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10);
    __try {
        if (e || t_firstCp < 0 || t_spaceCp >= 0 || !a10) return e;
        WCHAR* w = *(WCHAR**)a10; LONG n = *(LONG*)(a10 + 8), cp = (LONG)a5;
        if (cp < t_firstCp || !w) return e;
        for (LONG i = 0; i < n && i < 4096; i++) if (w[i] == 0x20) { t_spaceCp = cp + i; break; }
    } __except (1) {}
    return e;
}
static void HookFlc(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15, Q a16) {
    g_flc(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16);
    __try {
        if (t_spaceCp < 0 || !a16) return;
        Q flils = *(Q*)a16; if (!flils) return;
        BYTE* ww = (BYTE*)GetModuleHandleW(L"wwlib.dll");
        LONG cpMin = ((PFN_CPMIN)(ww + 0x67188))(flils);
        if (cpMin != t_firstCp) return;
        static BYTE sub[16 * 0x100]; static BYTE cell[0x200]; LONG depth = 0;
        memset(sub, 0, sizeof sub); memset(cell, 0, sizeof cell);
        LONG e = ((PFN_QRY)(ww + 0x4bff0))(flils, t_spaceCp + 1, 1, 16, sub, &depth, cell);
        char b[1500]; int n = sprintf(b, "Q first=%ld space=%ld e=%ld depth=%ld sub=", t_firstCp, t_spaceCp, e, depth);
        for (int o = 0; o < 0x60; o += 4) n += sprintf(b + n, "%ld ", *(LONG*)(sub + o));
        n += sprintf(b + n, " cell="); for (int o = 0; o < 0x40; o += 4) n += sprintf(b + n, "%ld ", *(LONG*)(cell + o));
        if (a14) {
            LONG* f = (LONG*)(a14 + 0x30); LONG* l = (LONG*)(a14 + 0x34);
            n += sprintf(b + n, " fmt first=%ld left=%ld", *f, *l);
            LONG u = *(LONG*)(cell + 8), sum = *f + *l;
            if (u > *l / 3 && u < *l * 3) { *l = u; *f = sum - u; n += sprintf(b + n, " WROTE"); }
        }
        b[n++] = '\n'; b[n] = 0; Log(b);
        t_spaceCp = -2;
    } __except (1) { Log("Q exception\n"); }
}
#endif

// Called by the add-in. Returns 1 when the hooks are installed (Word build recognised), else 0.
__declspec(dllexport) int WINAPI HangWinConfigure(int enabled) { InterlockedExchange(&g_enabled, enabled ? 1 : 0); return g_apl != NULL; }
// Diagnostics: 0 lines seen, 1 lines flagged full width, 2 lines in window paragraphs.
__declspec(dllexport) int WINAPI HangWinCount(int what) { return what == 1 ? g_flagged : what == 2 ? g_window : g_calls; }

// ---- install -------------------------------------------------------------------------------------------------------
typedef struct { DWORD rva; BYTE len; BYTE bytes[20]; void* hook; void** orig; BYTE* target; BYTE* tramp; } HOOKDEF;
static HOOKDEF g_defs[] = {
    { 0x19f7e10, 16, { 0x48,0x89,0x5c,0x24,0x10, 0x55, 0x56, 0x57, 0x41,0x54, 0x41,0x55, 0x41,0x56, 0x41,0x57 },
      (void*)HookApl, (void**)&g_apl },                                                     // ApplyPapToLine
    { 0x00510a8, 16, { 0x48,0x89,0x5c,0x24,0x10, 0x55, 0x56, 0x57, 0x41,0x54, 0x41,0x55, 0x41,0x56, 0x41,0x57 },
      (void*)HookAplLeg, (void**)&g_aplLeg },                                               // ApplyPapToLineLegacy
#ifdef HANGWIN_RESEARCH
    { 0x006c120, 15, { 0x48,0x8b,0xc4, 0x55, 0x53, 0x56, 0x57, 0x41,0x54, 0x41,0x55, 0x41,0x56, 0x41,0x57 }, (void*)HookFlc, (void**)&g_flc },
    { 0x0055860, 15, { 0x40,0x53, 0x55, 0x56, 0x57, 0x48,0x83,0xec,0x68, 0x49,0x8b,0xf1, 0x49,0x8b,0xe8 }, (void*)HookFr, (void**)&g_fr },
#endif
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
