// hangwin.c (in WordPatches32/64.dll) - clean "window" (hanging indent under the first word) for KleiKodesh DocDesign.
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
// The marker is read in exact twips from Word's paragraph client (left indent, first-line indent).
// All hooked functions are found by their bytes (Native\hook32.h, Native\hook64.h), and Word's own helpers and field
// offsets are read from inside them. Word LTSC 2024 (16.0.17932) has a second set of bytes and offsets (names ending
// 32v2024 / 64v2024, Install2024). Older builds are rows of a table (BUILD kBuilds, InstallBuild); Word 2013 works another way
// (Install2013). On any other build nothing is patched (all or none).
#include <windows.h>
#include <tlhelp32.h>

typedef UINT_PTR Q;
static volatile LONG g_enabled = 1, g_ready;           // g_ready: every hook is in
static void InstallAny(void);
static volatile LONG g_calls, g_flagged, g_window, g_measured, g_applied;
#ifdef _M_IX86
#include "../../Native/hook32.h"
#pragma comment(linker, "/EXPORT:HangWinConfigure=_HangWinConfigure@4")
#pragma comment(linker, "/EXPORT:HangWinCount=_HangWinCount@4")
#pragma comment(linker, "/EXPORT:HangWinRemote=_HangWinRemote@4")
// 32-bit Word: __fastcall (ecx, edx, rest on the stack), LserrFetchRun __stdcall. Stack arguments are 4 bytes each.
typedef void (__fastcall *PFN_APL)(Q,Q,Q,Q,Q,Q,Q);
typedef void (__fastcall *PFN_APLLEG)(Q,Q,Q,Q,Q,Q,Q,Q,Q);
typedef LONG (__fastcall *PFN_FP)(Q,Q,Q,Q,Q,Q,Q);
typedef LONG (__fastcall *PFN_FPLEG)(Q,Q,Q,Q,Q);
typedef LONG (__stdcall *PFN_FR)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);  // span = two arguments; a6 = cp, a11 = LSFETCHRESULT*
typedef void (__fastcall *PFN_FLC)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);   // a16 = ILsFormatter*, a18 = out
typedef LONG (__fastcall *PFN_QRY)(Q, LONG, int, DWORD, void*, LONG*, void*);
typedef void (__fastcall *PFN_DOD)(Q);
// Word 2024: ApplyPapToLine has 8 arguments, LserrFetchRun 10 (a6 = cp, a10 = LSFETCHRESULT*).
typedef void (__fastcall *PFN_APL32V2024)(Q,Q,Q,Q,Q,Q,Q,Q);
typedef void (__fastcall *PFN_IND32V2024)(Q,Q,LONG,LONG,Q,Q,Q);  // indents into the lspap (paraclient, durCol, left, first, right, _, lspap*)
typedef LONG (__stdcall *PFN_FR32V2024)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);
static PFN_APL32V2024 g_apl2024; static PFN_IND32V2024 g_ind2024; static PFN_FR32V2024 g_fr2024;
#define WORDCALL __fastcall
#else
#include "../../Native/hook64.h"
typedef void (*PFN_APL)(Q,Q,Q,Q,Q,Q,Q);                 // ApplyPapToLine(FLILS*, GRFLO, lslinerestr*, long cp, ...)
typedef void (*PFN_APLLEG)(Q,Q,Q,Q,Q,Q,Q,Q,Q);          // ApplyPapToLineLegacy(FLILS*, GRFLO, lslinerestr*, long cp, ...)
typedef LONG (*PFN_FP)(Q,Q,Q,Q,Q,Q,Q);                  // LserrFetchPap(paraclient, FIGU&, long, long, CPOS& (cp at +0), CSO&, lspap*)
typedef LONG (*PFN_FPLEG)(Q,Q,Q,Q,Q);                   // LserrFetchPapLegacy(paraclient, FIGU&, long cp, long, lspap*)
typedef LONG (*PFN_FR)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);            // LserrFetchRun(ols*, paraclient*, recreate*, span, long cp, ..., LSFETCHRESULT*)
typedef void (*PFN_FLC)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q); // FormatLineCore(..., arg14 = ILsFormatter*, arg16 = TCntPtr<FLILS const>* out)
typedef LONG (*PFN_QRY)(Q, LONG, int, DWORD, void*, LONG*, void*);   // LserrQueryLineCpPpointCore(FLILS*, cp, 1, depth, sub*, &depth, lscell*)
typedef void (*PFN_DOD)(Q);                            // DOD::~DOD(this)
// Word 2024: ApplyPapToLine has 8 arguments, LserrFetchRun 9 (a5 = cp, a9 = LSFETCHRESULT*).
typedef void (*PFN_APL64V2024)(Q,Q,Q,Q,Q,Q,Q,Q);
typedef void (*PFN_IND64V2024)(Q,Q,LONG,LONG,Q,Q,Q);    // indents into the lspap (paraclient, durCol, left, first, right, _, lspap*)
typedef LONG (*PFN_FR64V2024)(Q,Q,Q,Q,Q,Q,Q,Q,Q);
static PFN_APL64V2024 g_apl2024; static PFN_IND64V2024 g_ind2024; static PFN_FR64V2024 g_fr2024;
#define WORDCALL
#endif
static PFN_APL g_apl; static PFN_APLLEG g_aplLeg; static PFN_FP g_fp; static PFN_FPLEG g_fpLeg; static PFN_FR g_fr; static PFN_FLC g_flc;
static PFN_QRY g_query; static PFN_DOD g_dod;

#define FIRSTLINE_BIT 0x80
#define KMAX 3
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
static int Home(Q doc, LONG firstCp, int cap) { unsigned long long h = (unsigned long long)(doc ^ (doc >> 17)) * 0x9E3779B97F4A7C15ull ^ (unsigned)firstCp * 0x85EBCA6Bu; return (int)((h ^ (h >> 29)) & (unsigned)(cap - 1)); }

// ---- Word's structures ----
// ParaClientOf: paraclient of a FLILS. LineCpMin: first cp of a FLILS. DocOf: DOD* of a paraclient. ParaFirstCp: the
// paragraph's first-line cp, as ApplyPapToLine gets it (Am::FUseParaClientExtraProp ? extraprop : deprecated).
// PapOf: the ILsFormatter's own lspap copy.
// Older builds: one row each. They have a single paraclient, without extra properties.
typedef struct { const char* sig; int len; } FN;        // a hooked function: its bytes, how many of them the hook replaces
typedef struct {
    int rows;                                           // which Word (WordRows, hook32.h / hook64.h)
    FN apl, aplLeg, fp, ind, fr, flc, dod;              // no aplLeg: the only ApplyPapToLine has 8 arguments, as in Word 2024
    const char *query, *plspc, *cpMin, *cpTemp;         // functions we call, or read an offset from
    const char* leftOf;                                 // Word's "address of the left indent" (the paraclient keeps two sets), or NULL: pcLeft
    const char *inApl, *inFlag, *inInd, *inFr, *inFlc;  // must stand inside apl (DOD*, indents; RESTR_FLAGS), ind (lspap), fr (kind), flc (getPap)
    int cpMinOff, restrFlags, papFirst, pcDod, pcLeft, getPap;
    // LTSC 2021, 2019 and 2016 MSI only. No fp: LserrFetchPap takes the indents from elsewhere, W goes in at ind alone, as in Word 2024.
    const char* inCp;                                   // must stand inside apl, when inApl does not cover pcPlc and pcCp
    int pcPlc, pcCp;                                    // no cpTemp: the first-line cp is read here (CpFirstInline)
    int flPc;                                           // no plspc: the paraclient in the FLILS. That Word has one FLILS (vfli) and returns none
    BOOL apl9, kindFirst;                               // the only ApplyPapToLine has 9 arguments; LSFETCHRESULT as in Word 2024
    BOOL msi16;                                         // Word 2016 MSI: LserrFetchRun has one argument less; 32-bit: all __stdcall (HookApl16 ...)
} BUILD;
static const BUILD* g_build;                            // the row of this Word, NULL = 365 (GEN) or 2024
typedef BOOLEAN (*PFN_FUSE)(void);
// CpFirstLineTemp, compiled into ApplyPapToLine: pcCp, plus the cp of a list entry { list*, cp, index }. A negative index counts from
// the end; from list[gap] on the cps are shifted by the LONG behind it.
static LONG CpFirstInline(Q pc) {
    LONG cp = *(LONG*)(pc + g_build->pcCp); BYTE* e = g_build->pcPlc ? *(BYTE**)(pc + g_build->pcPlc) : NULL;   // 2016: no list
    if (!e) return cp;
    BYTE *list = *(BYTE**)e, *gap = list + (sizeof(Q) == 8 ? 0x30 : 0x20); LONG i = *(LONG*)(e + sizeof(Q) + 4);
    if (i < 0) i += *(LONG*)list;
    return cp + *(LONG*)(e + sizeof(Q)) + ((ULONG)i >= *(ULONG*)gap ? *(LONG*)(gap + 4) : 0);
}
#ifdef _M_IX86
typedef Q (__fastcall *PFN_OF)(Q); typedef LONG (__fastcall *PFN_CPOF)(Q);
static PFN_FUSE g_fUseExt; static PFN_OF g_plspc, g_getExt, g_pdod; static PFN_CPOF g_cpFirstExt, g_cpFirstDep;
static int g_pcLeft, g_pcDod, g_getPap;                 // paraclient: left indent, DOD*; vtable offset of the formatter's lspap getter
static int g_2024;                                      // 1 = Word 2024; it keeps both paraclients and FUseParaClientExtraProp chooses
static int g_pcLeftDep;                                 // Word 2024: left indent of the paraclient without extra properties
static PFN_OF g_leftOf;
static int PcLeft(void) {
    if (g_build) return g_leftOf ? (int)g_leftOf(0) : g_build->pcLeft;     // it only adds the offset to its argument
    return g_2024 && !g_fUseExt() ? g_pcLeftDep : g_pcLeft;
}
#define PC_LEFT PcLeft()
#define PC_FIRST (PcLeft() + 4)
#define FLILS_CPMIN (g_build ? g_build->cpMinOff : g_2024 ? 0x3a0 : 0x1a4)
#define RESTR_FLAGS (g_build ? g_build->restrFlags : g_2024 ? 0x28 : 0x20)   // lslinerestr: the flags with FIRSTLINE_BIT
#define EXT_DOD 0xb8                                    // 20625: DOD* in the paraclient's extra properties
#define PAP_FIRST (g_build ? g_build->papFirst : g_2024 ? 0x18 : 0x1c)
#define PAP_LEFT (PAP_FIRST + 4)
#define FR_CCH 4                                        // LSFETCHRESULT: text, cch
#define FR_KIND 0x40                                    //   kind (older builds): 2 = text
static Q ParaClientOf(Q flils) { return g_build && g_build->flPc ? *(Q*)(flils + g_build->flPc) : g_plspc(flils); }
static LONG LineCpMin(Q flils) { return *(LONG*)(flils + FLILS_CPMIN); }
static Q DocOf(Q pc) {
    Q d = 0;
    if (g_build) { __try { d = *(Q*)(pc + g_build->pcDod); } __except (EXCEPTION_EXECUTE_HANDLER) { d = 0; } return d; }
    if (g_2024) { __try { d = g_pdod(pc); } __except (EXCEPTION_EXECUTE_HANDLER) { d = 0; } return d; }
    __try { d = !g_fUseExt() ? *(Q*)(pc + g_pcDod) : g_pdod ? g_pdod((Q)&pc) : *(Q*)(g_getExt(pc) + EXT_DOD); } __except (EXCEPTION_EXECUTE_HANDLER) { d = 0; }
    return d;
}
static LONG ParaFirstCp(Q pc) {
    LONG cp = -1;
    if (g_2024 || g_build) { __try { cp = g_build && g_build->pcCp ? CpFirstInline(pc) : g_cpFirstDep(pc); } __except (EXCEPTION_EXECUTE_HANDLER) { cp = -1; } return cp; }
    __try { cp = !g_fUseExt() ? g_cpFirstDep(pc) : g_cpFirstExt(g_getExt ? g_getExt(pc) : (Q)&pc); } __except (EXCEPTION_EXECUTE_HANDLER) { cp = -1; }
    return cp;
}
static Q PapOf(Q formatter) {                           // asked as FormatLineCore asks it
    Q pap = 0; typedef LONG (__stdcall *PFN_GETPAP)(Q, Q*);
    (*(PFN_GETPAP*)(*(Q*)formatter + g_getPap))(formatter, &pap);
    return pap;
}
#else
typedef Q (*PFN_OF)(Q); typedef LONG (*PFN_CPOF)(Q);
static PFN_FUSE g_fUseExt; static PFN_OF g_plspc, g_getExt, g_pdod; static PFN_CPOF g_cpFirstExt, g_cpFirstDep;
static int g_pcLeft, g_pcDod, g_getPap;                 // paraclient: left indent, DOD*; vtable offset of the formatter's lspap getter
static int g_2024;                                      // 1 = Word 2024; it keeps both paraclients and FUseParaClientExtraProp chooses
static int g_pcLeftDep;                                 // Word 2024: left indent of the paraclient without extra properties
static PFN_OF g_leftOf;
static int PcLeft(void) {
    if (g_build) return g_leftOf ? (int)g_leftOf(0) : g_build->pcLeft;     // it only adds the offset to its argument
    return g_2024 && !g_fUseExt() ? g_pcLeftDep : g_pcLeft;
}
#define PC_LEFT PcLeft()                                // paragraph left indent, twips
#define PC_FIRST (PcLeft() + 4)                         // paragraph first-line indent, twips
#define FLILS_CPMIN (g_build ? g_build->cpMinOff : g_2024 ? 0x40c : 0x1c4)
#define RESTR_FLAGS (g_build ? g_build->restrFlags : g_2024 ? 0x28 : 0x20)   // lslinerestr: the flags with FIRSTLINE_BIT
#define EXT_DOD 0xf0                                    // 20625: DOD* in the paraclient's extra properties
#define PAP_FIRST (g_build ? g_build->papFirst : g_2024 ? 0x1c : 0x20)   // lspap: first-line indent
#define PAP_LEFT (PAP_FIRST + 4)                        //   left indent (page units)
#define FR_CCH 8                                        // LSFETCHRESULT: text, cch
#define FR_KIND 0x50                                    //   kind (older builds): 2 = text
static Q ParaClientOf(Q flils) { return g_build && g_build->flPc ? *(Q*)(flils + g_build->flPc) : g_plspc(flils); }
static LONG LineCpMin(Q flils) { return *(LONG*)(flils + FLILS_CPMIN); }
static Q DocOf(Q pc) {
    Q d = 0;
    if (g_build) { __try { d = *(Q*)(pc + g_build->pcDod); } __except (EXCEPTION_EXECUTE_HANDLER) { d = 0; } return d; }
    if (g_2024) { __try { d = g_pdod(pc); } __except (EXCEPTION_EXECUTE_HANDLER) { d = 0; } return d; }
    __try { d = !g_fUseExt() ? *(Q*)(pc + g_pcDod) : g_pdod ? g_pdod((Q)&pc) : *(Q*)(g_getExt(pc) + EXT_DOD); } __except (EXCEPTION_EXECUTE_HANDLER) { d = 0; }
    return d;
}
static LONG ParaFirstCp(Q pc) {
    LONG cp = -1;
    if (g_2024 || g_build) { __try { cp = g_build && g_build->pcCp ? CpFirstInline(pc) : g_cpFirstDep(pc); } __except (EXCEPTION_EXECUTE_HANDLER) { cp = -1; } return cp; }
    __try { cp = !g_fUseExt() ? g_cpFirstDep(pc) : g_cpFirstExt(g_getExt ? g_getExt(pc) : (Q)&pc); } __except (EXCEPTION_EXECUTE_HANDLER) { cp = -1; }
    return cp;
}
static Q PapOf(Q formatter) {                           // asked as FormatLineCore asks it
    Q pap = 0; typedef LONG (*PFN_GETPAP)(Q, Q*);
    (*(PFN_GETPAP*)(*(Q*)formatter + g_getPap))(formatter, &pap);
    return pap;
}
#endif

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
static __declspec(thread) Q t_flils;                    // and its FLILS

static void AfterLine(Q flils, Q restr, LONG cp) {
    InterlockedIncrement(&g_calls);
    if (!restr || !flils || !g_enabled || !g_ready) return;
    LONG left, first; Q pc;
    __try {
        pc = ParaClientOf(flils); if (!pc) return;
        left = *(LONG*)(pc + PC_LEFT); first = *(LONG*)(pc + PC_FIRST);
    } __except (EXCEPTION_EXECUTE_HANDLER) { return; }
    int k = HangWinWindowOf(left, first);
    if (!k) return;
    InterlockedIncrement(&g_window);
    Q doc = DocOf(pc); LONG paraCp = ParaFirstCp(pc);
    if (!doc || paraCp < 0 || cp < paraCp) return;
    DWORD* flags = (DWORD*)(restr + RESTR_FLAGS);
    int flag = 0;
    AcquireSRWLockExclusive(&g_lock);
    int i = Find(doc, paraCp);
    if (i < 0) i = Insert(doc, paraCp, k);
    if (i < 0) { ReleaseSRWLockExclusive(&g_lock); return; }
    if (g_para[i].k != k) { g_para[i].k = k; g_para[i].n = 0; }
    if (cp == paraCp) { t_firstCp = cp; t_spaceCp = -1; t_flils = flils; g_para[i].n = 0; }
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
static void WORDCALL HookDod(Q self) { Forget(self); g_dod(self); }

// Before Word builds the lspap: put the measured W into the paraclient's twips (sum, i.e. k, unchanged).
static void ApplyW(Q pc, LONG paraCp) {
    if (!pc || paraCp < 0 || !g_enabled || !g_ready) return;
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
static void WORDCALL HookApl(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7) { g_apl(a1, a2, a3, a4, a5, a6, a7); AfterLine(a1, a3, (LONG)a4); }
static void WORDCALL HookAplLeg(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9) {
    g_aplLeg(a1, a2, a3, a4, a5, a6, a7, a8, a9); AfterLine(a1, a3, (LONG)a4);
}
static LONG WORDCALL HookFp(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7) {
    LONG cp = -1; __try { if (a5) cp = *(LONG*)a5; } __except (EXCEPTION_EXECUTE_HANDLER) {}
    ApplyW(a1, cp);
    return g_fp(a1, a2, a3, a4, a5, a6, a7);
}
static LONG WORDCALL HookFpLeg(Q a1, Q a2, Q a3, Q a4, Q a5) { if (a1) ApplyW(a1, ParaFirstCp(a1)); return g_fpLeg(a1, a2, a3, a4, a5); }

// Text of line 1 of a window paragraph: note the cp of its first space.
static void AfterRun(LONG e, LONG cp, Q result) {
    if (e || t_firstCp < 0 || t_spaceCp != -1 || !result) return;
    __try {
        const WCHAR* w = *(const WCHAR**)result; LONG n = *(LONG*)(result + FR_CCH);
        if (w && cp >= t_firstCp)
            for (LONG i = 0; i < n && i < 4096; i++) if (w[i] == 0x20) { t_spaceCp = cp + i; break; }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
#ifdef _M_IX86
static LONG __stdcall HookFr(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11) {
    LONG e = g_fr(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11); AfterRun(e, (LONG)a6, a11); return e;
}
// Word 2024: the kind comes first in LSFETCHRESULT (5 = text), then text and cch as above. Older builds: the kind is last.
static LONG __stdcall HookFr32v2024(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10) {
    LONG e = g_fr2024(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10);
    if (g_build && !g_build->kindFirst) { if (!e && a10 && *(BYTE*)(a10 + FR_KIND) == 2) AfterRun(e, (LONG)a6, a10); }
    else if (!e && a10 && *(LONG*)a10 == 5) AfterRun(e, (LONG)a6, a10 + 4);
    return e;
}
static void __fastcall HookApl32v2024(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8) {
    g_apl2024(a1, a2, a3, a4, a5, a6, a7, a8); AfterLine(a1, a3, (LONG)a4);
}
// Word 2024 and older builds: LserrFetchPap itself writes the paragraph's stored indents into the paraclient, so W put there before it is
// lost. Its last step hands them to this function, which writes them into the lspap: W goes in here, into both.
static void __fastcall HookInd32v2024(Q pc, Q durCol, LONG left, LONG first, Q right, Q a6, Q pap) {
    if (pc && g_enabled && g_ready && HangWinWindowOf(left, first)) {
        __try {
            LONG* l = (LONG*)(pc + PC_LEFT); LONG* f = (LONG*)(pc + PC_FIRST);
            if (*l == left && *f == first) { ApplyW(pc, ParaFirstCp(pc)); left = *l; first = *f; }
        } __except (EXCEPTION_EXECUTE_HANDLER) {}
    }
    g_ind2024(pc, durCol, left, first, right, a6, pap);
}
#else
static LONG HookFr(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10) {
    LONG e = g_fr(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10); AfterRun(e, (LONG)a5, a10); return e;
}
// Word 2024: the kind comes first in LSFETCHRESULT (5 = text), then text and cch as above. Older builds: the kind is last.
static LONG HookFr64v2024(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9) {
    LONG e = g_fr2024(a1, a2, a3, a4, a5, a6, a7, a8, a9);
    if (g_build && !g_build->kindFirst) { if (!e && a9 && *(BYTE*)(a9 + FR_KIND) == 2) AfterRun(e, (LONG)a5, a9); }
    else if (!e && a9 && *(LONG*)a9 == 5) AfterRun(e, (LONG)a5, a9 + 8);
    return e;
}
static void HookApl64v2024(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8) {
    g_apl2024(a1, a2, a3, a4, a5, a6, a7, a8); AfterLine(a1, a3, (LONG)a4);
}
// Word 2024 and older builds: LserrFetchPap itself writes the paragraph's stored indents into the paraclient, so W put there before it is
// lost. Its last step hands them to this function, which writes them into the lspap: W goes in here, into both.
static void HookInd64v2024(Q pc, Q durCol, LONG left, LONG first, Q right, Q a6, Q pap) {
    if (pc && g_enabled && g_ready && HangWinWindowOf(left, first)) {
        __try {
            LONG* l = (LONG*)(pc + PC_LEFT); LONG* f = (LONG*)(pc + PC_FIRST);
            if (*l == left && *f == first) { ApplyW(pc, ParaFirstCp(pc)); left = *l; first = *f; }
        } __except (EXCEPTION_EXECUTE_HANDLER) {}
    }
    g_ind2024(pc, durCol, left, first, right, a6, pap);
}
#endif
// Line built: if it is line 1 of a window paragraph (page units), measure W = position of the cp after the first space.
static void AfterFormat(Q formatter, Q out) {
    if (t_spaceCp < 0 || !out || !g_enabled || !g_ready) return;
    LONG firstCp = t_firstCp, spaceCp = t_spaceCp;
    __try {
        Q flils = *(Q*)out; if (!flils) return;
        LOGF("F first=%ld space=%ld cpmin=%ld\n", firstCp, spaceCp, LineCpMin(flils));
        if (LineCpMin(flils) != firstCp) return;
        t_spaceCp = -2;                                                 // once per line 1
        Q pc = ParaClientOf(flils); if (!pc) return;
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
            Q pap = formatter ? PapOf(formatter) : 0;
            if (pap) {
                LONG* ff = (LONG*)(pap + PAP_FIRST); LONG* fl = (LONG*)(pap + PAP_LEFT);
                LONG sum = *ff + *fl, want = (LONG)((w + 2 * k) * PAGE_UNITS_PER_TWIP + 0.5);
                if (*fl > 5000 && (*fl > (LONG)(left * PAGE_UNITS_PER_TWIP) - 1000 && *fl < (LONG)(left * PAGE_UNITS_PER_TWIP) + 1000)) { *fl = want; *ff = sum - want; }
            }
            InterlockedIncrement(&g_applied);
        }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
#ifdef _M_IX86
static void __fastcall HookFlc(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15, Q a16, Q a17, Q a18) {
    g_flc(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18); if (g_build && g_build->flPc) AfterFormat(a17, (Q)&t_flils); else AfterFormat(a16, a18);
}
#else
static void HookFlc(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15, Q a16) {
    g_flc(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16); if (g_build && g_build->flPc) AfterFormat(a15, (Q)&t_flils); else AfterFormat(a14, a16);
}
#endif

// Word 2016 MSI and Word 2013: 32-bit all __stdcall. LserrFetchRun: a5 (32-bit) / a4 (64-bit) = cp, last = LSFETCHRESULT*, the kind first: 5 = text
// (2013: 0), then text and cch as above.
#ifdef _M_IX86
#define STD13 __stdcall
typedef LONG (__stdcall *PFN_FR16)(Q,Q,Q,Q,Q,Q,Q,Q,Q); typedef void (__stdcall *PFN_APL16)(Q,Q,Q,Q,Q,Q,Q,Q);
typedef void (__stdcall *PFN_IND16)(Q,Q,LONG,LONG,Q,Q,Q); typedef void (__stdcall *PFN_FLC16)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);
#else
#define STD13
typedef LONG (*PFN_FR16)(Q,Q,Q,Q,Q,Q,Q,Q);
#endif
typedef LONG (STD13 *PFN_QRY13)(Q, LONG, int, DWORD, void*, LONG*, void*);
static PFN_QRY13 g_query13; static PFN_FR16 g_fr16;
#ifdef _M_IX86
static PFN_APL16 g_apl16; static PFN_IND16 g_ind16; static PFN_FLC16 g_flc16;
static LONG __stdcall HookFr16(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9) {
    LONG e = g_fr16(a1, a2, a3, a4, a5, a6, a7, a8, a9); if (!e && a9 && *(LONG*)a9 == 5) AfterRun(e, (LONG)a5, a9 + 4); return e;
}
static void __stdcall HookApl16(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8) { g_apl16(a1, a2, a3, a4, a5, a6, a7, a8); AfterLine(a1, a3, (LONG)a4); }
static void __fastcall Ind16(Q pc, Q durCol, LONG left, LONG first, Q right, Q a6, Q pap) { g_ind16(pc, durCol, left, first, right, a6, pap); }
static void __stdcall HookInd16(Q pc, Q durCol, LONG left, LONG first, Q right, Q a6, Q pap) { HookInd32v2024(pc, durCol, left, first, right, a6, pap); }
static void __stdcall HookFlc16(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15, Q a16, Q a17, Q a18) {
    g_flc16(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17, a18); AfterFormat(a17, (Q)&t_flils);
}
static LONG __fastcall Query16(Q flils, LONG cp, int one, DWORD max, void* sub, LONG* depth, void* cell) { return g_query13(flils, cp, one, max, sub, depth, cell); }
#else
static LONG HookFr16(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8) {
    LONG e = g_fr16(a1, a2, a3, a4, a5, a6, a7, a8); if (!e && a8 && *(LONG*)a8 == 5) AfterRun(e, (LONG)a4, a8 + 8); return e;
}
#endif

// Called by the add-in. Returns 1 when the hooks are installed (Word build recognised), else 0.
__declspec(dllexport) int WINAPI HangWinConfigure(int enabled) {
    static volatile LONG tried; if (!InterlockedExchange(&tried, 1)) InstallAny();     // the first call hooks Word
    InterlockedExchange(&g_enabled, enabled ? 1 : 0); return g_ready;
}
// Diagnostics: 0 lines seen, 1 flagged full width, 2 lines in window paragraphs, 3 W measured, 4 W applied, 5 entries in the table, 6 table slots.
__declspec(dllexport) int WINAPI HangWinCount(int what) {
    switch (what) { case 1: return g_flagged; case 2: return g_window; case 3: return g_measured; case 4: return g_applied; case 5: return g_count; case 6: return g_cap; default: return g_calls; }
}

// For tests from outside (one argument): 0 / 1 = HangWinConfigure; 100 + n = HangWinCount(n).
__declspec(dllexport) DWORD WINAPI HangWinRemote(LPVOID p) { int a = (int)(INT_PTR)p; return (DWORD)(a >= 100 ? HangWinCount(a - 100) : HangWinConfigure(a)); }

// ---- install -------------------------------------------------------------------------------------------------------
#ifdef _M_IX86
// Signatures and what is read through them: checked against the 32-bit builds 16.0.20625, 20729 and 20827
// (MsWordPatch\FINDINGS.md, case 6). One FLILS and one lspap layout for all; the paraclient of 20625 differs, told by its flag byte.
static const char kAplOld[] = "55 8b ec 83 ec ?? 8b 45 ?? 53 8b 5d ?? 56 57 89 55 ?? 8b f9 89 45 ?? e8 ?? ?? ?? ?? 8b f0 80 be d1 00 00 00 00 0f 84";
static const char kAplNew[] = "55 8b ec 83 ec ?? 8b 45 ?? 53 8b 5d ?? 56 57 89 55 ?? 8b f9 89 45 ?? e8 ?? ?? ?? ?? 8b f0 80 be d5 00 00 00 00 0f 84";
static const char kAplLeg[] = "55 8b ec 83 ec ?? 8b 45 18 53 8b 5d 08 56 57 ff 35 ?? ?? ?? ?? 89 45 ?? 8b f9 8b 45 1c";
static const char kFpLeg[] = "55 8b ec 51 56 8b f1 89 55 fc 80 be ?? 00 00 00 00 75 10 8b 55 08 e8 ?? ?? ?? ?? 85 c0 0f 85 ?? ?? ?? ?? 53 57 "
    "c7 05 ?? ?? ?? ?? 00 00 00 00 e8 ?? ?? ?? ?? 8b 7d 10 8b 5d 0c 84 c0 75 03 89 5f 18 e8 ?? ?? ?? ??";   // ends with call FUseParaClientExtraProp
static const char kFpOld[] = "55 8b ec 51 53 56 8b 35 ?? ?? ?? ?? 57 8b f9 89 55 fc 80 bf d1 00 00 00 00 74 67 e8";
static const char kFpNew[] = "55 8b ec 51 51 53 56 8b f1 89 55 f8 57 8b 3d ?? ?? ?? ?? 80 be d5 00 00 00 00 74 5f e8";
static const char kFr[] = "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 56 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
    "b9 ?? ?? ?? ?? e8 ?? ?? ?? ?? 8b 75 0c 84 c0 74 0c 8b ce e8";
static const char kFlc[] = "53 8b dc 83 ec 08 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 "
    "81 ec 30 03 00 00 a1 ?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 89 8d ?? ?? ff ff 8b 43 3c f3 0f 7e 43 10";
static const char kDod[] = "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
    "8b f9 c7 07 ?? ?? ?? ?? 80 3d ?? ?? ?? ?? 00 74 07 83 8f 44 02 00 00 18";
static const char kQuery[] = "55 8b ec 83 ec 78 a1 ?? ?? ?? ?? 33 c5 89 45 f8 8b 45 10 53 56 8b da 89 45 ?? 8b 45 14 8b f1 57 8b 7d 18";
static const char kCpMin[] = "f6 86 c0 01 00 00 01 74 08 8b 86 a4 01 00 00 5e c3";                    // end of FLILS::CpMin: FLILS_CPMIN
// inside ApplyPapToLineLegacy: the line's cp is compared with CpFirstLineTemp
static const char kCpOld[] = "8b ce 84 c0 74 0e e8 ?? ?? ?? ?? 8b c8 e8 ?? ?? ?? ?? eb 05 e8 ?? ?? ?? ?? 33 c9 ba 08 00 00 00";
static const char kCpNew[] = "8d 4d ?? 89 75 ?? e8 ?? ?? ?? ?? eb 07 8b ce e8 ?? ?? ?? ?? 33 c9 ba 08 00 00 00";
static const char kLeftOld[] = "8b 86 40 01 00 00", kLeftNew[] = "8b 86 84 01 00 00";                 //   and the indents are read
// inside LserrFetchPapLegacy: the paragraph's DOD*
static const char kDodOld[] = "8b ce e8 ?? ?? ?? ?? 8b 88 b8 00 00 00 eb 06 8b 8e f0 01 00 00";
static const char kDodNew[] = "8d 4d 0c 89 75 0c e8 ?? ?? ?? ?? eb 06 8b 86 34 02 00 00";
static const char kGetPap[] = "83 c4 0c 8b 07 51 57 ff 50 ??";                                       // inside FormatLineCore

static const char kPlspc[] = "8b cf 89 45 ?? e8 ?? ?? ?? ??";          // inside ApplyPapToLineLegacy: FLILS::Plsparaclient
static const char kFuse[] = "84 c0 75 03 89 5f 18 e8 ?? ?? ?? ??";     // inside LserrFetchPapLegacy: FUseParaClientExtraProp
// 20827
static const char kApl32v20827[] = "55 8b ec 83 ec ?? 8b 45 18 53 56 57 8b 7d 08 8b f1 89 55 ?? 89 75 ?? 89 7d ?? 89 45 ?? e8 ?? ?? ?? ?? 8b d8 80 bb d5 00 00 00 00 0f 84";
static const char kAplLeg32v20827[] = "55 8b ec 83 ec ?? 8b 45 18 53 56 57 ff 35 ?? ?? ?? ?? 8b 7d 08 8b f1 89 45 ?? 8b 45 1c 89 45 ?? 8b 45 20 89 55 ?? 89 75 ??";
static const char kFp32v20827[] = "55 8b ec 51 51 53 56 8b f1 89 55 f8 57 8b 3d ?? ?? ?? ?? 80 be d5 00 00 00 00 75 07 68 5c 14 1c 1e ff d7 e8";
static const char kFpLeg32v20827[] = "55 8b ec 51 51 57 8b f9 89 55 f8 80 bf d5 00 00 00 00 74 23 a0 ?? ?? ?? ?? c7 05 ?? ?? ?? ?? 00 00 00 00 56 8b 35 ?? ?? ?? ??";
static const char kFr32v20827[] = "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 56 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
    "e8 ?? ?? ?? ?? 8b 75 0c 84 c0 74 0d 8d 4d 0c 89 75 0c e8";
static const char kFlc32v20827[] = "53 8b dc 51 51 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 "
    "81 ec d0 03 00 00 a1 ?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 89 8d ?? ?? ff ff 8b 43 3c 8d 73 10";
static const char kDod32v20827[] = "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
    "8b f1 c7 06 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 84 c0 74 07 8b ce e8 ?? ?? ?? ?? 80 3d ?? ?? ?? ?? 00 74 07 83 8e 48 02 00 00 18";
static const char kQuery32v20827[] = "55 8b ec 81 ec 80 00 00 00 a1 ?? ?? ?? ?? 33 c5 89 45 f8 8b 45 14 53 8b 5d 10 56 57 8b 7d 18 8b f1 89 55 ?? 89 5d ?? 89 45 ??";
static const char kPlspc32v20827[] = "8b ce 89 45 ?? e8 ?? ?? ?? ?? 8b d8 e8 ?? ?? ?? ?? 84 c0";
static const char kCp32v20827[] = "8d 4d ?? 89 5d ?? e8 ?? ?? ?? ?? eb 07 8b cb e8 ?? ?? ?? ?? 33 c9 39 45 ??";
static const char kLeft32v20827[] = "8b 83 84 01 00 00 89 45 ?? 89 45 ?? e8 ?? ?? ?? ?? 8b 83 88 01 00 00";
static const char kDodOf32v20827[] = "8d 4d ?? 89 5d ?? e8 ?? ?? ?? ?? eb 06 8b 83 34 02 00 00";
static const char kGetPap32v20827[] = "83 c4 0c 8b 01 52 51 ff 50 30", kFlag32v20827[] = "81 4f 20 80 00 00 00";

// The generations of 365 (Install): what to look for, and where Word's helpers and offsets are read from.
enum { IN_APLLEG, IN_FPLEG, IN_FLC };                    // the function a SPOT is in
typedef struct { int in; const char* sig; } SPOT;
typedef struct {
    const char *apl, *aplLeg, *fp, *fpLeg, *fr, *flc, *dod, *query;
    int len[7];                                          // of the first seven: how much a hook replaces (Hook32 / Hook64)
    SPOT plspc; int plspcAt;                             // the call of FLILS::Plsparaclient
    SPOT fuse; int fuseAt;                               // the call of FUseParaClientExtraProp
    SPOT cp; int getExtAt, extAt, depAt;                 // the line's cp is compared with CpFirstLineTemp: its calls (getExtAt 0 = none)
    SPOT left;                                           // the left indent is read (offset in the paraclient at byte 2)
    SPOT pdod; int pdodAt, pcDod;                        // the paragraph's DOD* (pdodAt 0 = read from the extra properties at EXT_DOD)
    SPOT getPap; int getPapAt;                           // the formatter's lspap getter: its offset in the vtable, one byte
    SPOT flag;                                           // RESTR_FLAGS |= FIRSTLINE_BIT (NULL = not checked)
} GEN;
static const GEN kGen[] = {
    { kAplNew, kAplLeg, kFpNew, kFpLeg, kFr, kFlc, kDod, kQuery, { 6, 6, 5, 5, 5, 6, 5 }, { IN_APLLEG, kPlspc }, 5, { IN_FPLEG, kFuse }, 7,                    // 20729
      { IN_APLLEG, kCpNew }, 0, 6, 15, { IN_APLLEG, kLeftNew }, { IN_FPLEG, kDodNew }, 6, 0x234, { IN_FLC, kGetPap }, 9, { 0, NULL } },
    { kAplOld, kAplLeg, kFpOld, kFpLeg, kFr, kFlc, kDod, kQuery, { 6, 6, 5, 5, 5, 6, 5 }, { IN_APLLEG, kPlspc }, 5, { IN_FPLEG, kFuse }, 7,                    // 20625
      { IN_APLLEG, kCpOld }, 6, 13, 20, { IN_APLLEG, kLeftOld }, { IN_FPLEG, kDodOld }, 0, 0x1f0, { IN_FLC, kGetPap }, 9, { 0, NULL } },
    { kApl32v20827, kAplLeg32v20827, kFp32v20827, kFpLeg32v20827, kFr32v20827, kFlc32v20827, kDod32v20827, kQuery32v20827, { 6, 6, 5, 5, 5, 5, 5 },          // 20827
      { IN_APLLEG, kPlspc32v20827 }, 5, { IN_APLLEG, kPlspc32v20827 }, 12, { IN_APLLEG, kCp32v20827 }, 0, 6, 15, { IN_APLLEG, kLeft32v20827 },
      { IN_APLLEG, kDodOf32v20827 }, 6, 0x234, { IN_FLC, kGetPap32v20827 }, 9, { IN_APLLEG, kFlag32v20827 } } };

static BYTE* FindIn(BYTE* f, int size, const char* sig) {   // first match in the first `size` bytes of a function
    if (f) for (int i = 0; i < size; i++) if (Matches32(f + i, sig)) return f + i;
    return NULL;
}
static void* CallAt(BYTE* p) { return p + 5 + *(INT32*)(p + 1); }

// Word LTSC 2024 (16.0.17932). ApplyPapToLine up to the calls that read the paragraph's DOD* and indents.
static const char kApl32v2024[] = "55 8b ec 83 ec 5c 53 56 57 ff 35 ?? ?? ?? ?? 89 55 d4 8b d9 ff 15 ?? ?? ?? ?? 8b cb 89 45 dc e8 ?? ?? ?? ?? 8b f0 "
    "8b ce 89 75 f8 e8 ?? ?? ?? ?? 8b 55 0c 8b ce 3b c2 0f 4f d0 8d 45 a8 50 89 55 cc e8 ?? ?? ?? ?? 8b f0 8d 7d bc a5 a5 a5 a5 "
    "8b 45 bc 8b 75 f8 8b ce c1 e8 0f 25 01 ff ff ff 89 45 e8 e8 ?? ?? ?? ?? 8b f8 8b ce 89 7d e4 e8 ?? ?? ?? ?? 8b ce 89 45 ec "
    "e8 ?? ?? ?? ?? 8b ce 89 45 f4 89 45 d8 e8 ?? ?? ?? ?? 8b ce 89 45 f0";
static const char kCpFirst32v2024[] = "e8 ?? ?? ?? ?? 33 c9 39 45 cc";       // there: max(cp, CpFirstBase) against CpFirstLineTemp
static const char kFlag32v2024[] = "f6 83 24 01 00 00 10 8b 75 08 74 07 81 4e 28 80 00 00 00";   // and RESTR_FLAGS |= FIRSTLINE_BIT
// what it calls: FLILS::Plsparaclient, the left / first indent, Pdod, CpFirstLineTemp. Each asks FUseParaClientExtraProp itself.
static const char kPlspc32v2024[] = "56 8b f1 f6 86 b8 03 00 00 01 75 0d 6a 66 68 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 8b 86 a8 03 00 00 5e c3";
static const char kLeft32v2024[] = "56 8b f1 e8 ?? ?? ?? ?? 84 c0 74 08 8b 86 44 01 00 00 5e c3 8b 46 44 5e c3";
static const char kFirst32v2024[] = "56 8b f1 e8 ?? ?? ?? ?? 84 c0 74 08 8b 86 48 01 00 00 5e c3 8b 46 48 5e c3";
static const char kPdod32v2024[] = "56 8b f1 e8 ?? ?? ?? ?? 84 c0 74 08 8b 86 78 01 00 00 5e c3 8b 46 70 5e c3";
static const char kCpTemp32v2024[] = "56 8b f1 e8 ?? ?? ?? ?? 84 c0 74 05 8b ce 5e eb ?? 8b 4e 7c 85 c9 74 0d e8 ?? ?? ?? ?? 03 86 b0 00 00 00 5e c3";
static const char kInd32v2024[] = "55 8b ec 83 ec 30 53 56 8b 75 14 8b c2 57 8b f9 89 75 ec 8b 4d 0c 8b d7 89 4d f0 8b c8 89 7d f8 e8 ?? ?? ?? ?? "
    "8b d8 8b cf 8d 45 d4 89 5d 14 50 e8";
static const char kPap32v2024[] = "8b cb e8 ?? ?? ?? ?? 8b 5d 18 8b 55 f8 8b 4d 0c 89 43 1c e8 ?? ?? ?? ?? 8b 55 f8 8b ce 89 43 18";   // PAP_LEFT, PAP_FIRST
static const char kFr32v2024[] = "55 8b ec 83 e4 f0 83 ec 58 a1 ?? ?? ?? ?? 33 c4 89 44 24 54 8b 45 0c 0f 57 c0 56 8b 75 24 57 8b 7d 08 89 44 24 34 "
    "8b 45 14 89 44 24 2c 8b 45 18 6a 2c 89 44 24 1c 8b 45 2c 6a 00 50";
static const char kFrText32v2024[] = "89 47 04 8b 44 24 14 c7 07 05 00 00 00 89 47 08";              // LSFETCHRESULT: 5, text, cch
static const char kFlc32v2024[] = "55 8b ec 83 e4 f0 81 ec 28 03 00 00 a1 ?? ?? ?? ?? 33 c4 89 84 24 24 03 00 00 56 57 89 54 24 20 89 4c 24 28 "
    "8b 45 3c f3 0f 7e 45 10 89 44 24 14 8b 45 18 89 84 24 18 01 00 00";
static const char kGetPap32v2024[] = "8b 4c 24 44 8d 54 24 3c 83 c4 0c 8b 01 52 51 ff 50 2c";
static const char kDod32v2024[] = "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 51 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
    "8b f9 c7 07 ?? ?? ?? ?? a0 ?? ?? ?? ?? 84 c0 79 0d b9 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 84 c0 74 07 8b cf e8 ?? ?? ?? ?? e8 ?? ?? ?? ?? "
    "57 8b c8 e8 ?? ?? ?? ?? 8d 8f 02 06 00 00";
static const char kQuery32v2024[] = "55 8b ec 83 e4 f8 83 ec 44 a1 ?? ?? ?? ?? 33 c4 89 44 24 40 80 3d ?? ?? ?? ?? 00 8b 45 10 53 8b 5d 18 56 57 8b f9 "
    "89 44 24 14 8b 45 14 89 54 24 10 89 7c 24 1c 89 44 24 0c 7d 0b";
static const char kCpMin32v2024[] = "56 8b f1 f6 86 b8 03 00 00 01 0f 84 ?? ?? ?? ?? 8b 86 a0 03 00 00 5e c3";   // FLILS::CpMin: FLILS_CPMIN

static BOOL Install2024(HMODULE w) {
    BYTE *apl = FindUnique32(w, kApl32v2024), *ind = FindUnique32(w, kInd32v2024), *fr = FindUnique32(w, kFr32v2024);
    BYTE *flc = FindUnique32(w, kFlc32v2024), *dod = FindUnique32(w, kDod32v2024), *query = FindUnique32(w, kQuery32v2024);
    if (!apl || !ind || !fr || !flc || !dod || !query || !FindUnique32(w, kCpMin32v2024)) return FALSE;
    BYTE* cp = FindIn(apl, 0x200, kCpFirst32v2024);
    if (!cp || !FindIn(apl, 0x200, kFlag32v2024) || !FindIn(ind, 0x300, kPap32v2024) || !FindIn(fr, 0x300, kFrText32v2024)
        || !FindIn(flc, 0x800, kGetPap32v2024)) return FALSE;
    BYTE *plspc = (BYTE*)CallAt(apl + 0x1f), *pdod = (BYTE*)CallAt(apl + 0x6e), *left = (BYTE*)CallAt(apl + 0x78), *first = (BYTE*)CallAt(apl + 0x85);
    BYTE* cpTemp = (BYTE*)CallAt(cp);
    if (!Matches32(plspc, kPlspc32v2024) || !Matches32(pdod, kPdod32v2024) || !Matches32(left, kLeft32v2024) || !Matches32(first, kFirst32v2024)
        || !Matches32(cpTemp, kCpTemp32v2024)) return FALSE;
    void* fuse = CallAt(left + 3);
    if (CallAt(first + 3) != fuse || CallAt(pdod + 3) != fuse || CallAt(cpTemp + 3) != fuse) return FALSE;
    g_plspc = (PFN_OF)plspc; g_pdod = (PFN_OF)pdod; g_cpFirstDep = (PFN_CPOF)cpTemp; g_fUseExt = (PFN_FUSE)fuse; g_query = (PFN_QRY)query;
    g_pcLeft = 0x144; g_pcLeftDep = 0x44; g_getPap = 0x2c; g_2024 = 1;
    // until g_ready every hook only passes through (as below)
    BOOL ok = Hook32(apl, 6, -1, (void*)HookApl32v2024, (void**)&g_apl2024) && Hook32(ind, 6, -1, (void*)HookInd32v2024, (void**)&g_ind2024)
        && Hook32(fr, 6, -1, (void*)HookFr32v2024, (void**)&g_fr2024) && Hook32(flc, 6, -1, (void*)HookFlc, (void**)&g_flc)
        && Hook32(dod, 5, -1, (void*)HookDod, (void**)&g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}

static BYTE* Spot(BYTE* const* f, SPOT s) {
    static const int size[] = { 0x400, 0x200, 0x1000 };
    return s.sig ? FindIn(f[s.in], size[s.in], s.sig) : NULL;
}
static BOOL Install(void) {
    HMODULE w = GetModuleHandleW(L"wwlib.dll");
    if (!w) return FALSE;
    const GEN* g = kGen; BYTE *apl = NULL, *fp = NULL;
    for (int i = 0; i < ARRAYSIZE(kGen) && !fp; i++) { g = &kGen[i]; apl = FindUnique32(w, g->apl); fp = apl ? FindUnique32(w, g->fp) : NULL; }
    if (!fp) return Install2024(w);                                                                  // not 365: Word 2024, or unknown
    BYTE *aplLeg = FindUnique32(w, g->aplLeg), *fpLeg = FindUnique32(w, g->fpLeg), *fr = FindUnique32(w, g->fr), *flc = FindUnique32(w, g->flc);
    BYTE *dod = FindUnique32(w, g->dod), *query = FindUnique32(w, g->query);
    if (!aplLeg || !fpLeg || !fr || !flc || !dod || !query || !FindUnique32(w, kCpMin)) return FALSE;
    BYTE* const f[] = { aplLeg, fpLeg, flc };
    BYTE *plspc = Spot(f, g->plspc), *fuse = Spot(f, g->fuse), *cp = Spot(f, g->cp), *left = Spot(f, g->left), *pdod = Spot(f, g->pdod);
    BYTE* getPap = Spot(f, g->getPap);
    if (!plspc || !fuse || !cp || !left || !pdod || !getPap || (g->flag.sig && !Spot(f, g->flag))) return FALSE;
    g_plspc = (PFN_OF)CallAt(plspc + g->plspcAt); g_fUseExt = (PFN_FUSE)CallAt(fuse + g->fuseAt); g_query = (PFN_QRY)query;
    g_getExt = g->getExtAt ? (PFN_OF)CallAt(cp + g->getExtAt) : NULL;
    g_cpFirstExt = (PFN_CPOF)CallAt(cp + g->extAt); g_cpFirstDep = (PFN_CPOF)CallAt(cp + g->depAt);
    g_pdod = g->pdodAt ? (PFN_OF)CallAt(pdod + g->pdodAt) : NULL; g_pcDod = g->pcDod;
    g_pcLeft = *(INT32*)(left + 2); g_getPap = getPap[g->getPapAt];
    // until g_ready every hook only passes through, so a hook that cannot be set leaves Word as it was
    BOOL ok = Hook32(apl, g->len[0], -1, (void*)HookApl, (void**)&g_apl) && Hook32(aplLeg, g->len[1], -1, (void*)HookAplLeg, (void**)&g_aplLeg)
        && Hook32(fp, g->len[2], -1, (void*)HookFp, (void**)&g_fp) && Hook32(fpLeg, g->len[3], -1, (void*)HookFpLeg, (void**)&g_fpLeg)
        && Hook32(fr, g->len[4], -1, (void*)HookFr, (void**)&g_fr) && Hook32(flc, g->len[5], -1, (void*)HookFlc, (void**)&g_flc)
        && Hook32(dod, g->len[6], -1, (void*)HookDod, (void**)&g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}

// Older builds (MsWordPatch\FINDINGS.md, case 6).
static const BUILD kBuilds[] = {
    { WORD_NEW,   // 16.0.20326 (2021 retail): as 20625, without the extra properties
        { "55 8b ec 83 e4 f8 83 ec 14 53 56 57 89 54 24 1c 8b f1 e8 ?? ?? ?? ?? 8b 1d ?? ?? ?? ?? 8b f8 80 7f 7d 00 0f 84", 6 },
        { "55 8b ec 83 e4 f8 83 ec 34 53 56 57 ff 35 ?? ?? ?? ?? 89 54 24 34 8b f9 ff 15 ?? ?? ?? ?? 8b cf 89 44 24 28 e8", 6 },
        { "55 8b ec 51 51 53 56 8b 35 ?? ?? ?? ?? 57 8b f9 89 55 fc 80 7f 7d 00 74 51 80 bf 89 01 00 00 00 75 51 e8", 5 },
        { "55 8b ec 83 ec 28 53 56 8b 75 18 8b d9 57 52 89 5d f8 c7 46 20 00 00 00 00 e8 ?? ?? ?? ?? 8d b3 d0 01 00 00 8b 8b c0 01 00 00", 6 },
        { "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 83 ec 10 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 8b 4d 0c 8b 45 08", 5 },
        { "53 8b dc 83 ec 08 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 81 ec 08 03 00 00 "
          "a1 ?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 89 8d fc fe ff ff", 6 },
        { "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
          "8b f9 c7 07 ?? ?? ?? ?? 80 3d ?? ?? ?? ?? 00 74 07 83 8f 68 02 00 00 18", 5 },
        "55 8b ec 83 e4 f8 83 ec 3c a1 ?? ?? ?? ?? 33 c4 89 44 24 38 8b 45 14 53 8b 5d 10 56 57 8b 7d 18 89 54 24 1c 89 4c 24 10",
        "56 8b f1 b9 ?? ?? ?? ?? e8 ?? ?? ?? ?? 84 c0 75 16 f6 86 bc 01 00 00 01 75 0d 6a 66 68 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 8b 86 ac 01 00 00 5e c3",
        "56 8b f1 b9 ?? ?? ?? ?? e8 ?? ?? ?? ?? 84 c0 75 14 f6 86 bc 01 00 00 01 75 0b 68 4f 23 11 23 ff 15 ?? ?? ?? ?? 8b 86 a4 01 00 00 5e c3",
        "56 8b f1 8b 86 cc 01 00 00 85 c0 74 0e 50 e8 ?? ?? ?? ?? 03 86 04 02 00 00 5e c3 8b 86 04 02 00 00 5e c3",
        "56 8b f1 b9 ?? ?? ?? ?? e8 ?? ?? ?? ?? 84 c0 ba e8 00 00 00 b9 90 01 00 00 0f 44 d1 8d 04 16 5e c3",
        "8b 87 bc 01 00 00 89 44 24 10", "81 48 20 80 00 00 00", "89 46 1c e8 ?? ?? ?? ?? 89 46 18",
        "8a 42 40 8b fa a5 a5 a5 a5 3c 05", "83 c4 0c 8b 01 52 51 ff 50 2c", 0x1a4, 0x20, 0x18, 0x1bc, 0, 0x2c },
    { WORD_NEW,   // 16.0.19127 (2019 and 2016 retail): one ApplyPapToLine, as 2024
        { "55 8b ec 83 e4 f8 83 ec 4c 53 56 57 ff 35 ?? ?? ?? ?? 89 54 24 40 8b d9 ff 15 ?? ?? ?? ?? 8b cb 89 44 24 34 e8", 6 }, { NULL, 0 },
        { "55 8b ec 51 56 57 89 55 fc 8b f9 e8 ?? ?? ?? ?? 8b 35 ?? ?? ?? ?? 84 c0 74 49 80 7f 74 00 74 4c 80 bf 1a 01 00 00 00 75 4c", 6 },
        { "55 8b ec 83 ec 10 53 56 57 8b f1 52 89 75 fc e8 ?? ?? ?? ?? 8b 8e 58 01 00 00 8b d0 8b 86 68 01 00 00 c1 e8 0f 24 01 89 55 f8", 6 },
        { "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 83 ec 10 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 8b 7d 0c 8b 75 08", 5 },
        { "53 8b dc 51 51 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 81 ec 98 02 00 00 "
          "a1 ?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 89 8d 50 ff ff ff", 5 },
        { "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
          "8b f9 c7 07 ?? ?? ?? ?? e8 ?? ?? ?? ?? e8 ?? ?? ?? ?? 57 8b c8 e8 ?? ?? ?? ?? 8d 8f 90 03 00 00", 5 },
        "55 8b ec 83 e4 f8 83 ec 5c a1 ?? ?? ?? ?? 33 c4 89 44 24 58 53 8b 5d 10 8b c1 8b 4d 14 56 57 8b 7d 18 89 4c 24 24 8b c8",
        "56 8b f1 f6 86 b4 03 00 00 01 75 0d 6a 66 68 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 8b 86 a4 03 00 00 5e c3",
        "56 8b f1 f6 86 b4 03 00 00 01 75 0b 68 4f 23 11 23 ff 15 ?? ?? ?? ?? 8b 86 9c 03 00 00 5e c3",
        "56 8b f1 57 8b be 64 01 00 00 85 ff 74 18 8b cf e8 ?? ?? ?? ?? 8b d0 8b cf e8 ?? ?? ?? ?? 03 86 9c 01 00 00", NULL,
        "8b 87 54 01 00 00 89 44 24 24 8b 87 28 01 00 00 89 44 24 18 89 44 24 38 8b 87 2c 01 00 00", "81 c9 80 00 00 00 89 48 28",
        "89 47 1c e8 ?? ?? ?? ?? 8b 4d fc 56 89 47 18", "8a 42 40 8b fa a5 a5 a5 a5 3c 05", "83 c4 0c 8b 01 52 51 ff 50 2c",
        0x39c, 0x28, 0x18, 0x154, 0x128, 0x2c },
    { WORD_2021,   // 16.0.14334 (LTSC 2021): one ApplyPapToLine with 9 arguments; the fetched run as 2024
        { "55 8b ec 83 ec 50 53 56 57 ff 35 ?? ?? ?? ?? 89 55 d0 8b d9 ff 15 ?? ?? ?? ?? f6 83 c4 02 00 00 01 89 45 f8 75 0d 6a 66", 6 },
        { NULL, 0 }, { NULL, 0 },
        { "55 8b ec 83 ec 28 a1 ?? ?? ?? ?? 53 56 57 8b f9 89 55 fc 6a 08 05 66 01 00 00 89 7d f8 50 8d 9f f4 00 00 00 53 89 5d f0", 6 },
        { "55 8b ec 83 e4 f8 83 ec 44 a1 ?? ?? ?? ?? 33 c4 89 44 24 40 8b 45 0c 33 c9 89 44 24 28 8b 45 14 89 44 24 20 8b 45 18 53", 6 },
        { "53 8b dc 83 ec 08 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 81 ec 38 02 00 00 a1 "
          "?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 8b f2 89 b5 8c fe ff ff", 6 },
        { "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 51 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 8b f1 c7 06 ?? ?? "
          "?? ?? e8 ?? ?? ?? ?? 56", 5 },
        "53 8b dc 83 ec 08 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 81 ec c8 00 00 00 a1 "
        "?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 8b f2 89 b5 34 ff ff ff 8b f9 89 bd 30 ff ff ff 8b 43 10",
        "56 8b f1 f6 86 c4 02 00 00 01 75 0d 6a 66 68 49 25 65 23 ff 15 ?? ?? ?? ?? 8b 86 b4 02 00 00 5e c3",
        "56 8b f1 f6 86 c4 02 00 00 01 0f 84 ?? ?? ?? ?? 8b 86 ac 02 00 00 5e c3", NULL, NULL,
        "8b 46 74 89 45 e8 8b 46 70 89 45 e4 8b 46 44 89 45 f0 89 45 d4 8b 46 48 89 45 ec",
        "0d 80 00 00 00 89 47 28",
        "89 70 1c a1 ?? ?? ?? ?? 05 66 01 00 00 50 ff 75 f0 e8 ?? ?? ?? ?? 83 c4 0c 85 c0 0f 85 ?? ?? ?? ?? 8b 75 f8 f6 46 10 02 0f 85 ?? ?? "
        "?? ?? 8b 8e f4 00 00 00 39 5d 0c 0f 85 ?? ?? ?? ?? 8b c3 8b 4d 18 6a 08 89 41 18",
        "89 43 04 8b 44 24 10 c7 03 05 00 00 00",
        "8b 01 8d 95 80 fe ff ff 52 51 c6 85 9b fe ff ff 00 c7 85 80 fe ff ff 00 00 00 00 ff 50 2c", 0x2ac, 0x28, 0x18, 0x70, 0x44, 0x2c,
        "8b 7e 7c 85 ff 74 ?? 8b 4f 08 8b 17 85 c9 79 ?? 03 0a 3b 4a 20 72 ?? 8b 47 04 03 86 b0 00 00 00 8b 4a 24 03 c1", 0x7c, 0xb0, 0, TRUE, TRUE },
    { WORD_2019,   // 16.0.10417 (LTSC 2019): one FLILS for all lines (vfli), no accessors
        { "55 8b ec 83 ec 44 53 56 57 ff 35 ?? ?? ?? ?? 8b d9 89 55 cc 89 5d d4 ff 15 ?? ?? ?? ?? 8b b3 a8 00 00 00 89 45 dc 8b 8e 84 00 00 00", 6 },
        { NULL, 0 }, { NULL, 0 },
        { "55 8b ec 83 ec 0c 8b c1 89 45 fc 53 56 0f b6 40 0c 8b da d1 e8 83 e0 01 a1 ?? ?? ?? ?? 57 0f 85 ?? ?? ?? ?? 8b 88 c2 00 00 00", 6 },
        { "55 8b ec 83 e4 f8 83 ec 44 a1 ?? ?? ?? ?? 33 c4 89 44 24 40 8b 45 08 53 8b 5d 2c 56 8b 75 24 57 89 44 24 28 33 ff 8b 45 0c", 6 },
        { "53 8b dc 83 ec 08 83 e4 f8 83 c4 04 55 8b 6b 04 89 6c 24 04 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 53 81 ec e8 04 00 00 a1 "
          "?? ?? ?? ?? 33 c5 89 45 ec 56 57 50 8d 45 f4 64 a3 00 00 00 00 89 95 68 fc ff ff", 6 },
        { "6a 08 b8 ?? ?? ?? ?? e8 ?? ?? ?? ?? 8b f1 c7 06 ?? ?? ?? ?? 83 65 fc 00 8b 8e 64 07 00 00 85 c9 0f 85 ?? ?? ?? ?? 8b be 58 07 00 00", 7 },
        "55 8b ec 83 ec 48 83 65 f0 00 8b c1 53 8b 5d 18 56 57 8b 7d 14 89 45 f4 8b 80 a4 00 00 00 89 55 dc 83 27 00 89 45 f8 85 c0",
        NULL, NULL, NULL, NULL,
        "8b b3 a8 00 00 00 89 45 dc 8b 8e 84 00 00 00 85 c9 0f 85 ?? ?? ?? ?? 8b 86 98 00 00 00 8b 7d 0c 3b c7 8b 4e 7c 8b 5d 1c 0f 4f f8 8b "
        "55 14 89 4d e4 8b 81 10 02 00 00 c1 e8 0f 25 01 ff ff ff 3b 53 14 8b 5d d4 89 45 f8 8b 46 78 89 45 f4 8b 46 40 89 45 f0 89 45 d0 8b "
        "46 44 89 45 ec",
        "81 48 18 80 00 00 00",
        "89 48 1c 8b 45 fc 0f b6 40 0c d1 e8 83 e0 01 a1 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 80 c2 00 00 00 89 45 08 39 75 0c 0f 85 ?? ?? ?? ?? "
        "8b c6 8b 4d 18 89 41 18",
        "89 43 04 8b 44 24 1c c7 03 05 00 00 00",
        "8b 01 8d 95 2c fc ff ff 52 51 ff 50 24 8b 85 2c fc ff ff", 0, 0x18, 0x18, 0x78, 0x40, 0x24,
        NULL, 0x84, 0x98, 0xa8, FALSE, TRUE },
    { WORD_2016,   // 16.0.5569 (2016 MSI): as 2019, one FLILS and no accessors
        { "55 8b ec 83 ec 38 53 56 57 ff 35 ?? ?? ?? ?? e8 ?? ?? ?? ?? 8b 5d 08 8b 4d 14 89 45 e0 8b c1 8b 55 24 8b b3 a8 00 00 00", 6 },
        { NULL, 0 }, { NULL, 0 },
        { "55 8b ec 51 51 53 56 8b 75 08 57 8b 46 20 d1 e8 a8 01 a1 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 80 bc 00 00 00 8b 4d 0c ba a0 05 00 00", 5 },
        { "55 8b ec 83 ec 44 a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 08 53 8b 5d 28 56 8b 75 20 57 8b 7d 0c 89 45 d0 8b 45 10 6a 2c 89 45 dc 8b 45 "
          "14", 6 },
        { "55 8b ec 81 ec 10 01 00 00 a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 24 8b 55 08 8b 4d 0c 53 8b 5d 10 56 57 8d 75 18 89 45 80 8b 45 28 8d "
          "7d b8 a5 89 85 68 ff ff ff", 9 },
        { "56 57 8b f9 68 ?? ?? ?? ?? 6a 04 68 94 00 00 00 8d 87 94 00 00 00 c7 07 ?? ?? ?? ?? 50 e8", 9 },
        "55 8b ec 83 ec 34 a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 08 53 8b 5d 20 56 8b 75 18 57 8b 7d 1c 53 57 56 ff 75 14 89 45 d8 ff 75 0c 89 75 "
        "cc ff b0 a4 00 00 00",
        NULL, NULL, NULL, NULL,
        "8b b3 a8 00 00 00 89 75 d8 39 4e 4c 0f 4f 46 4c 33 c9 89 45 ec 8b 06 89 45 e4 8b 00 8b 80 78 01 00 00 c1 e8 0f 83 e0 01 89 45 dc 8b 46 "
        "04 89 45 f0 8b 46 54 89 45 fc 8b 46 58 8b 7e 5c 89 45 f4",
        "f6 83 40 01 00 00 10 8b 45 10 74 ?? 3b 0a 0f 85 ?? ?? ?? ??",
        "8b 4d 20 89 41 24 8b 43 20 d1 e8 a8 01 a1 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 bc 00 00 00 8b 4d 14 68 a0 05 00 00 e8 ?? ?? ?? ?? 8b 4d "
        "20 89 41 20",
        "89 43 04 8b 45 d8 89 43 08 a5 c7 03 05 00 00 00",
        "8b 01 8d 95 70 ff ff ff 52 51 ff 50 20 8b b5 70 ff ff ff",
        0, 0x18, 0x20, 4, 0x54, 0x20,
        NULL, 0, 0x4c, 0xa8, FALSE, TRUE, TRUE },
};
#define FIND FindUnique32
#define HOOK(f, fn, hook, orig) Hook32(f, (fn).len, -1, (void*)hook, (void**)&orig)
#define HookApl8 HookApl32v2024
#define HookInd HookInd32v2024
#define HookFr2 HookFr32v2024
#else
// Signatures and what is read through them: checked against the 64-bit builds 16.0.20625.20174, .20254, .20262,
// 16.0.20729.20116 and 16.0.20827.20000. One FLILS and one lspap layout for all; the paraclient of 20625 differs, told by its flag byte.
static const char kAplOld[] = "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 40 48 8b b4 24 b0 00 00 00 45 8b e1 4d 8b f8 89 54 24 38 "
    "48 8b f9 e8 ?? ?? ?? ?? 48 8b d8 80 b8 11 01 00 00 00 0f 84";
static const char kAplNew[] = "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 8b ec 48 83 ec 70 4c 8b 65 70 45 8b e9 4c 89 65 e8 4d 8b f0 89 55 d8 "
    "48 8b f9 e8 ?? ?? ?? ?? 48 8b d8 80 b8 19 01 00 00 00 0f 84";
static const char kAplLeg[] = "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f9 48 81 ec ?? 00 00 00 48 8b 85 87 00 00 00 48 8b f9 "
    "8b 0d ?? ?? ?? ?? 45 8b e9 48 89 45 ?? 49 8b f0 48 8b 45 77";
static const char kFpLeg[] = "40 53 55 56 57 41 56 41 57 48 83 ec 28 80 b9 ?? 01 00 00 00 41 8b f1 45 8b f0 4c 8b fa 48 8b d9 75 10 41 8b d0 e8";
static const char kFpOld[] = "40 53 55 56 57 41 56 48 83 ec 30 80 b9 11 01 00 00 00 41 8b f1 4c 8b f2 48 8b d9 75 0b";
static const char kFpNew[] = "48 89 5c 24 10 48 89 6c 24 18 56 57 41 56 48 83 ec 30 80 b9 19 01 00 00 00 41 8b f9 4c 8b f2 48 8b d9 0f 84";
static const char kFrOld[] = "40 53 55 56 57 48 83 ec 68 49 8b f1 49 8b e8 48 8b da 48 8b f9 e8 ?? ?? ?? ?? 84 c0 74 0e 48 8b cb e8 ?? ?? ?? ?? "
    "44 8a 50 46 eb 07 44 8a 93 ?? 02 00 00 8b 8c 24 b0 00 00 00";
static const char kFrNew[] = "40 53 55 56 57 48 83 ec 68 49 8b f1 49 8b e8 48 8b fa 48 8b d9 e8 ?? ?? ?? ?? 84 c0 74 17 48 8b d7 48 8d 4c 24 50 e8 ?? ?? ?? ?? "
    "48 8b c8 e8 ?? ?? ?? ?? eb 06 8a 87 ?? 02 00 00 8b 8c 24 b0 00 00 00";
static const char kFlc[] = "48 8b c4 55 53 56 57 41 54 41 55 41 56 41 57 48 8d a8 ?? fc ff ff 48 81 ec ?? 04 00 00 0f 29 70 a8 0f 29 78 98 44 0f 29 40 88 "
    "44 0f 29 88 78 ff ff ff 44 0f 29 90 68 ff ff ff 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 85 ?? 02 00 00";
static const char kDod[] = "40 53 55 56 57 41 56 48 83 ec 20 48 8b d9 48 8d 05 ?? ?? ?? ?? 48 89 01 33 ed 40 38 2d ?? ?? ?? ?? 74 07 83 89 04 04 00 00 18";
static const char kQuery[] = "48 8b c4 48 89 58 18 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b9 48 81 ec e0 00 00 00 0f 29 70 b8 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 45 ?? 4c 8b ?? 77 45 8b ?? 48 8b 75 7f 44 8b ea 48 8b 7d 6f 4c 8b f1";
static const char kCpMin[] = "8b 83 c4 01 00 00 48 83 c4 20 5b c3 b9 4f 23 11 23 ff 15";             // end of FLILS::CpMin: FLILS_CPMIN
// inside ApplyPapToLineLegacy: FLILS::Plsparaclient, then FUseParaClientExtraProp
static const char kPlspc[] = "48 8b cf 48 89 45 ?? e8 ?? ?? ?? ?? 48 8b d8 e8 ?? ?? ?? ?? 45 33 ff";
//   the line's cp is compared with CpFirstLineTemp
static const char kCpOld[] = "48 8b cb 84 c0 74 0f e8 ?? ?? ?? ?? 48 8b c8 e8 ?? ?? ?? ?? eb 05 e8 ?? ?? ?? ?? 33 c9";
static const char kCpNew[] = "48 8d 4d ?? 48 89 5d ?? e8 ?? ?? ?? ?? eb 08 48 8b cb e8 ?? ?? ?? ?? 33 c9";
static const char kLeftOld[] = "8b 83 ac 01 00 00 89 45 ?? 89 45 ?? e8 ?? ?? ?? ?? 8b 83 b0 01 00 00";   // the indents are read
static const char kLeftNew[] = "8b 83 ec 01 00 00 89 45 ?? 89 45 ?? e8 ?? ?? ?? ?? 8b 83 f0 01 00 00";
static const char kFlag[] = "0f ba 6e 20 07";                                                         // RESTR_FLAGS |= FIRSTLINE_BIT
// inside LserrFetchPapLegacy: the paragraph's DOD*
static const char kDodOld[] = "48 8b cb e8 ?? ?? ?? ?? 48 8b 88 f0 00 00 00 eb 07 48 8b 8b 80 02 00 00";
static const char kDodNew[] = "48 8d 4c 24 ?? 48 89 5c 24 ?? e8 ?? ?? ?? ?? eb 07 48 8b 83 c0 02 00 00";
// inside FormatLineCore: the formatter's lspap getter
static const char kGetPapOld[] = "49 8b 06 48 8d 55 ?? 49 8b ce 48 8b 40 58 ff 15 ?? ?? ?? ?? 48 8b 45 ?? 0f 10 00";
static const char kGetPapNew[] = "49 8b 45 00 48 8d 55 ?? 49 8b cd 48 8b 40 60 ff 15 ?? ?? ?? ?? 48 8b 45 ?? 0f 10 00";

// 20827: ApplyPapToLine and ApplyPapToLineLegacy as 20729, but the first-line cp is asked as in 20625
static const char kFp64v20827[] = "48 89 5c 24 10 48 89 6c 24 18 56 57 41 56 48 83 ec 30 80 b9 19 01 00 00 00 41 8b f9 4c 8b f2 48 8b d9 75 0b b9 5c 14 1c 1e";
static const char kFpLeg64v20827[] = "40 53 55 56 57 41 56 41 57 48 83 ec 28 80 b9 19 01 00 00 00 41 8b f1 45 8b f0 4c 8b fa 48 8b d9 0f 84 ?? ?? ?? ?? "
    "c7 05 ?? ?? ?? ?? 00 00 00 00";
static const char kFr64v20827[] = "40 53 55 56 57 48 83 ec 68 49 8b f1 49 8b e8 48 8b da 48 8b f9 e8 ?? ?? ?? ?? 84 c0 0f 84 ?? ?? ?? ?? 48 89 5c 24 50 48 8d 4c 24 50";
static const char kFlc64v20827[] = "48 8b c4 55 53 56 57 41 54 41 55 41 56 41 57 48 8d a8 ?? fb ff ff 48 81 ec ?? 05 00 00 0f 29 70 a8 0f 29 78 98 44 0f 29 40 88 "
    "44 0f 29 88 78 ff ff ff 44 0f 29 90 68 ff ff ff 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 85 ?? 03 00 00";
static const char kDod64v20827[] = "40 53 55 56 57 41 56 48 83 ec 20 48 8b d9 48 8d 05 ?? ?? ?? ?? 48 89 01 ff 15 ?? ?? ?? ?? 33 ed 84 c0 74 08 48 8b cb e8 ?? ?? ?? ?? "
    "40 38 2d ?? ?? ?? ?? 74 07 83 8b 0c 04 00 00 18";
static const char kQuery64v20827[] = "48 8b c4 48 89 58 18 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b9 48 81 ec f0 00 00 00 0f 29 70 b8 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 45 ?? 48 8b 75 7f 45 8b e9 4c 8b 75 6f 44 8b fa 4c 8b 65 77 48 8b f9";
static const char kDodOf64v20827[] = "48 8d 4d ?? 48 89 5d ?? e8 ?? ?? ?? ?? eb 07 48 8b 83 c0 02 00 00";

// The generations of 365 (Install): what to look for, and where Word's helpers and offsets are read from.
enum { IN_APLLEG, IN_FPLEG, IN_FLC };                    // the function a SPOT is in
typedef struct { int in; const char* sig; } SPOT;
typedef struct {
    const char *apl, *aplLeg, *fp, *fpLeg, *fr, *flc, *dod, *query;
    int len[7];                                          // of the first seven: how much a hook replaces (Hook32 / Hook64)
    SPOT plspc; int plspcAt;                             // the call of FLILS::Plsparaclient
    SPOT fuse; int fuseAt;                               // the call of FUseParaClientExtraProp
    SPOT cp; int getExtAt, extAt, depAt;                 // the line's cp is compared with CpFirstLineTemp: its calls (getExtAt 0 = none)
    SPOT left;                                           // the left indent is read (offset in the paraclient at byte 2)
    SPOT pdod; int pdodAt, pcDod;                        // the paragraph's DOD* (pdodAt 0 = read from the extra properties at EXT_DOD)
    SPOT getPap; int getPapAt;                           // the formatter's lspap getter: its offset in the vtable, one byte
    SPOT flag;                                           // RESTR_FLAGS |= FIRSTLINE_BIT (NULL = not checked)
} GEN;
static const GEN kGen[] = {
    { kAplNew, kAplLeg, kFpNew, kFpLeg, kFrNew, kFlc, kDod, kQuery, { 5, 5, 5, 5, 5, 5, 5 }, { IN_APLLEG, kPlspc }, 7, { IN_APLLEG, kPlspc }, 15,              // 20729
      { IN_APLLEG, kCpNew }, 0, 8, 18, { IN_APLLEG, kLeftNew }, { IN_FPLEG, kDodNew }, 10, 0x2c0, { IN_FLC, kGetPapNew }, 14, { IN_APLLEG, kFlag } },
    { kAplOld, kAplLeg, kFpOld, kFpLeg, kFrOld, kFlc, kDod, kQuery, { 5, 5, 5, 5, 5, 5, 5 }, { IN_APLLEG, kPlspc }, 7, { IN_APLLEG, kPlspc }, 15,              // 20625
      { IN_APLLEG, kCpOld }, 7, 15, 22, { IN_APLLEG, kLeftOld }, { IN_FPLEG, kDodOld }, 0, 0x280, { IN_FLC, kGetPapOld }, 13, { IN_APLLEG, kFlag } },
    { kAplNew, kAplLeg, kFp64v20827, kFpLeg64v20827, kFr64v20827, kFlc64v20827, kDod64v20827, kQuery64v20827, { 5, 5, 5, 5, 5, 5, 5 },                       // 20827
      { IN_APLLEG, kPlspc }, 7, { IN_APLLEG, kPlspc }, 15, { IN_APLLEG, kCpOld }, 7, 15, 22, { IN_APLLEG, kLeftNew }, { IN_APLLEG, kDodOf64v20827 }, 8, 0x2c0,
      { IN_FLC, kGetPapNew }, 14, { IN_APLLEG, kFlag } } };

static BYTE* FindIn(BYTE* f, int size, const char* sig) {   // first match in the first `size` bytes of a function
    if (f) for (int i = 0; i < size; i++) if (Matches64(f + i, sig)) return f + i;
    return NULL;
}
static void* CallAt(BYTE* p) { return Rel64(p, 1); }

// Word LTSC 2024 (16.0.17932). ApplyPapToLine up to the calls that read the paragraph's DOD* and indents.
static const char kApl64v2024[] = "44 89 4c 24 20 89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f9 48 81 ec 88 00 00 00 4c 8b ad 87 00 00 00 "
    "48 8b f1 8b 0d ?? ?? ?? ?? 41 8b d9 4d 8b f8 ff 15 ?? ?? ?? ?? 48 8b ce 48 89 45 e7 e8 ?? ?? ?? ?? 48 8b c8 4c 8b f0 e8 ?? ?? ?? ?? "
    "3b c3 8b cb 49 8b d6 0f 4f c8 89 4d cb 48 8d 4d d7 e8 ?? ?? ?? ?? 49 8b ce 8b 00 c1 e8 0f 24 01 89 45 c3 e8 ?? ?? ?? ?? 49 8b ce "
    "48 89 45 d7 e8 ?? ?? ?? ?? 49 8b ce 48 89 45 cf e8 ?? ?? ?? ?? 49 8b ce 89 45 5f 89 45 c7 e8 ?? ?? ?? ?? 49 8b ce 89 45 4f";
static const char kCpFirst64v2024[] = "49 8b ce e8 ?? ?? ?? ?? 39 45 cb";     // there: max(cp, CpFirstBase) against CpFirstLineTemp
static const char kFlag64v2024[] = "f6 86 28 01 00 00 10 74 06 41 0f ba 6f 28 07";   // and RESTR_FLAGS |= FIRSTLINE_BIT
// what it calls: FLILS::Plsparaclient, the left / first indent, Pdod, CpFirstLineTemp. Each asks FUseParaClientExtraProp itself.
static const char kPlspc64v2024[] = "40 53 48 83 ec 20 f6 81 38 04 00 00 01 48 8b d9 75 1d ba 66 00 00 00 b9 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 48 8b 83 18 04 00 00 "
    "48 83 c4 20 5b c3 48 8b 81 18 04 00 00 48 83 c4 20 5b c3";
#define ASK64 "40 53 48 83 ec 20 0f b6 05 ?? ?? ?? ?? 48 8b d9 84 c0 79 0f 48 8d 0d ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 84 c0 74 ?? e8 ?? ?? ?? ?? 84 c0 74 ?? "
static const char kLeft64v2024[] = ASK64 "8b 83 6c 01 00 00 48 83 c4 20 5b c3 8b 43 44 48 83 c4 20 5b c3";
static const char kFirst64v2024[] = ASK64 "8b 83 70 01 00 00 48 83 c4 20 5b c3 8b 43 48 48 83 c4 20 5b c3";
static const char kPdod64v2024[] = ASK64 "48 8b 83 b0 01 00 00 48 83 c4 20 5b c3 48 8b 83 80 00 00 00 48 83 c4 20 5b c3";
static const char kCpTemp64v2024[] = ASK64 "48 8b 93 c8 01 00 00 48 85 d2 74 ?? 44 8b 42 0c";
#define ASK64_GATE 6                                    // in those: movzx eax, byte ptr [the switch of FUseParaClientExtraProp]
#define ASK64_CALL 37                                   //           call its slow part
static const char kFUse64v2024[] = "48 83 ec 28 0f b6 05 ?? ?? ?? ?? 84 c0 79 0f 48 8d 0d ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 84 c0 74 10 e8 ?? ?? ?? ?? 84 c0 74 07 "
    "b0 01 48 83 c4 28 c3 32 c0 48 83 c4 28 c3";                                                      // the two together
static const char kFUseCall64v2024[] = "e8 ?? ?? ?? ?? 84 c0 74 09 44 8b 8f c0 01 00 00 eb 07 44 8b 8f 90 00 00 00";   // inside FormatLineCore
static const char kInd64v2024[] = "40 53 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 68 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 44 24 50 8b 9c 24 d8 00 00 00 8b c2 "
    "4c 8b ac 24 e0 00 00 00 48 8b d1 48 8b e9 44 89 4c 24 20 8b c8 44 89 44 24 24 89 5c 24 28 e8";
static const char kPap64v2024[] = "48 8b d5 41 8b ce e8 ?? ?? ?? ?? 48 8b d5 41 89 45 20 41 8b cf e8 ?? ?? ?? ?? 48 8b d5 41 89 45 1c";   // PAP_LEFT, PAP_FIRST
static const char kFr64v2024[] = "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d 6c 24 f1 48 81 ec e0 00 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 ff "
    "48 8b 5d 7f 4c 8d 45 df 48 8b 45 77 0f 57 c0 4d 8b 71 08";
static const char kFrText64v2024[] = "48 89 43 08 48 8b cf 8b 45 b3 89 43 10 c7 03 05 00 00 00";     // LSFETCHRESULT: 5, text, cch
static const char kFlc64v2024[] = "40 55 53 56 57 41 54 41 55 41 56 41 57 48 8d ac 24 38 fc ff ff 48 81 ec e8 04 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 "
    "48 89 85 b0 03 00 00 41 8b c0 89 45 30 4c 8b f2 48 89 55 c0 48 8b d9 48 89 4d c8 4c 8b a5 78 04 00 00";
static const char kGetPap64v2024[] = "49 8b 45 00 48 8d 55 18 49 8b cd 48 8b 40 58 ff 15 ?? ?? ?? ?? 48 8b 45 18 0f 10 00";
static const char kDod64v2024[] = "40 53 48 83 ec 20 48 8b d9 48 8d 05 ?? ?? ?? ?? 48 89 01 48 8d 0d ?? ?? ?? ?? e8 ?? ?? ?? ?? 84 c0 74 08 48 8b cb e8 ?? ?? ?? ?? "
    "e8 ?? ?? ?? ?? 48 8b d3 48 8b c8 e8 ?? ?? ?? ?? 48 8d 8b 2a 09 00 00";
static const char kQuery64v2024[] = "48 89 5c 24 18 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 60 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 44 24 50 "
    "48 8b b4 24 c0 00 00 00 45 8b e1 4c 8b bc 24 c8 00 00 00 45 8b e8 48 8b bc 24 d0 00 00 00 8b ea 4c 8b f1";
static const char kCpMin64v2024[] = "40 53 48 83 ec 20 f6 81 38 04 00 00 01 48 8b d9 75 0b b9 4f 23 11 23 ff 15 ?? ?? ?? ?? 8b 83 0c 04 00 00 48 83 c4 20 5b c3";   // FLILS::CpMin: FLILS_CPMIN

static BOOL Install2024(HMODULE w) {
    BYTE *apl = FindUnique64(w, kApl64v2024), *ind = FindUnique64(w, kInd64v2024), *fr = FindUnique64(w, kFr64v2024);
    BYTE *flc = FindUnique64(w, kFlc64v2024), *dod = FindUnique64(w, kDod64v2024), *query = FindUnique64(w, kQuery64v2024);
    if (!apl || !ind || !fr || !flc || !dod || !query || !FindUnique64(w, kCpMin64v2024)) return FALSE;
    BYTE *cp = FindIn(apl, 0x200, kCpFirst64v2024), *fuseCall = FindIn(flc, 0x1000, kFUseCall64v2024);
    if (!cp || !fuseCall || !FindIn(apl, 0x200, kFlag64v2024) || !FindIn(ind, 0x400, kPap64v2024) || !FindIn(fr, 0x300, kFrText64v2024)
        || !FindIn(flc, 0x1000, kGetPap64v2024)) return FALSE;
    BYTE *plspc = (BYTE*)CallAt(apl + 0x44), *pdod = (BYTE*)CallAt(apl + 0x83), *left = (BYTE*)CallAt(apl + 0x8f), *first = (BYTE*)CallAt(apl + 0x9d);
    BYTE *cpTemp = (BYTE*)CallAt(cp + 3), *fuse = (BYTE*)CallAt(fuseCall);
    if (!Matches64(plspc, kPlspc64v2024) || !Matches64(pdod, kPdod64v2024) || !Matches64(left, kLeft64v2024) || !Matches64(first, kFirst64v2024)
        || !Matches64(cpTemp, kCpTemp64v2024) || !Matches64(fuse, kFUse64v2024)) return FALSE;
    BYTE* ask[] = { pdod, left, first, cpTemp };        // all four ask the same switch as fuse
    for (int i = 0; i < 4; i++)
        if (Rel64(ask[i] + ASK64_GATE, 3) != Rel64(fuse + 4, 3) || CallAt(ask[i] + ASK64_CALL) != CallAt(fuse + 32)) return FALSE;
    g_plspc = (PFN_OF)plspc; g_pdod = (PFN_OF)pdod; g_cpFirstDep = (PFN_CPOF)cpTemp; g_fUseExt = (PFN_FUSE)fuse; g_query = (PFN_QRY)query;
    g_pcLeft = 0x16c; g_pcLeftDep = 0x44; g_getPap = 0x58; g_2024 = 1;
    // until g_ready every hook only passes through (as below)
    BOOL ok = Hook64(apl, 5, (void*)HookApl64v2024, (void**)&g_apl2024) && Hook64(ind, 5, (void*)HookInd64v2024, (void**)&g_ind2024)
        && Hook64(fr, 5, (void*)HookFr64v2024, (void**)&g_fr2024) && Hook64(flc, 5, (void*)HookFlc, (void**)&g_flc)
        && Hook64(dod, 6, (void*)HookDod, (void**)&g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}

static BYTE* Spot(BYTE* const* f, SPOT s) {
    static const int size[] = { 0x400, 0x200, 0x1000 };
    return s.sig ? FindIn(f[s.in], size[s.in], s.sig) : NULL;
}
static BOOL Install(void) {
    HMODULE w = GetModuleHandleW(L"wwlib.dll");
    if (!w) return FALSE;
    const GEN* g = kGen; BYTE *apl = NULL, *fp = NULL;
    for (int i = 0; i < ARRAYSIZE(kGen) && !fp; i++) { g = &kGen[i]; apl = FindUnique64(w, g->apl); fp = apl ? FindUnique64(w, g->fp) : NULL; }
    if (!fp) return Install2024(w);                                                                  // not 365: Word 2024, or unknown
    BYTE *aplLeg = FindUnique64(w, g->aplLeg), *fpLeg = FindUnique64(w, g->fpLeg), *fr = FindUnique64(w, g->fr), *flc = FindUnique64(w, g->flc);
    BYTE *dod = FindUnique64(w, g->dod), *query = FindUnique64(w, g->query);
    if (!aplLeg || !fpLeg || !fr || !flc || !dod || !query || !FindUnique64(w, kCpMin)) return FALSE;
    BYTE* const f[] = { aplLeg, fpLeg, flc };
    BYTE *plspc = Spot(f, g->plspc), *fuse = Spot(f, g->fuse), *cp = Spot(f, g->cp), *left = Spot(f, g->left), *pdod = Spot(f, g->pdod);
    BYTE* getPap = Spot(f, g->getPap);
    if (!plspc || !fuse || !cp || !left || !pdod || !getPap || (g->flag.sig && !Spot(f, g->flag))) return FALSE;
    g_plspc = (PFN_OF)CallAt(plspc + g->plspcAt); g_fUseExt = (PFN_FUSE)CallAt(fuse + g->fuseAt); g_query = (PFN_QRY)query;
    g_getExt = g->getExtAt ? (PFN_OF)CallAt(cp + g->getExtAt) : NULL;
    g_cpFirstExt = (PFN_CPOF)CallAt(cp + g->extAt); g_cpFirstDep = (PFN_CPOF)CallAt(cp + g->depAt);
    g_pdod = g->pdodAt ? (PFN_OF)CallAt(pdod + g->pdodAt) : NULL; g_pcDod = g->pcDod;
    g_pcLeft = *(INT32*)(left + 2); g_getPap = getPap[g->getPapAt];
    // until g_ready every hook only passes through, so a hook that cannot be set leaves Word as it was
    BOOL ok = Hook64(apl, g->len[0], (void*)HookApl, (void**)&g_apl) && Hook64(aplLeg, g->len[1], (void*)HookAplLeg, (void**)&g_aplLeg)
        && Hook64(fp, g->len[2], (void*)HookFp, (void**)&g_fp) && Hook64(fpLeg, g->len[3], (void*)HookFpLeg, (void**)&g_fpLeg)
        && Hook64(fr, g->len[4], (void*)HookFr, (void**)&g_fr) && Hook64(flc, g->len[5], (void*)HookFlc, (void**)&g_flc)
        && Hook64(dod, g->len[6], (void*)HookDod, (void**)&g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}

// Older builds (MsWordPatch\FINDINGS.md, case 6).
static const BUILD kBuilds[] = {
    { WORD_NEW,   // 16.0.20326 (2021 retail): as 20625, without the extra properties
        { "89 54 24 10 53 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 38 45 8b f1 49 8b e8 48 8b d9 e8 ?? ?? ?? ?? 48 8b f8 80 b8 a1 00 00 00 00", 5 },
        { "44 89 4c 24 20 89 54 24 10 53 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 78 48 8b f9 45 8b f1 8b 0d ?? ?? ?? ?? 49 8b f0", 5 },
        { "40 53 55 56 57 41 56 48 83 ec 30 80 b9 a1 00 00 00 00 41 8b f9 48 8b ea 48 8b d9 0f 84 ?? ?? ?? ?? 80 bb fd 01 00 00 00", 5 },
        { "44 89 4c 24 20 53 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 28 4c 8b bc 24 a0 00 00 00 45 8b e0 4c 8b f1 41 c7 47 24 00 00 00 00", 5 },
        { "48 83 ec 68 44 8b 94 24 90 00 00 00 80 ba fd 01 00 00 00 0f 85 ?? ?? ?? ?? 41 0f 10 01 f3 0f 7f 44 24 50 48 8b 84 24 b0 00 00 00", 12 },
        { "48 8b c4 55 53 56 57 41 54 41 55 41 56 41 57 48 8d a8 38 fc ff ff 48 81 ec a8 04 00 00 0f 29 70 a8 0f 29 78 98 44 0f 29 40 88", 5 },
        { "40 53 55 56 57 41 56 41 57 48 83 ec 28 48 8b d9 48 8d 05 ?? ?? ?? ?? 48 89 01 45 33 ff 44 38 3d ?? ?? ?? ?? 74 07 83 89 44 04 00 00 18", 5 },
        "48 89 5c 24 18 55 56 57 41 54 41 55 41 56 41 57 48 8b ec 48 83 ec 70 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 f0 48 8b 7d 70",
        "40 53 48 83 ec 20 8a 05 ?? ?? ?? ?? 48 8b d9 84 c0 78 1d 0f 95 c0 84 c0 75 09 f6 83 f0 01 00 00 01 74 1c 48 8b 83 d0 01 00 00 48 83 c4 20 5b c3",
        "40 53 48 83 ec 20 8a 05 ?? ?? ?? ?? 48 8b d9 84 c0 78 1c 0f 95 c0 84 c0 75 09 f6 83 f0 01 00 00 01 74 1b 8b 83 c4 01 00 00 48 83 c4 20 5b c3",
        "40 53 48 83 ec 20 48 8b d9 48 8b 89 50 02 00 00 48 85 c9 74 11 e8 ?? ?? ?? ?? 03 83 8c 02 00 00",
        "40 53 48 83 ec 20 8a 05 ?? ?? ?? ?? 48 8b d9 84 c0 78 1d 0f 95 c2 84 d2 48 8d 8b 3c 01 00 00 48 8d 83 04 02 00 00 48 0f 45 c1 48 83 c4 20 5b c3",
        "4c 8b a7 40 02 00 00 48 8d 8b fc 00 00 00 4c 8b af 38 02 00 00", "0f ba 6d 20 07", "41 89 47 20 49 8b ce e8 ?? ?? ?? ?? 41 89 47 1c",
        "80 78 50 05", "49 8b 04 24 48 8d 55 c0 49 8b cc 48 8b 40 58 ff 15 ?? ?? ?? ?? 48 8b 45 c0 0f 10 00", 0x1c4, 0x20, 0x1c, 0x238, 0, 0x58 },
    { WORD_NEW,   // 16.0.19127 (2019 and 2016 retail): one ApplyPapToLine, as 2024
        { "44 89 4c 24 20 89 54 24 10 53 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 78 4c 8b bc 24 f8 00 00 00 48 8b f9 8b 0d", 5 }, { NULL, 0 },
        { "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 18 57 41 56 41 57 48 83 ec 50 0f b6 05 ?? ?? ?? ?? 41 8b f1 48 8b ac 24 90 00 00 00", 5 },
        { "48 89 5c 24 18 56 57 41 55 41 56 41 57 48 83 ec 20 48 89 6c 24 50 45 8b e9 4c 89 64 24 58 45 8b f0 4c 8b f9 e8", 5 },
        { "48 8b c4 48 89 58 08 48 89 68 10 48 89 70 18 48 89 78 20 41 56 48 83 ec 60 49 8b e9 4d 8b f0 48 8b fa 48 8b d9 8b b4 24 90 00 00 00", 7 },
        { "48 8b c4 55 53 56 57 41 54 41 55 41 56 41 57 48 8d a8 b8 fc ff ff 48 81 ec 28 04 00 00 0f 29 70 a8 48 8b 05", 5 },
        { "40 53 48 83 ec 20 48 8b d9 48 8d 05 ?? ?? ?? ?? 48 89 01 e8 ?? ?? ?? ?? e8 ?? ?? ?? ?? 48 8b d3 48 8b c8 e8 ?? ?? ?? ?? 48 8d 8b 40 06 00 00", 6 },
        "48 89 5c 24 18 55 56 57 41 54 41 55 41 56 41 57 48 8b ec 48 83 ec 70 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 f0 48 8b 75 60",
        "40 53 48 83 ec 20 f6 81 60 04 00 00 01 48 8b d9 75 10 ba 66 00 00 00 b9 ?? ?? ?? ?? ff 15 ?? ?? ?? ?? 48 8b 83 40 04 00 00 48 83 c4 20 5b c3",
        "40 53 48 83 ec 20 f6 81 60 04 00 00 01 48 8b d9 75 0b b9 4f 23 11 23 ff 15 ?? ?? ?? ?? 8b 83 34 04 00 00 48 83 c4 20 5b c3",
        "40 53 48 83 ec 20 48 8b d9 48 8b 89 d0 01 00 00 48 85 c9 74 11 e8 ?? ?? ?? ?? 03 83 0c 02 00 00", NULL,
        "44 8b ad 88 01 00 00 3b c3 4c 8b a4 24 e8 00 00 00 8b cb 8b 9d d8 01 00 00 0f 4f c8 48 8b 85 c0 01 00 00 45 33 c0 44 8b b5 90 01 00 00 "
        "41 b9 01 00 00 00 48 89 44 24 58 48 8b 85 b8 01 00 00 48 89 44 24 50 8b 85 8c 01 00 00", "0f ba e8 07 89 46 28",
        "89 47 20 49 8b cf e8 ?? ?? ?? ?? 8b d3 89 47 1c", "8a 48 50 0f 11 00 0f 11 40 10 80 f9 05",
        "49 8b 45 00 48 8d 55 f0 49 8b cd 48 8b 40 58 ff 15 ?? ?? ?? ?? 48 8b 45 f0 0f 10 00", 0x434, 0x28, 0x1c, 0x1b8, 0x188, 0x58 },
    { WORD_2021,   // 16.0.14334 (LTSC 2021): one ApplyPapToLine with 9 arguments; the fetched run as 2024
        { "44 89 4c 24 20 89 54 24 10 53 55 56 57 41 54 41 55 41 56 41 57 48 81 ec 88 00 00 00 48 8b f1 41 8b d9 8b 0d", 5 },
        { NULL, 0 }, { NULL, 0 },
        { "48 89 5c 24 10 44 89 44 24 18 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 30 48 8b 05 ?? ?? ?? ?? 33 f6 8b 9c 24 98 00 00 00", 5 },
        { "48 89 5c 24 18 55 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f9 48 81 ec e0 00 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 f7 48 8b "
          "b5 87 00 00 00", 5 },
        { "40 55 53 56 57 41 54 41 55 41 56 41 57 48 8d ac 24 28 fc ff ff 48 81 ec 08 05 00 00 0f 29 b4 24 f0 04 00 00 48 8b 05", 5 },
        { "48 89 5c 24 08 57 48 83 ec 20 48 8b f9 48 8d 05 ?? ?? ?? ?? 48 89 01 e8 ?? ?? ?? ?? 48 8b d7 48 8b c8 e8 ?? ?? ?? ?? 48 8b 97 0a 08 "
          "00 00", 5 },
        "48 89 5c 24 18 55 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 c0 48 81 ec 40 01 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 30 44 89 "
        "4c 24 3c",
        "40 53 48 83 ec 20 f6 81 18 03 00 00 01 48 8b d9 75 10 ba 66 00 00 00 b9 49 25 65 23 ff 15 ?? ?? ?? ?? 48 8b 83 f8 02 00 00",
        "40 53 48 83 ec 20 f6 81 18 03 00 00 01 48 8b d9 0f 84 ?? ?? ?? ?? 8b 83 ec 02 00 00 48 83 c4 20 5b c3", NULL, NULL,
        "48 8b 85 80 00 00 00 48 89 44 24 58 8b 45 44 89 84 24 f0 00 00 00 89 44 24 48 8b 45 48",
        "0f ba e8 07 41 89 47 28",
        "89 6f 20 48 8b 0d ?? ?? ?? ?? 49 8b 86 18 01 00 00 48 3b 81 76 01 00 00 0f 85 ?? ?? ?? ?? 41 f6 46 10 02 0f 85 ?? ?? ?? ?? 41 8b 8e "
        "18 01 00 00 45 85 e4 0f 85 ?? ?? ?? ?? 44 8b e6 48 c7 c5 00 00 00 80 44 89 67 1c",
        "48 89 46 08 8b 45 ab 89 46 10 c7 06 05 00 00 00",
        "48 8b 06 48 8d 55 e0 48 8b ce 48 8b 40 58 ff 15 ?? ?? ?? ?? 48 8b 45 e0 0f 10 00", 0x2ec, 0x28, 0x1c, 0x80, 0x44, 0x58,
        "4c 8b 85 98 00 00 00 49 89 45 00 4d 85 c0 74 ?? 41 8b 48 0c 49 8b 10 85 c9 79 ?? 03 0a 3b 4a 30 72 ?? 8b 42 34 41 8b 48 08 03 8d d0 "
        "00 00 00 03 c8", 0x98, 0xd0, 0, TRUE, TRUE },
    { WORD_2019,   // 16.0.10417 (LTSC 2019): one FLILS for all lines (vfli), no accessors
        { "44 89 4c 24 20 89 54 24 10 53 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 78 48 8b f1 41 8b e9 8b 0d ?? ?? ?? ?? 4d 8b e8", 5 },
        { NULL, 0 }, { NULL, 0 },
        { "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 18 57 41 54 41 55 41 56 41 57 48 83 ec 20 0f b6 41 0c 41 ba 01 00 00 00 d1 e8", 5 },
        { "40 55 53 56 57 41 54 41 56 41 57 48 8d 6c 24 f9 48 81 ec e0 00 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 f7 48 8b bd 87 00 00 00", 5 },
        { "40 55 53 56 57 41 54 41 55 41 56 41 57 48 8d ac 24 78 fa ff ff 48 81 ec c8 06 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 85 70 05 00 "
          "00", 5 },
        { "40 57 48 83 ec 30 48 c7 44 24 20 fe ff ff ff 48 89 5c 24 50 48 8b d9 48 8d 05 ?? ?? ?? ?? 48 89 01 48 81 c1 48 0b 00 00", 6 },
        "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f0 48 81 ec 10 01 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 00 48 8b "
        "99 a8 00 00 00",
        NULL, NULL, NULL, NULL,
        "48 8b 9e b0 00 00 00 45 33 c9 48 89 44 24 60 4c 8b 93 a0 00 00 00 4d 85 d2 0f 85 ?? ?? ?? ?? 8b 83 b8 00 00 00 48 8b 94 24 f8 00 00 "
        "00 3b c5 4c 8b bb 88 00 00 00 8b fd 48 8b ab 90 00 00 00 0f 4f f8 8b 43 40 8b 8c 24 e8 00 00 00 89 44 24 40 44 8b a5 c8 02 00 00 89 "
        "44 24 48 8b 43 44 89 84 24 d0 00 00 00 8b 43 48",
        "41 81 4d 18 80 00 00 00",
        "41 89 71 20 41 0f b6 47 0c d1 e8 83 e0 01 84 c0 48 8b 05 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 d2 00 00 00 45 85 f6 0f 85 ?? ?? ?? ?? "
        "44 8b f7 45 89 71 1c",
        "48 89 47 08 8b 45 ab 89 47 10 c7 07 05 00 00 00",
        "48 8b 07 48 8d 55 60 48 8b cf 48 8b 40 48 ff 15 ?? ?? ?? ?? 48 8b 45 60", 0, 0x18, 0x1c, 0x88, 0x40, 0x48,
        NULL, 0xa0, 0xb8, 0xb0, FALSE, TRUE },
    { WORD_2016,   // 16.0.5569 (2016 MSI): as 2019, one FLILS and no accessors
        { "89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8b ec 48 83 ec 78 48 8b d9 45 8b e1 8b 0d ?? ?? ?? ?? 4d 8b f0 e8", 5 },
        { NULL, 0 }, { NULL, 0 },
        { "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 18 57 41 54 41 55 41 56 41 57 48 83 ec 20 8b 41 28 45 8b f9 d1 e8 45 8b f0 a8 01 44 8b d2 "
          "48 8b 05", 5 },
        { "48 8b c4 55 53 56 57 41 56 41 57 48 8d 68 c8 48 81 ec 08 01 00 00 0f 29 70 b8 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 e0 41 0f 10 30 "
          "48 8b 75 78 4c 8b fa", 5 },
        { "55 53 56 57 41 54 41 55 41 56 41 57 48 8d ac 24 08 ff ff ff 48 81 ec 38 02 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 85 e8 00 00 00 "
          "48 8b 85 60 01 00 00 41 8b f8 4c 8b b5 b8 01 00 00", 6 },
        { "48 89 5c 24 08 57 48 83 ec 20 48 8d 05 ?? ?? ?? ?? 48 8b f9 48 89 01 4c 8d 0d ?? ?? ?? ?? 48 81 c1 c8 00 00 00 ba c4 00 00 00 41 b8 "
          "04 00 00 00 e8 ?? ?? ?? ?? 48 8d 8f 90 00 00 00", 5 },
        "48 89 5c 24 18 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 60 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 44 24 50 48 8b b4 24 c0 00 00 00 41 8b "
        "c1 48 8b bc 24 d0 00 00 00 45 8b e0 4c 8b b4 24 c8 00 00 00 4c 8b f9 48 8b 89 a8 00 00 00",
        NULL, NULL, NULL, NULL,
        "48 8b bb b0 00 00 00 48 8b f0 8b 55 70 41 8b c4 41 b8 01 00 00 00 44 39 67 54 0f 4f 47 54 89 45 48 48 8b 07 48 89 45 d8 48 8b 08 48 8b "
        "47 08 48 89 45 d0 8b 47 5c 44 8b a9 cc 01 00 00 33 c9 89 45 60 8b 47 60 44 8b 7f 64",
        "84 8b 60 01 00 00 74 ?? 44 3b 20 0f 85 ?? ?? ?? ??",
        "48 8b ac 24 80 00 00 00 89 45 2c 8b 46 28 d1 e8 a8 01 48 8b 05 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 cc 00 00 00 45 8b c4 41 8b cf e8 ?? "
        "?? ?? ?? 89 45 28",
        "48 89 46 08 8b 45 84 89 46 10 c7 06 05 00 00 00",
        "48 8b 06 48 8d 55 d0 48 8b ce ff 50 40 48 8b 45 d0",
        0, 0x18, 0x28, 8, 0x5c, 0x40,
        NULL, 0, 0x54, 0xb0, FALSE, TRUE, TRUE },
};
#define FIND FindUnique64
#define HOOK(f, fn, hook, orig) Hook64(f, (fn).len, (void*)hook, (void**)&orig)
#define HookApl8 HookApl64v2024
#define HookInd HookInd64v2024
#define HookFr2 HookFr64v2024
#endif

static BOOL InstallBuild(HMODULE w, const BUILD* b) {
    BYTE* apl = FIND(w, b->apl.sig); if (!apl) return FALSE;
#define OPT(sig) ((sig) ? FIND(w, sig) : NULL)          // what a row leaves out is NULL; what it has must be found
#define MISS(sig, p) ((sig) && !(p))
    BYTE *aplLeg = OPT(b->aplLeg.sig), *fp = OPT(b->fp.sig), *ind = FIND(w, b->ind.sig), *fr = FIND(w, b->fr.sig);
    BYTE *flc = FIND(w, b->flc.sig), *dod = FIND(w, b->dod.sig), *query = FIND(w, b->query), *plspc = OPT(b->plspc), *cpTemp = OPT(b->cpTemp);
    BYTE* leftOf = OPT(b->leftOf);
    if (MISS(b->aplLeg.sig, aplLeg) || MISS(b->fp.sig, fp) || !ind || !fr || !flc || !dod || !query || MISS(b->plspc, plspc) || MISS(b->cpTemp, cpTemp)
        || MISS(b->leftOf, leftOf) || MISS(b->cpMin, OPT(b->cpMin)) || MISS(b->inCp, FindIn(apl, 0x400, b->inCp))
        || !FindIn(apl, 0x400, b->inApl) || !FindIn(apl, 0x400, b->inFlag) || !FindIn(ind, 0x400, b->inInd) || !FindIn(fr, 0x200, b->inFr)
        || !FindIn(flc, 0x1800, b->inFlc)) return FALSE;
    g_query = (PFN_QRY)query; g_plspc = (PFN_OF)plspc; g_cpFirstDep = (PFN_CPOF)cpTemp; g_leftOf = (PFN_OF)leftOf; g_getPap = b->getPap; g_build = b;
    // until g_ready every hook only passes through (as above)
#ifdef _M_IX86
    if (b->msi16) {
        g_query13 = (PFN_QRY13)query; g_query = Query16; g_ind2024 = Ind16;
        BOOL in = HOOK(apl, b->apl, HookApl16, g_apl16) && HOOK(ind, b->ind, HookInd16, g_ind16) && HOOK(fr, b->fr, HookFr16, g_fr16)
            && HOOK(flc, b->flc, HookFlc16, g_flc16) && HOOK(dod, b->dod, HookDod, g_dod);
        if (in) InterlockedExchange(&g_ready, 1);
        return in;
    }
#endif
    BOOL ok = (aplLeg ? HOOK(apl, b->apl, HookApl, g_apl) && HOOK(aplLeg, b->aplLeg, HookAplLeg, g_aplLeg)
               : b->apl9 ? HOOK(apl, b->apl, HookAplLeg, g_aplLeg) : HOOK(apl, b->apl, HookApl8, g_apl2024))
        && (!fp || HOOK(fp, b->fp, HookFp, g_fp)) && HOOK(ind, b->ind, HookInd, g_ind2024)
        && (b->msi16 ? HOOK(fr, b->fr, HookFr16, g_fr16) : HOOK(fr, b->fr, HookFr2, g_fr2024))
        && HOOK(flc, b->flc, HookFlc, g_flc) && HOOK(dod, b->dod, HookDod, g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}

// ---- Word 2013 (15.0, retail and MSI) ------------------------------------------------------------------------------
// Line Services is a DLL of its own there (msptls.dll) and lslinerestr has no "first line" bit: LS adds the first-line indent only at
// lspap.cpFirst. One function sets the paragraph client and its lspap up for every line; behind it a line after the window gets
// left + first as its left indent and no first-line indent, and W goes in. Word 2013 keeps one paragraph client and one FLILS (vfli).
// FormatLineCore comes in two forms (by compatibility mode); the function that chooses is hooked.
#ifdef _M_IX86
// paragraph client: DOD* first; left, then first-line indent in twips; its lspap: cpFirst first; first-line, then left indent in LS units
#define PC13_LEFT 0x44
#define PC13_PAP 0x4c
#define PC13_LSFIRST 0x74
#define DEV13_UPI 0xbc                                  // the layout device: LS units per inch, across; then down
typedef LONG (__stdcall *PFN_PREP13)(Q,Q,Q,LONG*,Q);     // (paraclient, CPOS*, lslinerestr*, cp*, out)
typedef void (__stdcall *PFN_FLC13)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);
static const char kPrep13[] = "55 8b ec 53 8b 5d 18 56 8b 75 08 57 33 ff 89 3b 8b 1d ?? ?? ?? ?? 39 3d ?? ?? ?? ?? 75 33 ff 35 ?? ?? ?? ?? ff d3 "
    "39 78 08";
static const char kFr13[] = "55 8b ec 83 ec 34 a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 0c 53 8b 5d 30 56 57 6a 0a 59 89 45 d8 33 c0 8b 55 20 8b fb f3 "
    "ab 8d 45 d0 50 8d 45 d4 50 8d 45 e8";
static const char kFlc13[] = "55 8b ec 56 57 ff 75 08 e8 ?? ?? ?? ?? ff 75 48 8d 75 18 ff 75 44 ff 75 40 ff 75 3c ff 75 38 ff 75 34 ff 75 30 ff "
    "75 2c";
static const char kDod13[] = "56 57 68 ?? ?? ?? ?? 8b f9 6a 04 68 94 00 00 00 8d 87 94 00 00 00 50 c7 07 ?? ?? ?? ?? e8";
static const char kQuery13[] = "55 8b ec 83 ec 30 a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 08 53 8b 5d 18 56 8b 75 20 57 8b 7d 1c 56 57 53 ff 75 14 89 "
    "45 d8 ff 75 0c 89 7d d4 ff b0 b8 00 00 00";
static const char kScale13[] = "a1 ?? ?? ?? ?? 33 c9 d1 e8 41 84 c1 a1 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 bc 00 00 00 8b 0f 68 a0 05 00 00 e8 ?? "
    "?? ?? ?? 89 43 78 a1 ?? ?? ?? ?? 33 c9 d1 e8 41 84 c1 a1 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 bc 00 00 00 8b 4b 48 bf a0 05 00 00 57 e8 ?? ?? "
    "?? ?? 89 43 74";   // inside prep: the twips to LS units
static const char kVfli13[] = "56 68 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? e8";   // inside both forms of FormatLineCore: &vfli
#else
// paragraph client: DOD* first; left, then first-line indent in twips; its lspap: cpFirst first; first-line, then left indent in LS units
#define PC13_LEFT 0x54
#define PC13_PAP 0x60
#define PC13_LSFIRST 0x90
#define DEV13_UPI 0xcc                                  // the layout device: LS units per inch, across; then down
typedef LONG (*PFN_PREP13)(Q,Q,Q,LONG*,Q);               // (paraclient, CPOS*, lslinerestr*, cp*, out)
typedef void (*PFN_FLC13)(Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q,Q);
static const char kPrep13[] = "48 8b c4 48 89 58 08 48 89 70 10 48 89 78 18 4c 89 60 20 55 48 8b ec 41 56 41 57 48 83 ec 30 4c 8b 7c 24 70 33 f6 "
    "4d 8b f1 41 21 37 39 35 ?? ?? ?? ?? 4d 8b e0 48 8b fa 48 8b d9 75 42";
static const char kFr13[] = "48 8b c4 55 48 8b ec 53 56 57 41 56 41 57 48 81 ec e8 00 00 00 0f 29 70 b8 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 b0 "
    "41 0f 10 30 48 8b 75 48 48 8b 5d 38";
static const char kFlc13[] = "48 8b c4 48 89 58 08 48 89 70 10 48 89 78 18 4c 89 70 20 55 48 8b ec 48 81 ec 90 00 00 00 41 8b f9 41 8b f0 4c 8b "
    "f2 48 8b d9 e8 ?? ?? ?? ?? 44 8b cf 44 8b c6 49 8b d6 84 c0 0f 85";
static const char kDod13[] = "48 89 5c 24 08 48 89 7c 24 10 55 48 8b ec 48 83 ec 20 48 8d 05 ?? ?? ?? ?? 48 8b f9 4c 8d 0d ?? ?? ?? ?? 48 89 01 "
    "ba c4 00 00 00 41 b8 04 00 00 00 48 81 c1 c8 00 00 00";
static const char kQuery13[] = "48 89 5c 24 18 55 48 8b ec 56 57 41 54 41 55 41 56 41 57 48 83 ec 60 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 44 24 50 "
    "48 8b 75 30 48 8b 7d 40 4c 8b 75 38 41 8b c1 4c 8b f9 48 8b 89 c8 00 00 00";
static const char kScale13[] = "8b 05 ?? ?? ?? ?? d1 e8 41 84 c5 48 8b 05 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 cc 00 00 00 41 8b 0e 41 bf a0 05 00 "
    "00 45 8b c7 e8 ?? ?? ?? ?? 89 87 94 00 00 00 8b 05 ?? ?? ?? ?? d1 e8 41 84 c5 48 8b 05 ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? 8b 90 cc 00 00 00 8b 4f "
    "58 45 8b c7 e8 ?? ?? ?? ?? 89 87 90 00 00 00";   // inside prep: the twips to LS units
static const char kVfli13[] = "48 8d 0d ?? ?? ?? ?? 0f 85 ?? ?? ?? ?? e8";   // inside both forms of FormatLineCore: &vfli
#endif
static PFN_PREP13 g_prep13; static PFN_FLC13 g_flc13;
static BYTE **g_dev13; static DWORD* g_down13; static Q g_vfli13;       // the layout device, bit 1 = measure down, vfli
static __declspec(thread) Q t_pc13;                     // paragraph client of the line 1 being built

static void AfterPrep13(Q pc, LONG cp) {
    InterlockedIncrement(&g_calls);
    if (!g_enabled || !g_ready) return;
    __try {
        LONG *left = (LONG*)(pc + PC13_LEFT), *first = left + 1, *lsFirst = (LONG*)(pc + PC13_LSFIRST), *lsLeft = lsFirst + 1;
        int k = HangWinWindowOf(*left, *first), flag = 0; if (!k) return;
        InterlockedIncrement(&g_window);
        Q doc = *(Q*)pc; LONG paraCp = *(LONG*)(pc + PC13_PAP), w = 0;
        if (!doc || paraCp < 0 || cp < paraCp) return;
        AcquireSRWLockExclusive(&g_lock);
        int i = Find(doc, paraCp);
        if (i < 0) i = Insert(doc, paraCp, k);
        if (i >= 0) {
            if (g_para[i].k != k) { g_para[i].k = k; g_para[i].n = 0; }
            if (cp == paraCp) { t_firstCp = cp; t_spaceCp = -1; t_pc13 = pc; g_para[i].n = 0; }
            else flag = HangWinDecide(k, 0, cp, &g_para[i].firstCp, &g_para[i].n, g_para[i].cps);
            w = g_para[i].w;
        }
        ReleaseSRWLockExclusive(&g_lock);
        if (!*lsLeft && !*lsFirst) return;                              // a view without indents
        if (w > 0 && w != -*first) {
            LONG upi = *(LONG*)(*g_dev13 + DEV13_UPI + (*g_down13 & 2 ? 4 : 0));
            *left = w + 2 * k; *first = -w; *lsLeft = MulDiv(*left, upi, 1440); *lsFirst = MulDiv(*first, upi, 1440);
            InterlockedIncrement(&g_applied);
        }
        if (flag) { *lsLeft += *lsFirst; *lsFirst = 0; InterlockedIncrement(&g_flagged); }
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
static LONG STD13 HookPrep13(Q pc, Q cpos, Q restr, LONG* cp, Q out) {
    LONG e = g_prep13(pc, cpos, restr, cp, out); if (!e) AfterPrep13(pc, *cp); return e;
}
// As AfterFormat: line 1 is in vfli, measure W. The lines after it get it in AfterPrep13.
static void AfterFormat13(void) {
    if (t_spaceCp < 0 || !g_enabled || !g_ready) return;
    LONG firstCp = t_firstCp, spaceCp = t_spaceCp; Q pc = t_pc13;
    __try {
        if (*(LONG*)g_vfli13 != firstCp || *(LONG*)(pc + PC13_PAP) != firstCp) return;
        t_spaceCp = -2;                                                 // once per line 1
        LONG k = HangWinWindowOf(*(LONG*)(pc + PC13_LEFT), *(LONG*)(pc + PC13_LEFT + 4)); if (!k) return;
        static __declspec(thread) BYTE sub[16 * 0x100], cell[0x200];
        LONG depth = 0, w = 0;
        memset(cell, 0, sizeof cell);
        if (g_query13(g_vfli13, spaceCp + 1, 1, 16, sub, &depth, cell) != 0) return;
        if (depth == 1) {                                               // else the add-in's W stays (AfterFormat)
            LONG u = *(LONG*)(cell + 8);
            if (u < 5000) return;                                       // device-unit pass: page passes measure
            w = (LONG)(u / PAGE_UNITS_PER_TWIP + 0.5) - 2 * k;
            if (w <= 0 || w > 14400) return;
            InterlockedIncrement(&g_measured);
        }
        AcquireSRWLockExclusive(&g_lock); int i = Find(*(Q*)pc, firstCp); if (i >= 0) g_para[i].w = w; ReleaseSRWLockExclusive(&g_lock);
    } __except (EXCEPTION_EXECUTE_HANDLER) {}
}
#ifdef _M_IX86
static LONG __stdcall HookFr13(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11) {   // a5 = cp; LSFETCHRESULT: 0 = text
    LONG e = g_fr(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11); if (!e && a11 && !*(LONG*)a11) AfterRun(e, (LONG)a5, a11 + 4); return e;
}
static void __stdcall HookFlc13(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15, Q a16, Q a17) {
    g_flc13(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15, a16, a17); AfterFormat13();
}
static BOOL Install2013(HMODULE w) {
    BYTE *prep = FIND(w, kPrep13), *fr = FIND(w, kFr13), *flc = FIND(w, kFlc13), *dod = FIND(w, kDod13), *query = FIND(w, kQuery13), *scale = FIND(w, kScale13);
    if (!prep || !fr || !flc || !dod || !query || !scale || flc[0x46] != 0xe8 || flc[0xa9] != 0xe8) return FALSE;
    BYTE *v = FindIn((BYTE*)CallAt(flc + 0x46), 0x400, kVfli13), *v2 = FindIn((BYTE*)CallAt(flc + 0xa9), 0x400, kVfli13);
    if (!v || !v2 || *(Q*)(v + 2) != *(Q*)(v2 + 2)) return FALSE;
    g_vfli13 = *(Q*)(v + 2); g_down13 = *(DWORD**)(scale + 1); g_dev13 = *(BYTE***)(scale + 13); g_query13 = (PFN_QRY13)query;
    // until g_ready every hook only passes through (as above)
    BOOL ok = Hook32(prep, 7, -1, (void*)HookPrep13, (void**)&g_prep13) && Hook32(fr, 6, -1, (void*)HookFr13, (void**)&g_fr)
        && Hook32(flc, 5, -1, (void*)HookFlc13, (void**)&g_flc13) && Hook32(dod, 7, -1, (void*)HookDod, (void**)&g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}
#else
static LONG HookFr13(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8) {                                  // LSFETCHRESULT: 0 = text
    LONG e = g_fr16(a1, a2, a3, a4, a5, a6, a7, a8); if (!e && a8 && !*(LONG*)a8) AfterRun(e, (LONG)a4, a8 + 8); return e;
}
static void HookFlc13(Q a1, Q a2, Q a3, Q a4, Q a5, Q a6, Q a7, Q a8, Q a9, Q a10, Q a11, Q a12, Q a13, Q a14, Q a15) {
    g_flc13(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14, a15); AfterFormat13();
}
static BOOL Install2013(HMODULE w) {
    BYTE *prep = FIND(w, kPrep13), *fr = FIND(w, kFr13), *flc = FIND(w, kFlc13), *dod = FIND(w, kDod13), *query = FIND(w, kQuery13), *scale = FIND(w, kScale13);
    if (!prep || !fr || !flc || !dod || !query || !scale || flc[0xb5] != 0xe8 || flc[0x14f] != 0xe8) return FALSE;
    BYTE *v = FindIn((BYTE*)CallAt(flc + 0xb5), 0x400, kVfli13), *v2 = FindIn((BYTE*)CallAt(flc + 0x14f), 0x400, kVfli13);
    if (!v || !v2 || Rel64(v, 3) != Rel64(v2, 3)) return FALSE;
    g_vfli13 = (Q)Rel64(v, 3); g_down13 = (DWORD*)Rel64(scale, 2); g_dev13 = (BYTE**)Rel64(scale, 14); g_query13 = (PFN_QRY13)query;
    // until g_ready every hook only passes through (as above)
    BOOL ok = Hook64(prep, 7, (void*)HookPrep13, (void**)&g_prep13) && Hook64(fr, 7, (void*)HookFr13, (void**)&g_fr16)
        && Hook64(flc, 7, (void*)HookFlc13, (void**)&g_flc13) && Hook64(dod, 5, (void*)HookDod, (void**)&g_dod);
    if (ok) InterlockedExchange(&g_ready, 1);
    return ok;
}
#endif

static void InstallAny(void) {
    HMODULE w = GetModuleHandleW(L"wwlib.dll");
    if (!w) return;
    int rows = WordRows(w);                                             // only what can fit this Word is looked for
    if ((rows & WORD_NEW) && Install()) return;
    for (int i = 0; i < (int)(sizeof kBuilds / sizeof *kBuilds); i++) if ((rows & kBuilds[i].rows) && InstallBuild(w, &kBuilds[i])) return;
    if (rows & WORD_2013) Install2013(w);
}

