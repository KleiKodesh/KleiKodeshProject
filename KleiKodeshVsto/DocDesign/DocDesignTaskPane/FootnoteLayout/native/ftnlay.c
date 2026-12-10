// ftnlay.dll - footnote layout options for Word (64-bit Microsoft 365).
//   1. Gap between footnote columns (Word fixes it at 720 twips = 0.5").
//   2. Run-in footnotes: the add-in hides each footnote's final paragraph mark; Word then draws the next
//      footnote's text on the same line once both are in one layout segment. The hook (wwlib!GetCaFromCmnmseg)
//      widens the first note's segment over the joined notes and empties their own segments (no duplicates).
// Hooks wwlib!FserrGetFootnoteColumnInfo, the page-layout callback that returns the footnote columns as
// n entries of {gapBefore, width} in layout units (twips * res / 1440; res = fsclient+0x140, +0x144 if flags & 2).
// The function is found by a unique byte signature in WWLIB; on any other build nothing is patched.
// See FINDINGS.md (MsWordPatch), case 2.
#include <windows.h>

typedef long (*PFNCOLINFO)(void* client, void* nm, ULONG flags, long maxCols, ULONG* dir, int* cols, long* n);
static PFNCOLINFO g_origColInfo;
// WWLIB 16.0.20625: FserrGetFootnoteColumnInfo first 52 bytes (no rip-relative operands).
static const BYTE kColInfoSig[52] = {
    0x48,0x89,0x5c,0x24,0x10,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,
    0x48,0x83,0xec,0x30,0x48,0x8b,0x42,0x10,0x45,0x33,0xff,0x4c,0x8b,0xb4,0x24,0x90,
    0x00,0x00,0x00,0x41,0x8b,0xd9,0x48,0x89,0x44,0x24,0x70,0x41,0x8b,0xe8,0x48,0x8b,
    0xf1,0x45,0x89,0x06 };
#define COLINFO_PROLOGUE 16   // mov [rsp+10h],rbx; push rbp,rsi,rdi,r12,r13,r14,r15

// --- run-in. wwlib!GetCaFromCmnmseg(CA* out, client, CMNM* seg) gives a layout segment's cp range:
// out = {cpFirst +0, cpLim +4, DOD* +8}; footnote doc kind [DOD+0x90] = 0x800. A footnote whose previous footnote
// ends in a hidden paragraph mark is already drawn on that footnote's line (Word walks past a hidden mark), so its
// own segment is made empty (cpFirst = cpLim): no duplicate, no blank line.
static const BYTE kCaSig[] = {
    0x48,0x89,0x5c,0x24,0x08,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,
    0x48,0x8d,0xac,0x24,0x70,0xff,0xff,0xff,0x48,0x81,0xec,0x90,0x01,0x00,0x00,0x49,
    0x8b,0xd8,0x4c,0x8b,0xfa,0x48,0x8b,0xf9,0x45,0x33,0xe4,0x45,0x8b,0xec,0x44,0x89,
    0xa5,0xe0,0x00,0x00,0x00,0x4d,0x8b,0x70,0x10,0x49,0x8b,0xc8 };
#define CA_PROLOGUE 16   // mov [rsp+8],rbx; push rbp,rsi,rdi,r12,r13,r14,r15
typedef void* (*PFNCA)(long* out, void* client, void* seg);
static PFNCA g_origCa;
// XchSafeFetchPdodCp(DOD*, cp, int, CHP* out): fetches one cp with a local CPO (no global fetch state).
static const BYTE kXchSig[] = {
    0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x56,0x41,0x57,0x48,0x8d,0xac,0x24,
    0x60,0xba,0xff,0xff,0xb8,0xa0,0x46,0x00,0x00,0xe8,0x92,0x93,0xd1,0xff,0x48,0x2b,0xe0 };
typedef unsigned short (*PFNXCH)(void* dod, long cp, int f, void* chp);
static PFNXCH g_xch;
// GetNm1(kind, DOD*, cp, int, fsnameclient** out): the layout name of a footnote segment (kind 3), as
// FserrGetFootnoteSegment gets it.
static const BYTE kNmSig[] = {
    0x48,0x83,0xec,0x68,0x4c,0x8b,0xd2,0x44,0x8b,0xd9,0x48,0x8b,0x52,0x10,0x49,0x8b,
    0x4a,0x20,0x8a,0x52,0x4c,0xe8,0x92,0xa1,0x00,0x00,0x4c,0x8b,0x8c,0x24,0x90,0x00,
    0x00,0x00,0x83,0xca,0xff,0x4c,0x89,0x4c,0x24,0x58,0x33,0xc9 };
typedef void (*PFNNM)(int kind, void* dod, long cp, int f, void** out);
static PFNNM g_nm;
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

static long HookColInfo(void* client, void* nm, ULONG flags, long maxCols, ULONG* dir, int* cols, long* n) {
    long hr = g_origColInfo(client, nm, flags, maxCols, dir, cols, n);
    if (hr == 0 && g_gapOn && n && *n >= 2) {
        int res = *(int*)((BYTE*)client + ((flags & 2) ? 0x144 : 0x140));
        FtnLayColumns(cols, *n, res, g_gapTwips);
    }
    return hr;
}

static char g_log[MAX_PATH];
static BYTE* FindUnique(HMODULE m, const BYTE* sig, size_t len);
static void* HookAt(BYTE* target, size_t prologue, void* hook);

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

static void* HookCa(long* out, void* client, void* seg) {
    void* r = g_origCa(out, client, seg);
    if (!g_runIn || !out || out[1] <= out[0]) return r;
    BYTE* dod = *(BYTE**)(out + 2);
    if (!dod || *(DWORD*)(dod + 0x90) != 0x800) return r;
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


// Settings from the add-in. gapTwips < 0 = Word's own gap. Returns a bit mask of installed hooks (1 = columns, 2 = run-in).
__declspec(dllexport) int WINAPI FtnLayConfigure(int gapTwips, int runIn) {
    InterlockedExchange(&g_gapTwips, gapTwips < 0 ? 720 : gapTwips);
    InterlockedExchange(&g_gapOn, gapTwips >= 0);
    InterlockedExchange(&g_runIn, runIn ? 1 : 0);
    return (g_origColInfo ? 1 : 0) | (g_origCa ? 2 : 0);
}

// Test entry for CreateRemoteThread (one argument): low 16 bits = gapTwips + 1 (0 = Word's gap), bit 16 = run-in,
__declspec(dllexport) DWORD WINAPI FtnLayRemote(LPVOID p) {
    INT_PTR v = (INT_PTR)p;
    return (DWORD)FtnLayConfigure((int)(v & 0xFFFF) - 1, (int)((v >> 16) & 1));
}

// Finds sig exactly once in the module's executable sections; NULL if missing or ambiguous.
static BYTE* FindUnique(HMODULE m, const BYTE* sig, size_t len) {
    IMAGE_NT_HEADERS* nt = (IMAGE_NT_HEADERS*)((BYTE*)m + ((IMAGE_DOS_HEADER*)m)->e_lfanew);
    IMAGE_SECTION_HEADER* sec = IMAGE_FIRST_SECTION(nt);
    BYTE* found = NULL;
    for (int s = 0; s < nt->FileHeader.NumberOfSections; s++, sec++) {
        if (!(sec->Characteristics & IMAGE_SCN_MEM_EXECUTE)) continue;
        BYTE* p = (BYTE*)m + sec->VirtualAddress;
        size_t size = sec->Misc.VirtualSize;
        for (size_t i = 0; i + len <= size; i++) {
            if (p[i] == sig[0] && memcmp(p + i, sig, len) == 0) { if (found) return NULL; found = p + i; }
        }
    }
    return found;
}

// 14-byte jmp [rip] at target; trampoline = copied prologue + jmp back. Returns the trampoline.
static void* HookAt(BYTE* target, size_t prologue, void* hook) {
    BYTE* tr = (BYTE*)VirtualAlloc(NULL, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!tr) return NULL;
    memcpy(tr, target, prologue);
    tr[prologue] = 0xFF; tr[prologue + 1] = 0x25; *(DWORD*)(tr + prologue + 2) = 0;
    *(ULONG_PTR*)(tr + prologue + 6) = (ULONG_PTR)(target + prologue);
    DWORD old;
    VirtualProtect(tr, 64, PAGE_EXECUTE_READ, &old);
    BYTE patch[32]; patch[0] = 0xFF; patch[1] = 0x25; *(DWORD*)(patch + 2) = 0;
    *(ULONG_PTR*)(patch + 6) = (ULONG_PTR)hook;
    for (size_t i = 14; i < prologue; i++) patch[i] = 0x90;
    if (!VirtualProtect(target, prologue, PAGE_EXECUTE_READWRITE, &old)) return NULL;
    memcpy(target, patch, prologue);
    VirtualProtect(target, prologue, old, &old);
    FlushInstructionCache(GetCurrentProcess(), target, prologue);
    return tr;
}

static void Install(void) {
    HMODULE ww = GetModuleHandleW(L"wwlib.dll");
    if (!ww) return;
    BYTE* f = FindUnique(ww, kColInfoSig, sizeof kColInfoSig);
    if (f) g_origColInfo = (PFNCOLINFO)HookAt(f, COLINFO_PROLOGUE, (void*)HookColInfo);
    g_xch = (PFNXCH)FindUnique(ww, kXchSig, sizeof kXchSig);
    g_nm = (PFNNM)FindUnique(ww, kNmSig, sizeof kNmSig);
    BYTE* ca = g_xch && g_nm ? FindUnique(ww, kCaSig, sizeof kCaSig) : NULL;
    if (ca) g_origCa = (PFNCA)HookAt(ca, CA_PROLOGUE, (void*)HookCa);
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
