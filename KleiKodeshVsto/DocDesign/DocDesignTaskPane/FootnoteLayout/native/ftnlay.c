// ftnlay.dll - footnote layout options for Word (Microsoft 365, 64 and 32-bit).
//   1. Gap between footnote columns (Word fixes it at 720 twips = 0.5").
//   2. Run-in footnotes: the add-in hides each footnote's final paragraph mark; Word then draws the next
//      footnote's text on the same line once both are in one layout segment. The hook (wwlib!GetCaFromCmnmseg)
//      widens the first note's segment over the joined notes and empties their own segments (no duplicates).
// Hooks wwlib!FserrGetFootnoteColumnInfo, the page-layout callback that returns the footnote columns as
// n entries of {gapBefore, width} in layout units (twips * res / 1440; res = a field of fsclient, the next one if flags & 2,
// read from the code: +0x140 / +0x144 in 64-bit 365).
// Every function is found by byte signatures that match exactly once in WWLIB (Native32\hook32.h, Native64\hook64.h); a part
// that is not found stays off. See FINDINGS.md (MsWordPatch), cases 2 and 6.
#include <windows.h>
#ifdef _M_IX86
#include "../../Native32/hook32.h"
#pragma comment(linker, "/EXPORT:FtnLayConfigure=_FtnLayConfigure@8")
#pragma comment(linker, "/EXPORT:FtnLayRemote=_FtnLayRemote@4")
#define WWCALL __fastcall      // 32-bit Word passes the first two arguments of its own functions in ecx, edx
#define DOD_KIND 0x48
// Word 2024 (16.0.17932): the DOD's kind and notes' PLC, the client's flags, the segment's DOD, table depth and flags
#define DOD24_KIND 0x2a8
#define DOD24_PLC 0x2f4
#define CLIENT24_FLAGS 0xc
#define SEG24_DOD 0xc
#define SEG24_DEPTH 0x10
#define SEG24_FLAGS 0x14
#else
#include "../../Native64/hook64.h"
#define WWCALL
#define DOD_KIND 0x90
#define DOD24_KIND 0x390
#define DOD24_PLC 0x414
#define CLIENT24_FLAGS 0x18
#define SEG24_DOD 0x10
#define SEG24_DEPTH 0x18
#define SEG24_FLAGS 0x1c
#endif
#define RUNIN_ON (g_origCa || g_atEnd)

typedef long (WINAPI *PFNCOLINFO)(void* client, void* nm, ULONG flags, long maxCols, ULONG* dir, int* cols, long* n);
static PFNCOLINFO g_origColInfo;
static int g_resU = 0x140, g_resV = 0x144;   // fsclient: resolution, without and with flags & 2

// --- run-in. wwlib!GetCaFromCmnmseg(CA* out, client, CMNM* seg) gives a layout segment's cp range:
// out = {cpFirst +0, cpLim +4, DOD* +8}; footnote doc kind [DOD+DOD_KIND] = 0x800. A footnote whose previous footnote
// ends in a hidden paragraph mark is already drawn on that footnote's line (Word walks past a hidden mark), so its
// own segment is made empty (cpFirst = cpLim): no duplicate, no blank line.
typedef void* (WWCALL *PFNCA)(long* out, void* client, void* seg);
static PFNCA g_origCa;
// XchSafeFetchPdodCp(DOD*, cp, int, CHP* out): fetches one cp with a local CPO (no global fetch state).
typedef unsigned short (WWCALL *PFNXCH)(void* dod, long cp, int f, void* chp);
static PFNXCH g_xch;
// GetNm1(kind, DOD*, cp, int, fsnameclient** out): the layout name of a footnote segment (kind 3), as
// FserrGetFootnoteSegment gets it.
typedef void (WWCALL *PFNNM)(int kind, void* dod, long cp, int f, void** out);
static PFNNM g_nm;
// Word 2024 LTSC (16.0.17932) has no GetCaFromCmnmseg. FserrGetFirstPara and FserrGetNextPara ask AtSegmentEnd(client, cp,
// CMNM* seg, cpFirst of seg): nonzero = cp is at or past the segment's end, no paragraph there. For a footnote it takes the
// end from CaOfNote(out {cpFirst, cpLim}, the notes' PLC = [DOD+DOD24_PLC], cp), read here from inside it (kCaOfNoteCall).
typedef int (WWCALL *PFNATEND)(void* client, long cp, BYTE* seg, long cpFirst);
typedef long* (WWCALL *PFNCANOTE)(long* out, void* plc, long cp);
static PFNATEND g_atEnd; static PFNCANOTE g_caOfNote;
#ifdef _M_IX86   // 32-bit 16.0.20625 and 20729 (the same functions, by symbol name)
static const char kColInfo32[] =
    "55 8b ec 51 8b 55 0c 8b 4d 10 53 8b 5d 18 8b 42 0c 56 8b 75 08 89 0b 89 45 fc 8b 46 08 80 b8 ?? 00 00 00 00 75 16 "
    "ff 75 20 ff 75 1c ff 75 14 51 52 56 e8";
static const char kColInfo32v2024[] =   // Word 2024 (16.0.17932): the same arguments
    "55 8b ec 51 8b 55 0c 8b 4d 10 56 8b 75 08 8b 42 0c 89 45 0c 8b 45 18 57 8b 7d 14 89 08 f7 46 0c 00 40 00 00 75 14 "
    "ff 75 20 ff 75 1c 57 51 52 56 e8";
static const char kRes32v2024[] = "8b be ?? ?? 00 00 eb 06 8b be ?? ?? 00 00";
static const char kRes32[] = "8b b6 ?? ?? 00 00 eb 06 8b b6 ?? ?? 00 00";   // res = [client+e0h] if flags & 2, else [+dch]
static const char kCa32[] =
    "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 81 ec dc 00 00 00 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 "
    "64 a3 00 00 00 00 8b fa 89 4d e4 8b 75 08 33 db 89 5d e0 56 8b 46 0c 89 45 f0 e8 ?? ?? ?? ?? 8b 56 18 89 45 e8 f6 c2 20";
static const char kXch32[] =
    "55 8b ec b8 ?? 45 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 0c 53 56 57 33 db 89 85 ?? ba ff ff "
    "68 98 25 00 00 8d 85 60 da ff ff 88 9d ?? da ff ff 53 50 8b f2";
static const char kNm32[] =
    "55 8b ec 56 ff 75 10 33 c0 8b f1 8b 4a 10 6a ff 50 50 6a ff 68 ff ff ff 7f 6a ff 50 ff 75 08 8b 42 08 52 0f b6 40 ?? 50 "
    "e8 ?? ?? ?? ?? 8b d6 8b c8 e8 ?? ?? ?? ?? 5e 5d c2 0c 00";
// Word 2024: AtSegmentEnd and what is read inside it
static const char kAtEnd32v2024[] = "55 8b ec 83 ec 1c 53 56 8b 75 08 8b d9 57 89 55 fc bf 00 04 00 00 8b 56 14 85 d7 74 ?? ff b3 54 02 00 00";
static const char kCaOfNoteCall[] = "8b 45 08 8d 4d ?? ff 75 0c 8b 90 f4 02 00 00 e8 ?? ?? ?? ?? 8b 48 04";
static const char kKind32v2024[] = "8b 80 a8 02 00 00 3d 00 04 00 00 0f 87";   // the DOD's kind is at +2a8 there
static const char kXch32v2024[] =
    "55 8b ec 83 e4 f8 b8 84 45 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c4 89 84 24 80 45 00 00 8b 45 0c 53 56 57 33 db "
    "89 44 24 0c 68 98 25 00 00 8d 84 24 f4 1f 00 00 88 9c 24 f0 1f 00 00 53 50 8b f2 8b f9";
#else   // 64-bit: 365 = 16.0.20625 and 20729 (by symbol name); v2024 = LTSC 2024, 16.0.17932 (by structure)
static const char kColInfo64[] =
    "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 30 48 8b 42 10 45 33 ff 4c 8b b4 24 90 00 00 00 41 8b d9 "
    "48 89 44 24 70 41 8b e8 48 8b f1 45 89 06";
static const char kColInfo64v2024[] =
    "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 20 57 41 54 41 55 41 56 41 57 48 83 ec 30 4c 8b b4 24 80 00 00 00 41 8b d9 "
    "4c 8b 6a 10 41 8b e8 4c 8b bc 24 88 00 00 00 48 8b f9 45 89 06 f7 41 18 00 40 00 00";
// "test flags, 2; je / jne L; res = [client+x]" and at L "res = [client+y]; jmp": x and y are read from here.
static const char kRes64[] = "40 f6 c5 02 ?? ?? 8b ?? ?? ?? 00 00 8b 0d";
static const char kResOther64[] = "8b ?? ?? ?? 00 00 eb";
static const char kCa64[] =
    "48 89 5c 24 08 55 56 57 41 54 41 55 41 56 41 57 48 8d ac 24 70 ff ff ff 48 81 ec 90 01 00 00 49 8b d8 4c 8b fa 48 8b f9 "
    "45 33 e4 45 8b ec 44 89 a5 e0 00 00 00 4d 8b 70 10 49 8b c8 e8";
static const char kXch64[] =
    "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 ?? ba ff ff b8 ?? 46 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 85 ?? 45 00 00 45 8b f8 c6 85 ?? 1f 00 00 00 8b fa 48 c7 85 ?? 1f 00 00 00 00 00 00 48 8b d9 33 d2 "
    "41 b8 28 26 00 00 48 8d 8d ?? 1f 00 00 4d 8b f1";
static const char kXch64v2024[] =
    "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 ?? ba ff ff b8 ?? 46 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 85 ?? 45 00 00 45 8b f8 8b fa 48 8b d9 33 f6 33 d2 40 88 b5 ?? 1f 00 00 41 b8 28 26 00 00 "
    "48 8d 8d ?? 1f 00 00 4d 8b f1";
static const char kNm64[] =
    "48 83 ec 68 4c 8b d2 44 8b d9 48 8b 52 10 49 8b 4a 20 8a 52 ?? e8 ?? ?? ?? ?? 4c 8b 8c 24 90 00 00 00 83 ca ff "
    "4c 89 4c 24 58 33 c9";
static const char kAtEnd64v2024[] =
    "48 89 5c 24 08 48 89 74 24 10 55 57 41 54 41 56 41 57 48 8b ec 48 83 ec 50 49 8b d8 45 33 ff 45 8b 40 1c bf 00 04 00 00 "
    "45 8b f1 44 8b e2 48 8b f1 44 85 c7 74 ?? 4c 8b 81";
static const char kDepth64v2024[] = "44 39 7b 18 0f 8e";                              // table depth [seg+18] <= 0
static const char kMode64v2024[] = "8b 51 18 f6 c2 10 74";                            // client mode 10h in [client+18]
static const char kKind64v2024[] = "4c 8b 4b 10 41 8b 89 90 03 00 00 83 e9 01 0f 84";   // DOD = [seg+10], kind = [DOD+390]
static const char kCaOfNoteCall64[] = "49 8b 91 14 04 00 00 48 8d 4d ?? 45 8b c6 e8 ?? ?? ?? ?? 8b 50 04";
#endif
#define MAX_CHAIN 500
#define CHP_VANISH_DWORD 0   // fVanish = CHP dword 0, bit 16 (live: hidden mark 40018000, plain 40008000)
#define CHP_VANISH_BIT 16

static volatile LONG g_gapOn = 0, g_gapTwips = 720, g_runIn = 0;

// Pure: rewrites n column entries {gapBefore, width} so every gap is gapTwips; the total width is kept.
// Returns 1 if changed, 0 if left as is (n < 2, bad input, or columns would get no width).
__declspec(dllexport) int FtnLayColumns(int* cols, int n, int res, int gapTwips) {
    if (!cols || n < 2 || n > 64 || res <= 0 || gapTwips < 0) return 0;
    long long total = 0;
    for (int i = 0; i < n; i++) total += (long long)cols[2 * i] + cols[2 * i + 1];
    long long gap = ((long long)gapTwips * res + 720) / 1440;
    long long free = total - gap * (n - 1);
    if (free < n) return 0;
    long long w = free / n, rest = free - w * n;
    for (int i = 0; i < n; i++) { cols[2 * i] = i ? (int)gap : 0; cols[2 * i + 1] = (int)(w + (i == n - 1 ? rest : 0)); }
    return 1;
}

static long WINAPI HookColInfo(void* client, void* nm, ULONG flags, long maxCols, ULONG* dir, int* cols, long* n) {
    long hr = g_origColInfo(client, nm, flags, maxCols, dir, cols, n);
    if (hr == 0 && g_gapOn && n && *n >= 2) {
        int res = *(int*)((BYTE*)client + ((flags & 2) ? g_resV : g_resU));
        FtnLayColumns(cols, *n, res, g_gapTwips);
    }
    return hr;
}

static char g_log[MAX_PATH];

// Nonzero if cp - 1 in the DOD is a hidden paragraph mark.
static int HiddenMarkBefore(void* dod, long cp) {
    static __declspec(thread) DWORD chp[0x800 / 4];
    chp[CHP_VANISH_DWORD] = 0;
    unsigned short ch = g_xch(dod, cp - 1, 0, chp);
    int r = ch == 13 && ((chp[CHP_VANISH_DWORD] >> CHP_VANISH_BIT) & 1);
    if (g_log[0]) {
        HANDLE f = CreateFileA(g_log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
        if (f != INVALID_HANDLE_VALUE) {
            char b[128]; int n = wsprintfA(b, "cp=%ld ch=%u chp0=%08lx joined=%d\r\n", cp, ch, chp[0], r);
            DWORD w; WriteFile(f, b, n, &w, NULL); CloseHandle(f);
        }
    }
    return r;
}

static void LogLine(const char* fmt, long a, long b, long c, long d) {
    if (!g_log[0]) return;
    HANDLE f = CreateFileA(g_log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    char b2[160]; int n = wsprintfA(b2, fmt, a, b, c, d); DWORD w; WriteFile(f, b2, n, &w, NULL); CloseHandle(f);
}

static void* WWCALL HookCa(long* out, void* client, void* seg) {
    void* r = g_origCa(out, client, seg);
    if (!g_runIn || !out || out[1] <= out[0]) return r;
    BYTE* dod = *(BYTE**)(out + 2);
    if (!dod || *(DWORD*)(dod + DOD_KIND) != 0x800) return r;
    if (out[0] > 0 && HiddenMarkBefore(dod, out[0])) { out[0] = out[1]; return r; }   // drawn by the note before
    // First note of a chain: its block runs on through every following note joined by a hidden final mark.
    long lim = out[1];
    for (int k = 0; k < MAX_CHAIN && HiddenMarkBefore(dod, lim); k++) {
        void* nm = NULL;
        g_nm(3, dod, lim, 0, &nm);
        if (!nm) break;
        long next[4] = { 0 };
        g_origCa(next, client, nm);
        LogLine("  next of %ld: %ld-%ld nm=%ld\r\n", lim, next[0], next[1], (long)(nm != NULL));
        if (next[0] != lim || next[1] <= lim || *(BYTE**)(next + 2) != dod) break;
        lim = next[1];
    }
    if (lim != out[1]) LogLine("CA %ld-%ld widened to %ld\r\n", out[0], out[1], lim, 0);
    out[1] = lim;
    return r;
}

// Word 2024: the same two rules as HookCa.
static int WWCALL HookAtEnd(void* client, long cp, BYTE* seg, long cpFirst) {
    int r = g_atEnd(client, cp, seg, cpFirst);
    BYTE* dod = g_runIn && seg ? *(BYTE**)(seg + SEG24_DOD) : NULL;
    if (!dod || *(DWORD*)(dod + DOD24_KIND) != 0x800) return r;
    // Only where Word itself takes the end from the note: not in a table's cell (depth > 0, flags 200h / 400h), nor in client mode 10h.
    if (*(long*)(seg + SEG24_DEPTH) > 0 || (*(DWORD*)(seg + SEG24_FLAGS) & 0x600) || (*(DWORD*)((BYTE*)client + CLIENT24_FLAGS) & 0x10)) return r;
    if (cpFirst > 0 && HiddenMarkBefore(dod, cpFirst)) return 1;            // drawn by the note before
    if (!r) return 0;
    void* plc = *(void**)(dod + DOD24_PLC);
    long ca[2] = { -1, -1 };
    if (!plc) return r;
    g_caOfNote(ca, plc, cpFirst);
    long lim = ca[1];
    if (lim <= cpFirst || cp < lim) return r;
    for (int k = 0; k < MAX_CHAIN && cp >= lim && HiddenMarkBefore(dod, lim); k++) {
        long next[2] = { -1, -1 };
        g_caOfNote(next, plc, lim);
        if (next[0] != lim || next[1] <= lim) break;
        lim = next[1];
    }
    LogLine("at end: cp=%ld first=%ld end=%ld widened to %ld\r\n", cp, cpFirst, ca[1], lim);
    return cp >= lim;
}

// Settings from the add-in. gapTwips < 0 = Word's own gap. Returns a bit mask of installed hooks (1 = columns, 2 = run-in).
__declspec(dllexport) int WINAPI FtnLayConfigure(int gapTwips, int runIn) {
    InterlockedExchange(&g_gapTwips, gapTwips < 0 ? 720 : gapTwips);
    InterlockedExchange(&g_gapOn, gapTwips >= 0);
    InterlockedExchange(&g_runIn, runIn ? 1 : 0);
    return (g_origColInfo ? 1 : 0) | (RUNIN_ON ? 2 : 0);
}

// Test entry for CreateRemoteThread (one argument): low 16 bits = gapTwips + 1 (0 = Word's gap), bit 16 = run-in,
__declspec(dllexport) DWORD WINAPI FtnLayRemote(LPVOID p) {
    INT_PTR v = (INT_PTR)p;
    return (DWORD)FtnLayConfigure((int)(v & 0xFFFF) - 1, (int)((v >> 16) & 1));
}

static void Install(void) {
    HMODULE ww = GetModuleHandleW(L"wwlib.dll");
    if (!ww) return;
#ifdef _M_IX86
    const char* res = kRes32;
    BYTE* f = FindUnique32(ww, kColInfo32);
    if (!f) { f = FindUnique32(ww, kColInfo32v2024); res = kRes32v2024; }
    if (f) {
        int at = 0;
        for (int i = 0x80; i < 0x140 && !at; i++) if (Matches32(f + i, res)) at = i;
        if (at) {
            g_resV = *(int*)(f + at + 2); g_resU = *(int*)(f + at + 10);
            Hook32(f, 7, -1, (void*)HookColInfo, (void**)&g_origColInfo);
        }
    }
    g_xch = (PFNXCH)FindUnique32(ww, kXch32);
    g_nm = (PFNNM)FindUnique32(ww, kNm32);
    BYTE* ca = g_xch && g_nm ? FindUnique32(ww, kCa32) : NULL;
    if (ca) Hook32(ca, 5, -1, (void*)HookCa, (void**)&g_origCa);
    BYTE* end = ca ? NULL : FindUnique32(ww, kAtEnd32v2024);
    if (end) {
        BYTE *call = NULL, *kind = NULL;
        for (int i = 0; i < 0x300; i++) {
            if (!call && Matches32(end + i, kCaOfNoteCall)) call = end + i + 15;
            if (!kind && Matches32(end + i, kKind32v2024)) kind = end + i;
        }
        g_xch = (PFNXCH)FindUnique32(ww, kXch32v2024);
        if (call && kind && g_xch) {
            g_caOfNote = (PFNCANOTE)(call + 5 + *(INT32*)(call + 1));
            Hook32(end, 6, -1, (void*)HookAtEnd, (void**)&g_atEnd);
        }
    }
#else
    BYTE* f = FindUnique64(ww, kColInfo64);
    if (!f) f = FindUnique64(ww, kColInfo64v2024);
    for (int i = 0x80; f && i < 0x140; i++) {
        BYTE* t = f + i;
        if (!Matches64(t, kRes64) || (t[4] != 0x74 && t[4] != 0x75) || !Matches64(t + 6 + (signed char)t[5], kResOther64)) continue;
        int next = *(int*)(t + 8), other = *(int*)(t + 6 + (signed char)t[5] + 2);
        g_resV = t[4] == 0x74 ? next : other; g_resU = t[4] == 0x74 ? other : next;     // je: the next line is for flags & 2
        Hook64(f, 5, (void*)HookColInfo, (void**)&g_origColInfo);
        break;
    }
    BYTE* ca = FindUnique64(ww, kCa64);
    if (ca) {
        g_xch = (PFNXCH)FindUnique64(ww, kXch64);
        g_nm = (PFNNM)FindUnique64(ww, kNm64);
        if (g_xch && g_nm) Hook64(ca, 5, (void*)HookCa, (void**)&g_origCa);
    }
    BYTE* end = ca ? NULL : FindUnique64(ww, kAtEnd64v2024);
    if (end) {
        BYTE* call = NULL; BOOL depth = FALSE, mode = FALSE, kind = FALSE;
        for (int i = 0; i < 0x300; i++) {
            if (!call && Matches64(end + i, kCaOfNoteCall64)) call = end + i + 14;
            depth |= Matches64(end + i, kDepth64v2024);
            mode |= Matches64(end + i, kMode64v2024);
            kind |= Matches64(end + i, kKind64v2024);
        }
        g_xch = (PFNXCH)FindUnique64(ww, kXch64v2024);
        if (call && depth && mode && kind && g_xch) {
            g_caOfNote = (PFNCANOTE)Rel64(call, 1);
            Hook64(end, 5, (void*)HookAtEnd, (void**)&g_atEnd);
        }
    }
#endif
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(h);
        // Test log: only if a file ftnlay.log already exists beside the DLL.
        char path[MAX_PATH]; DWORD n = GetModuleFileNameA(h, path, MAX_PATH);
        if (n > 4 && n < MAX_PATH) { lstrcpyA(path + n - 4, ".log"); if (GetFileAttributesA(path) != INVALID_FILE_ATTRIBUTES) lstrcpyA(g_log, path); }
        Install();
    }
    return TRUE;
}
