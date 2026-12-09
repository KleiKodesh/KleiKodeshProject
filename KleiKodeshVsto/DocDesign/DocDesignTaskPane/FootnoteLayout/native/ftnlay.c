// ftnlay.dll - footnote layout options for Word (64-bit Microsoft 365).
//   1. Gap between footnote columns (Word fixes it at 720 twips = 0.5").
//   (2. Run-in footnotes - in progress.)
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

// Settings from the add-in. gapTwips < 0 = Word's own gap. Returns a bit mask of installed hooks (1 = columns).
__declspec(dllexport) int WINAPI FtnLayConfigure(int gapTwips, int runIn) {
    InterlockedExchange(&g_gapTwips, gapTwips < 0 ? 720 : gapTwips);
    InterlockedExchange(&g_gapOn, gapTwips >= 0);
    InterlockedExchange(&g_runIn, runIn ? 1 : 0);
    return g_origColInfo ? 1 : 0;
}

// Test entry for CreateRemoteThread (one argument): low 16 bits = gapTwips + 1 (0 = Word's gap), bit 16 = run-in.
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
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
