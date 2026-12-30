// vjfix.c - Word bug: vertical alignment "Justified" + 2 columns + footnotes in a right-to-left section.
// The body runs into the footnotes because PTLS7 (MSPTS70.DLL) spreads each column's slack over the wrong column.
//
// Traced in FINDINGS.md (Case 5). In MSPTS70, function E (justify apply, first bytes kESig) loops over the section's
// composite columns. For column i it registers a shift band through K(ctx, list, shift, rect*) where
// rect = {u = section.u + sum(width[0..i-1]), v, du = width[i], dv}. The bands are in left-to-right order, but in an RTL
// section column 0 is on the right, so each column's shift lands on the other column's lines.
// Fix: when the section is RTL, mirror each band inside the section: u' = 2*section.u + section.du - u - du.
// Section direction: B (justify info builder, kBSig) calls FsQuerySectionDetails(ctx, nm, out); out+4 = fswdir
// (4 = RTL). B runs just before E for the same subpage, on the same thread.
//
// 64-bit patching: the 5 "call K" sites in E and the "call FsQuerySectionDetails" site in B are redirected (rel32) to thunks in
// a block allocated within 2 GB of MSPTS70. Everything is found by unique byte signatures and verified first; on any
// other build nothing is changed. Office files on disk are never touched.
// 32-bit: K is called by E only, so FsQuerySectionDetails, E and K are hooked whole (Native32\hook32.h).
#include <windows.h>

#ifndef _M_IX86
static const BYTE kESig[] = {   // E prologue (mspts70+0x4861c on 16.0 build traced 2026-12-10)
    0x4c,0x89,0x4c,0x24,0x20,0x89,0x54,0x24,0x10,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,
    0x48,0x8d,0x6c,0x24,0xf1,0x48,0x81,0xec,0x98,0x00,0x00,0x00,0x4c,0x8b,0x7d,0x7f,0x45,0x33,0xed,0x48,0x8b,
    0x5d,0x77,0x49,0x8b,0xf8,0x44,0x8b,0xf2,0x4c,0x89,0x6d,0xbf,0x48,0x8b,0xf1,0x4c,0x89,0x6d,0xff,0x4d,0x89,
    0x2f,0x4c,0x8d,0x45,0xdf,0x48,0x8b,0x89,0x60,0x03,0x00,0x00,0xba,0x58,0x02,0x00,0x00,0x44,0x89,0x2b,0x4c,
    0x89,0x6d,0xef,0xc7,0x45,0xd7,0x1e,0x00,0x00,0x00 };
static const BYTE kBSig[] = {   // B prologue (mspts70+0x497dc)
    0x48,0x89,0x5c,0x24,0x08,0x44,0x89,0x44,0x24,0x18,0x48,0x89,0x54,0x24,0x10,0x55,0x56,0x57,0x41,0x54,0x41,
    0x55,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xb0,0x48,0x81,0xec,0x50,0x01,0x00,0x00,0x45,0x33,0xff,0x45,
    0x8b,0xf0,0x48,0x8b,0xd9,0x4c,0x89,0x7c,0x24,0x50,0x33,0xd2,0x4c,0x89,0x7c,0x24,0x68,0x48,0x8d,0x4d,0x80,
    0x4c,0x89,0x7c,0x24,0x60,0x45,0x8d,0x47,0x68,0x4c,0x89,0x7c,0x24,0x58,0x49,0x8b,0xf1,0x4c,0x89,0x7c,0x24,
    0x40,0x4c,0x89,0x7c,0x24,0x48 };
static const BYTE kKSig[] = {   // K: append {rect, shift} to the band list (mspts70+0xbd174)
    0x40,0x53,0x55,0x56,0x57,0x41,0x56,0x48,0x83,0xec,0x20,0x48,0x8b,0xf1,0x49,0x8b,0xe9,0x8b,0x0a,0x45,0x8b,
    0xf0,0x48,0x8b,0xda,0x39,0x4a,0x04,0x75,0x31,0xba,0x1e,0x00,0x00,0x00 };
static const BYTE kQsdSig[] = { // FsQuerySectionDetails export (mspts70+0x68f70)
    0x48,0x83,0xec,0x38,0x48,0x85,0xc9,0x75,0x31,0x41,0xb9,0x99,0xff,0xff,0xff,0x41,0xb8,0x62,0x01,0x00,0x00 };
static const DWORD kKSites[] = { 0x223, 0x284, 0x2c4, 0x300, 0x374 };  // "call K" offsets in E
static const DWORD kQsdSite = 0x35b;                                    // "call FsQuerySectionDetails" offset in B

#else
#include <intrin.h>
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
typedef int (__stdcall *PFNQSD)(void* ctx, void* nm, int* out);
typedef int (__fastcall *PFNE)(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6);
typedef int (__fastcall *PFNK)(void* ctx, void* list, int shift, int* rect);
static PFNE g_e; static PFNK g_k; static BYTE *g_lo, *g_hi;   // g_lo..g_hi = MSPTS70
static __declspec(thread) const int* t_info;                  // E's info while it runs on this thread
#endif
#ifndef _M_IX86
typedef int (*PFNQSD)(void* ctx, void* nm, int* out);
#endif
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

// Called from the K thunk with E's band rect (r9), E's info struct (rdi; starts with the section rect) and the band's
// shift (r8d). Returns the shift K gets.
static int __cdecl FixBand(int* rect, const int* sect, int shift) {
    if (g_suppress) return 0;
    if (g_on && VjFixBand(rect, sect, t_wdir)) InterlockedIncrement(&g_mirrored);
    return shift;
}

#ifdef _M_IX86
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
#else
static int __cdecl QsdWrap(void* ctx, void* nm, int* out) {
    int r = g_qsd(ctx, nm, out);
    t_wdir = (r == 0 && out) ? out[1] : 0;
    return r;
}
#endif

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

#ifdef _M_IX86
static void Install(void) {
    HMODULE m = GetModuleHandleW(L"mspts70.dll");   // no LoadLibrary under the loader lock: inert if not loaded yet
    if (!m) return;
    BYTE* e = NULL; for (int i = 0; i < 3 && !e; i++) e = FindUnique32(m, kE32[i]);
    BYTE* k = FindUnique32(m, kK32);
    BYTE* qsd = (BYTE*)GetProcAddress(m, "?FsQuerySectionDetails@PTLS7@@YGJPAUfscontext@1@PBUfssection@1@PAUfssectiondetails@1@@Z");
    if (!e || !k || !qsd || !Matches32(qsd, kQsd32)) return;
    g_lo = (BYTE*)m; g_hi = g_lo + ((IMAGE_NT_HEADERS*)(g_lo + ((IMAGE_DOS_HEADER*)m)->e_lfanew))->OptionalHeader.SizeOfImage;
    // K last: without it the other two only pass through
    g_installed = Hook32(qsd, 5, -1, (void*)HookQsd, (void**)&g_qsd) && Hook32(e, 6, -1, (void*)HookE, (void**)&g_e)
        && Hook32(k, 6, -1, (void*)HookK, (void**)&g_k);
}
#else
static BYTE* FindUnique(HMODULE m, const BYTE* sig, size_t len) {
    IMAGE_NT_HEADERS* nt = (IMAGE_NT_HEADERS*)((BYTE*)m + ((IMAGE_DOS_HEADER*)m)->e_lfanew);
    IMAGE_SECTION_HEADER* sec = IMAGE_FIRST_SECTION(nt);
    BYTE* found = NULL;
    for (int s = 0; s < nt->FileHeader.NumberOfSections; s++, sec++) {
        if (!(sec->Characteristics & IMAGE_SCN_MEM_EXECUTE)) continue;
        BYTE* p = (BYTE*)m + sec->VirtualAddress;
        size_t size = sec->Misc.VirtualSize;
        for (size_t i = 0; i + len <= size; i++)
            if (p[i] == sig[0] && memcmp(p + i, sig, len) == 0) { if (found) return NULL; found = p + i; }
    }
    return found;
}

static BYTE* CallTarget(BYTE* site) { return site[0] == 0xE8 ? site + 5 + *(INT32*)(site + 1) : NULL; }

// A block of executable memory within +-1.5 GB of addr (rel32 calls must reach it).
static BYTE* AllocNear(BYTE* addr, SIZE_T size) {
    SYSTEM_INFO si; GetSystemInfo(&si);
    ULONG_PTR g = si.dwAllocationGranularity, base = (ULONG_PTR)addr & ~(g - 1);
    for (ULONG_PTR d = g; d < 0x60000000; d += g) {
        if (base > d) { void* p = VirtualAlloc((void*)(base - d), size, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (p) return (BYTE*)p; }
        void* q = VirtualAlloc((void*)(base + d), size, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (q) return (BYTE*)q;
    }
    return NULL;
}

static BYTE* EmitJmpAbs(BYTE* p, void* to) {   // jmp [rip+0]; dq to
    p[0] = 0xFF; p[1] = 0x25; *(DWORD*)(p + 2) = 0; *(void**)(p + 6) = to; return p + 14;
}

// K thunk: keep rcx/rdx/r9, call FixBand(r9, rdi, r8), r8d = its result, then jump to K.
static BYTE* EmitKThunk(BYTE* p, void* k) {
    static const BYTE pre[] = { 0x51, 0x52, 0x41,0x50, 0x41,0x51, 0x48,0x83,0xEC,0x28,   // push rcx,rdx,r8,r9; sub rsp,28h
                                0x4C,0x89,0xC9, 0x48,0x89,0xFA, 0x48,0xB8 };            // mov rcx,r9; mov rdx,rdi; mov rax,imm64
    static const BYTE post[] = { 0xFF,0xD0, 0x48,0x83,0xC4,0x28, 0x41,0x59, 0x41,0x58, 0x5A, 0x59,
                                 0x41,0x89,0xC0 };                                       // mov r8d,eax
    memcpy(p, pre, sizeof pre); p += sizeof pre;
    *(void**)p = (void*)FixBand; p += 8;
    memcpy(p, post, sizeof post); p += sizeof post;
    return EmitJmpAbs(p, k);
}

static int PatchCall(BYTE* site, BYTE* to) {
    INT64 rel = (INT64)(to - (site + 5));
    if (rel != (INT32)rel) return 0;
    DWORD old;
    if (!VirtualProtect(site + 1, 4, PAGE_EXECUTE_READWRITE, &old)) return 0;
    *(INT32*)(site + 1) = (INT32)rel;
    VirtualProtect(site + 1, 4, old, &old);
    FlushInstructionCache(GetCurrentProcess(), site, 5);
    return 1;
}

static void Install(void) {
    HMODULE m = GetModuleHandleW(L"mspts70.dll");   // no LoadLibrary under the loader lock: inert if not loaded yet
    if (!m) return;
    BYTE* e = FindUnique(m, kESig, sizeof kESig);
    BYTE* b = FindUnique(m, kBSig, sizeof kBSig);
    if (!e || !b) return;
    BYTE* k = CallTarget(e + kKSites[0]);
    if (!k || memcmp(k, kKSig, sizeof kKSig) != 0) return;
    for (int i = 1; i < 5; i++) if (CallTarget(e + kKSites[i]) != k) return;
    BYTE* qsd = CallTarget(b + kQsdSite);
    if (!qsd || memcmp(qsd, kQsdSig, sizeof kQsdSig) != 0) return;
    BYTE* blk = AllocNear(e, 4096);
    if (!blk) return;
    BYTE* kThunk = blk;
    BYTE* qThunk = EmitKThunk(kThunk, k);
    EmitJmpAbs(qThunk, (void*)QsdWrap);
    DWORD old; VirtualProtect(blk, 4096, PAGE_EXECUTE_READ, &old);
    g_qsd = (PFNQSD)qsd;
    if (!PatchCall(b + kQsdSite, qThunk)) return;
    for (int i = 0; i < 5; i++) PatchCall(e + kKSites[i], kThunk);
    g_installed = 1;
}
#endif

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
