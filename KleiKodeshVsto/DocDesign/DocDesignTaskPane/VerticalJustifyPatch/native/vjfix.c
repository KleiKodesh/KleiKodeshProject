// vjfix.c - Word bug: vertical alignment "Justified" + 2 columns + footnotes in a right-to-left section.
// The body runs into the footnotes because PTLS7 (MSPTS70.DLL) spreads each column's slack over the wrong column.
//
// Traced in FINDINGS.md (Case 5). In MSPTS70, function E (justify apply) loops over the section's
// composite columns. For column i it registers a shift band through K(ctx, list, shift, rect*) where
// rect = {u = section.u + sum(width[0..i-1]), v, du = width[i], dv}. The bands are in left-to-right order, but in an RTL
// section column 0 is on the right, so each column's shift lands on the other column's lines.
// Fix: when the section is RTL, mirror each band inside the section: u' = 2*section.u + section.du - u - du.
// Section direction: B (justify info builder) calls FsQuerySectionDetails(ctx, nm, out); out+4 = fswdir
// (4 = RTL). B runs just before E for the same subpage, on the same thread.
//
// FsQuerySectionDetails, E and K are hooked whole (K is called by E only): Native32\hook32.h, Native64\hook64.h. E and K are
// found by byte signatures that match exactly once, FsQuerySectionDetails is an export whose bytes are checked; on any other
// build nothing is changed. Office files on disk are never touched. FINDINGS.md, case 6.
#include <windows.h>
#include <intrin.h>
#ifdef _M_IX86
#include "../../Native32/hook32.h"
#pragma comment(linker, "/EXPORT:VjFixConfigure=_VjFixConfigure@4")
#pragma comment(linker, "/EXPORT:VjFixSuppress=_VjFixSuppress@4")
#pragma comment(linker, "/EXPORT:VjFixRemote=_VjFixRemote@4")
// 16.0.20625, 16.0.20729 and 16.0.17932 (LTSC 2024). E(ctx, wdir, info, ..) and K(ctx, list, shift, rect*) are __fastcall.
static const char* const kE32[] = {
    "55 8b ec 83 ec 50 8b 45 14 53 56 57 33 ff 89 55 ?? 89 38 8b f1 8b 45 10 6a 1e 5a 8b 8e ?? ?? ?? ?? 89 38 8d 45 ?? 50 6a 14",
    "55 8b ec 83 ec 4c 8b 45 14 53 33 db 89 55 ?? 56 89 18 8b 45 10 57 6a 1e 5a 8b f9 89 18 8d 45 ?? 89 5d ?? 50 6a 14",
    "55 8b ec 83 ec 54 8b 45 14 53 8b 5d 10 56 57 8b f1 89 55 ?? 33 c9 6a 1e 89 08 8d 45 ?? 5a 50 89 4d ?? 89 0b" };
static const char kK32[] = "55 8b ec 53 8b da 56 57 8b f9 8b 0b 39 4b 04 75 ?? 6a 1e 5a e8";
static const char kQsd32[] = "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 56 57 a1";
#else
#include "../../Native64/hook64.h"
// The same functions and arguments in 64-bit 16.0.20625, 16.0.20729 and 16.0.17932 (LTSC 2024). len = first bytes, whole
// instructions, that the hook replaces.
typedef struct { const char* sig; int len; } SIG64;
static const SIG64 kE64[] = {
    { "4c 89 4c 24 20 89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f1 48 81 ec 98 00 00 00 4c 8b 7d 7f 45 33 ed "
      "48 8b 5d 77 49 8b f8 44 8b f2 4c 89 6d bf 48 8b f1 4c 89 6d ff 4d 89 2f 4c 8d 45 df 48 8b 89 ?? ?? 00 00 ba 58 02 00 00", 5 },
    { "4c 89 4c 24 20 89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f1 48 81 ec a8 00 00 00 48 8b 5d 7f 45 33 ff "
      "4c 8b 6d 77 49 8b f8 44 8b f2 4c 89 7d b7 48 8b f1 4c 89 7d f7 4c 89 3b 4c 8d 45 d7 48 8b 89 ?? ?? 00 00 ba 58 02 00 00", 5 },
    { "48 8b c4 48 89 58 08 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec b0 00 00 00 4c 8b 75 7f "
      "4c 8d 4d cf 4c 8b 6d 77 45 33 ff 8b f2 4c 89 7d a7 49 8b d8", 7 } };
static const SIG64 kK64[] = {   // 365, LTSC 2024
    { "40 53 55 56 57 41 56 48 83 ec 20 48 8b f1 49 8b e9 8b 0a 45 8b f0 48 8b da 39 4a 04 75 ?? ba 1e 00 00 00", 5 },
    { "48 8b c4 48 89 58 08 48 89 68 10 48 89 70 18 48 89 78 20 41 56 48 83 ec 30 48 8d 72 04 48 8b da 8b 12 49 8b e9 45 8b f0 "
      "39 16 75 ?? 85 d2 78 ?? 81 fa e1 ff ff 7f", 7 } };
static const char* const kQsd64[] = {   // 365, LTSC 2024; "FSCO" = the context's tag
    "48 83 ec 38 48 85 c9 75 ?? 41 b9 99 ff ff ff 41 b8 ?? ?? 00 00 48 8d 15",
    "48 83 ec 38 48 85 c9 74 ?? 81 39 46 53 43 4f 75 ?? 4d 85 c0 74 ?? 48 85 d2 74" };
#endif
typedef int (__stdcall *PFNQSD)(void* ctx, void* nm, int* out);
typedef int (__fastcall *PFNE)(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6);
typedef int (__fastcall *PFNK)(void* ctx, void* list, int shift, int* rect);
static PFNE g_e; static PFNK g_k; static BYTE *g_lo, *g_hi;   // g_lo..g_hi = MSPTS70
static __declspec(thread) const int* t_info;                  // E's info while it runs on this thread
static PFNQSD g_qsd;
static __declspec(thread) int t_wdir;          // fswdir of the section B last queried on this thread
static volatile LONG g_on = 1;                 // 0 = pass through (for A/B tests)
static volatile LONG g_suppress;              // 1 = every band shift is 0: "Justified" lays out like "Top" (snap measures)
static volatile LONG g_mirrored;               // count of bands mirrored (diagnostics)
static int g_installed;

// Pure logic, unit-testable: mirror rect {u,v,du,dv} inside section {u,v,du,dv} when wdir is RTL (4).
__declspec(dllexport) int WINAPI VjFixBand(int* rect, const int* sect, int wdir) {
    if (!rect || !sect || wdir != 4) return 0;
    rect[0] = 2 * sect[0] + sect[2] - rect[0] - rect[2];
    return 1;
}

// Called before K with E's band rect, E's info struct (it starts with the section rect) and the band's shift.
// Returns the shift K gets.
static int __cdecl FixBand(int* rect, const int* sect, int shift) {
    if (g_suppress) return 0;
    if (g_on && VjFixBand(rect, sect, t_wdir)) InterlockedIncrement(&g_mirrored);
    return shift;
}

static int __stdcall HookQsd(void* ctx, void* nm, int* out) {
    BYTE* from = (BYTE*)_ReturnAddress();
    int r = g_qsd(ctx, nm, out);
    if (from >= g_lo && from < g_hi) t_wdir = (r == 0 && out) ? out[1] : 0;   // B is the only caller inside MSPTS70
    return r;
}
static int __fastcall HookE(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6) {
    const int* before = t_info; t_info = info;
    int r = g_e(ctx, wdir, info, a4, a5, a6);
    t_info = before; return r;
}
static int __fastcall HookK(void* ctx, void* list, int shift, int* rect) {
    return g_k(ctx, list, t_info ? FixBand(rect, t_info, shift) : shift, rect);
}

// on: 0 = off, 1 = fix, -1 = only read. Returns: bit 0 = installed; bit 1 = the on/off switch; bit 2 = suppress;
// high word = bands mirrored so far.
__declspec(dllexport) int WINAPI VjFixConfigure(int on) {
    if (on >= 0) InterlockedExchange(&g_on, on ? 1 : 0);
    return (g_installed ? 1 : 0) | (g_on ? 2 : 0) | (g_suppress ? 4 : 0) | (int)((g_mirrored & 0x7FFF) << 16);
}
// 1 = vertical "Justified" adds no space anywhere (layout as "Top"); 0 = normal. Returns VjFixConfigure(-1).
__declspec(dllexport) int WINAPI VjFixSuppress(int on) {
    InterlockedExchange(&g_suppress, on ? 1 : 0);
    return VjFixConfigure(-1);
}
__declspec(dllexport) DWORD WINAPI VjFixRemote(LPVOID p) { return (DWORD)VjFixConfigure((int)(INT_PTR)p); }

static void Install(void) {
    HMODULE m = GetModuleHandleW(L"mspts70.dll");   // no LoadLibrary under the loader lock: inert if not loaded yet
    if (!m) return;
    g_lo = (BYTE*)m; g_hi = g_lo + ((IMAGE_NT_HEADERS*)(g_lo + ((IMAGE_DOS_HEADER*)m)->e_lfanew))->OptionalHeader.SizeOfImage;
    // K last: without it the other two only pass through
#ifdef _M_IX86
    BYTE* e = NULL; for (int i = 0; i < 3 && !e; i++) e = FindUnique32(m, kE32[i]);
    BYTE* k = FindUnique32(m, kK32);
    BYTE* qsd = (BYTE*)GetProcAddress(m, "?FsQuerySectionDetails@PTLS7@@YGJPAUfscontext@1@PBUfssection@1@PAUfssectiondetails@1@@Z");
    if (!e || !k || !qsd || !Matches32(qsd, kQsd32)) return;
    g_installed = Hook32(qsd, 5, -1, (void*)HookQsd, (void**)&g_qsd) && Hook32(e, 6, -1, (void*)HookE, (void**)&g_e)
        && Hook32(k, 6, -1, (void*)HookK, (void**)&g_k);
#else
    BYTE *e = NULL, *k = NULL; int elen = 0, klen = 0;
    for (int i = 0; i < 3 && !e; i++) { e = FindUnique64(m, kE64[i].sig); elen = kE64[i].len; }
    for (int i = 0; i < 2 && !k; i++) { k = FindUnique64(m, kK64[i].sig); klen = kK64[i].len; }
    BYTE* qsd = (BYTE*)GetProcAddress(m, "?FsQuerySectionDetails@PTLS7@@YAJPEAUfscontext@1@PEBUfssection@1@PEAUfssectiondetails@1@@Z");
    if (!e || !k || !qsd || !(Matches64(qsd, kQsd64[0]) || Matches64(qsd, kQsd64[1]))) return;
    g_installed = Hook64(qsd, 7, (void*)HookQsd, (void**)&g_qsd) && Hook64(e, elen, (void*)HookE, (void**)&g_e)
        && Hook64(k, klen, (void*)HookK, (void**)&g_k);
#endif
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
