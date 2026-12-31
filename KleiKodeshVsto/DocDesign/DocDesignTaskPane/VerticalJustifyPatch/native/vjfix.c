// vjfix.c (in WordPatches32/64.dll) - Word bug: vertical alignment "Justified" + 2 columns + footnotes in a right-to-left section.
// The body runs into the footnotes because PTLS7 (MSPTS70.DLL) spreads each column's slack over the wrong column.
//
// Traced in FINDINGS.md (Case 5). In MSPTS70, function E (justify apply) loops over the section's
// composite columns. For column i it registers a shift band through K(ctx, list, shift, rect*) where
// rect = {u = section.u + sum(width[0..i-1]), v, du = width[i], dv}. The bands are in left-to-right order, but in an RTL
// section column 0 is on the right, so each column's shift lands on the other column's lines.
// Fix: when the section is RTL, mirror each band inside the section: u' = 2*section.u + section.du - u - du.
// Section direction: B (justify info builder) calls FsQuerySectionDetails(ctx, nm, out); out+4 = fswdir
// (4 = RTL). B runs just before E for the same subpage, on the same thread. In 64-bit 16.0.20326 B has that code inlined; there
// the direction is asked when B asks for the section's column list, which it does whenever there are several columns
// (with one column the mirrored band is the band itself).
// 16.0.14334 (LTSC 2021), 16.0.10417 (LTSC 2019) and Word 2016 from an MSI have no MSPTS70: the same engine, with the same fault,
// is inside WWLIB. In Word 2013 it is MSPTLS.DLL (namespace Ptls6).
//
// FsQuerySectionDetails, E and K are hooked whole (K is called by E only): Native\hook32.h, Native\hook64.h. E and K are
// found by byte signatures that match exactly once, FsQuerySectionDetails is an export whose bytes are checked (in WWLIB: what B
// calls, bytes checked too); on any other build nothing is changed. Office files on disk are never touched. FINDINGS.md, case 6.
#include <windows.h>
#include <intrin.h>
#ifdef _M_IX86
#include "../../Native/hook32.h"
#pragma comment(linker, "/EXPORT:VjFixConfigure=_VjFixConfigure@4")
#pragma comment(linker, "/EXPORT:VjFixSuppress=_VjFixSuppress@4")
#pragma comment(linker, "/EXPORT:VjFixRemote=_VjFixRemote@4")
// 16.0.20625, 16.0.20729, 16.0.17932 (LTSC 2024), 16.0.20326 (2021), 16.0.19127 (2016, 2019) and 16.0.20827.
// E(ctx, wdir, info, ..) and K(ctx, list, shift, rect*) are __fastcall.
static const char* const kE32[] = {
    "55 8b ec 83 ec 50 8b 45 14 53 56 57 33 ff 89 55 ?? 89 38 8b f1 8b 45 10 6a 1e 5a 8b 8e ?? ?? ?? ?? 89 38 8d 45 ?? 50 6a 14",
    "55 8b ec 83 ec 4c 8b 45 14 53 33 db 89 55 ?? 56 89 18 8b 45 10 57 6a 1e 5a 8b f9 89 18 8d 45 ?? 89 5d ?? 50 6a 14",
    "55 8b ec 83 ec 54 8b 45 14 53 8b 5d 10 56 57 8b f1 89 55 ?? 33 c9 6a 1e 89 08 8d 45 ?? 5a 50 89 4d ?? 89 0b",
    "55 8b ec 83 ec 54 8b 45 14 53 8b 5d 08 56 8b f1 89 55 ?? 33 c9 89 08 8b 45 10 57 6a 1e 5a 89 08 8d 45 ?? 50",
    "55 8b ec 83 ec 4c 8b 45 14 53 33 db 89 55 ?? 56 8b 75 08 89 18 8b 45 10 57 8b f9 89 5d 08 89 5d ?? 89 18 8d 45 ?? 50 68 58 02 00 00",
    "55 8b ec 83 ec 50 8b 45 14 53 56 57 33 ff 89 55 ?? 89 38 8b f1 8b 45 10 6a 1e 5a 89 7d ?? 89 38 8d 45 ?? 8b 8e ?? ?? ?? ?? 50 6a 14" };
static const char kK32[] = "55 8b ec 53 8b da 56 57 8b f9 8b 0b 39 4b 04 75 ?? 6a 1e 5a e8";
static const char* const kQsd32[] = {   // 365 and LTSC 2024; 16.0.20326 and 19127
    "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 56 57 a1",
    "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 56 a1" };
// The engine inside WWLIB: E, B's call of FsQuerySectionDetails (__fastcall, or __stdcall = std), that function, K.
typedef struct { int rows; const char *e, *ask, *qsd, *k; int qsdLen; BOOL std; } INWW;   // rows: which Word (WordRows); qsdLen: see SIG64
static const char kEWw[] = "55 8b ec 83 ec 5c 8b 45 14 53 8b d9 89 55 ?? 33 c9 56 89 08 8b 45 10 57 6a 1e 5a 89 08 8b f9 8d 45";
static const char kKWw[] = "55 8b ec 53 8b da 56 8b f1 8b 0b 39 4b 04 75 ?? 6a 1e 5a e8";
static const INWW kInWw[] = {   // 16.0.14334, 16.0.10417, 2016 MSI
    { WORD_2021, kEWw, "8b 51 20 8d 85 78 ff ff ff 50 8b cb e8",
      "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 85 c9 0f 84 ?? ?? ?? ?? "
      "81 39 46 53 43 4f", kKWw, 5 },
    { WORD_2019, kEWw, "8b 50 20 8d 8d 78 ff ff ff 51 8b cb e8", "55 8b ec 85 c9 0f 84 ?? ?? ?? ?? 81 39 46 53 43 4f", kKWw, 5 },
    { WORD_2016, "55 8b ec 83 ec 5c 8b 45 14 53 56 57 33 ff 89 55 ?? 89 38 8b d9 8b 45 10 ba 58 02 00 00", "8d 85 70 ff ff ff 50 ff 71 20 53 e8",
      "55 8b ec 8b 45 08 85 c0 74 ?? 81 38 46 53 43 4f 75 ?? 83 7d 10 00",
      "55 8b ec 53 8b da 56 57 8b f9 8b 33 39 73 04 75 ?? 85 f6 78 ?? 6a 1e 5a", 6, TRUE } };
// MSPTLS in 2013: E(ctx, wdir, info, ..) is __stdcall, K(list, shift, rect*) has ctx in ecx.
static const char kE13[] = "55 8b ec 83 ec 5c 8b 45 1c 53 8b 5d 10 33 c9 56 89 08 8b 45 18 57 8b 7d 08 89 08 8b 87 ?? ?? 00 00 68 58 02 00 00",
                  kK13[] = "55 8b ec 53 8b 5d 08 8b 03 56 39 43 04 75 ?? 85 c0 78 ?? 3d e1 ff ff 7f",
                  kQsd13[] = "55 8b ec 8b 45 08 57 85 c0 74 ?? 81 38 46 53 43 4f",
                  kQsd13Name[] = "?FsQuerySectionDetails@Ptls6@@YGJPAUfscontext@1@PBUfssection@1@PAUfssectiondetails@1@@Z";
#define E_WW 6      // first bytes, whole instructions, that the hook replaces
#define K_WW 6
#define E_13 6
#define K_13 7
#define QSD_13 6
#define FIND FindUnique32
#define MATCHES Matches32
#define HOOK(at, len, hook, orig) Hook32(at, len, -1, (void*)(hook), (void**)&(orig))
#else
#include "../../Native/hook64.h"
// The same functions and arguments in the 64-bit builds. len = first bytes, whole instructions, that the hook replaces.
// lists = B does not call FsQuerySectionDetails: the column lists are hooked instead.
typedef struct { const char* sig; int len; BOOL lists; } SIG64;
static const SIG64 kE64[] = {
    { "4c 89 4c 24 20 89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f1 48 81 ec 98 00 00 00 4c 8b 7d 7f 45 33 ed "
      "48 8b 5d 77 49 8b f8 44 8b f2 4c 89 6d bf 48 8b f1 4c 89 6d ff 4d 89 2f 4c 8d 45 df 48 8b 89 ?? ?? 00 00 ba 58 02 00 00", 5 },
    { "4c 89 4c 24 20 89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f1 48 81 ec a8 00 00 00 48 8b 5d 7f 45 33 ff "
      "4c 8b 6d 77 49 8b f8 44 8b f2 4c 89 7d b7 48 8b f1 4c 89 7d f7 4c 89 3b 4c 8d 45 d7 48 8b 89 ?? ?? 00 00 ba 58 02 00 00", 5 },
    { "48 8b c4 48 89 58 08 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec b0 00 00 00 4c 8b 75 7f "
      "4c 8d 4d cf 4c 8b 6d 77 45 33 ff 8b f2 4c 89 7d a7 49 8b d8", 7 },
    { "48 8b c4 48 89 58 18 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec a0 00 00 00 4c 8b 7d 7f "
      "33 c0 48 8b 5d 77 49 8b f0 48 8b f9 48 89 45 c7 4c 8d 45 e7", 7, TRUE },   // 16.0.20326
    { "48 8b c4 48 89 58 18 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec b0 00 00 00 48 8b 45 7f "
      "45 33 ff 4c 8b 75 77 49 8b f8 44 8b ea", 7 },                              // 16.0.19127
    { "4c 89 4c 24 20 89 54 24 10 55 53 56 57 41 54 41 55 41 56 41 57 48 8d 6c 24 f1 48 81 ec 98 00 00 00 4c 8b 7d 7f 33 c0 48 8b 5d 77 "
      "49 8b f8 44 8b f2 48 89 45 bf 48 8b f1 48 89 45 ff 49 89 07 4c 8d 45 df 89 03 ba 58 02 00 00", 5 } };   // 16.0.20827
static const SIG64 kK64[] = {   // 365 and 16.0.20326, LTSC 2024, 16.0.19127
    { "40 53 55 56 57 41 56 48 83 ec 20 48 8b f1 49 8b e9 8b 0a 45 8b f0 48 8b da 39 4a 04 75 ?? ba 1e 00 00 00", 5 },
    { "48 8b c4 48 89 58 08 48 89 68 10 48 89 70 18 48 89 78 20 41 56 48 83 ec 30 48 8d 72 04 48 8b da 8b 12 49 8b e9 45 8b f0 "
      "39 16 75 ?? 85 d2 78 ?? 81 fa e1 ff ff 7f", 7 },
    { "48 8b c4 48 89 58 08 48 89 68 10 48 89 70 18 48 89 78 20 41 56 48 83 ec 20 4c 8b f1 49 8b f1 8b 0a 41 8b e8 48 8b da "
      "39 4a 04 75 ?? ba 1e 00 00 00", 7 } };
static const char* const kQsd64[] = {   // 365, 16.0.20326 and 19127; LTSC 2024; "FSCO" = the context's tag
    "48 83 ec 38 48 85 c9 75 ?? 41 b9 99 ff ff ff 41 b8 ?? ?? 00 00 48 8d 15",
    "48 83 ec 38 48 85 c9 74 ?? 81 39 46 53 43 4f 75 ?? 4d 85 c0 74 ?? 48 85 d2 74" };
// The exports FsQuerySectionBasicColumnList and FsQuerySectionCompositeColumnList in 16.0.20326
static const char kBasic64[] = "40 53 48 83 ec 30 4d 8b d9 48 85 c9 0f 84", kComposite64[] = "48 83 ec 38 48 85 c9";
// The engine inside WWLIB: E, B's call of FsQuerySectionDetails, that function, K.
// b: in 2016 MSI B keeps values in volatile registers over that call, so B itself is hooked.
typedef struct { int rows; const char *e, *ask, *qsd, *k; int qsdLen; const char* b; } INWW;   // rows: which Word (WordRows)
static const char kAskWw[] = "48 89 4d ?? 48 8b 51 28 4c 8d 45 ?? 48 8b cb e8",
                  kQsdWw[] = "48 83 ec 38 45 33 ?? 48 85 c9 0f 84 ?? ?? ?? ?? 81 39 46 53 43 4f";
static const char kKWw[] = "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 18 57 48 83 ec 20 48 8b e9 49 8b f9 8b 0a 41 8b f0 48 8b da "
                           "39 4a 04 75 ?? ba 1e 00 00 00";
static const INWW kInWw[] = {   // 16.0.14334, 16.0.10417, 2016 MSI
    { WORD_2021, "48 8b c4 48 89 58 18 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec b0 00 00 00 48 8b 45 77 "
      "4c 8d 4d c7 4c 8b 65 7f 45 33 ed", kAskWw, kQsdWw, kKWw, 7 },
    { WORD_2019, "48 8b c4 48 89 58 18 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec b0 00 00 00 48 8b 45 7f "
      "4c 8d 4d c7 45 33 e4", kAskWw, kQsdWw, kKWw, 7 },
    { WORD_2016, "48 8b c4 48 89 58 18 4c 89 48 20 89 50 10 55 56 57 41 54 41 55 41 56 41 57 48 8d 68 b1 48 81 ec b0 00 00 00 48 8b 45 7f "
      "45 33 e4 49 8b f8", "81 3b 46 53 43 4f 49 8b 52 28 0f 85 ?? ?? ?? ?? 48 85 d2 0f 84 ?? ?? ?? ?? 4c 8d 45 90 e8",
      "45 33 c9 44 39 4a 04 75 ?? 45 89 08 48 8b 4a 08",
      "48 89 5c 24 08 48 89 74 24 10 57 48 83 ec 20 48 8b da 49 8b f9 8b 12 41 8b f0 39 53 04 75 ?? 81 fa e1 ff ff 7f 76", 0,
      "48 8b c4 48 89 58 08 48 89 70 18 48 89 78 20 89 50 10 55 41 54 41 55 41 56 41 57 48 8d 68 88 48 81 ec 50 01 00 00 "
      "4d 8b e8 48 8b d9 45 33 c0" } };
#define B_WW 7
// MSPTLS in 2013
static const char kE13[] = "4c 8b dc 49 89 5b 08 4d 89 4b 20 89 54 24 10 55 48 8b ec 56 57 41 54 41 55 41 56 41 57 48 81 ec b0 00 00 00 "
                           "48 8b 45 30 4c 8b 75 38 45 33 ed 44 8b fa",
                  kK13[] = "48 89 5c 24 08 48 89 74 24 10 48 89 7c 24 18 55 48 8b ec 48 83 ec 20 48 8b da 8b 12 49 8b f9 41 8b f0 "
                           "39 53 04 75 ?? 85 d2 78 ?? 81 fa e1 ff ff 7f",
                  kQsd13[] = "55 48 8b ec 48 83 ec 20 45 33 c9 4d 8b d0 48 8b c2 48 85 c9 74 ?? 81 39 46 53 43 4f",
                  kQsd13Name[] = "?FsQuerySectionDetails@Ptls6@@YAJPEAUfscontext@1@PEBUfssection@1@PEAUfssectiondetails@1@@Z";
#define E_WW 7      // first bytes, whole instructions, that the hook replaces
#define K_WW 5
#define E_13 7
#define K_13 5
#define QSD_13 8
#define FIND FindUnique64
#define MATCHES Matches64
#define HOOK(at, len, hook, orig) Hook64(at, len, (void*)(hook), (void**)&(orig))
#define HookQsdWw HookQsd        // one calling convention in 64-bit
#define g_qsdWw g_qsd
#endif
typedef int (__stdcall *PFNQSD)(void* ctx, void* nm, int* out);
typedef int (__fastcall *PFNE)(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6);
typedef int (__fastcall *PFNK)(void* ctx, void* list, int shift, int* rect);
static PFNE g_e; static PFNK g_k; static BYTE *g_lo, *g_hi;   // B's calls return to g_lo..g_hi: MSPTS70, MSPTLS, or one place in WWLIB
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

static int Asked(BYTE* from, int r, const int* out) {
    if (from >= g_lo && from < g_hi) t_wdir = (r == 0 && out) ? out[1] : 0;   // B is the only caller inside MSPTS70 and MSPTLS
    return r;
}
static int __stdcall HookQsd(void* ctx, void* nm, int* out) {
    BYTE* from = (BYTE*)_ReturnAddress();
    return Asked(from, g_qsd(ctx, nm, out), out);
}
#ifdef _M_IX86
typedef int (__fastcall *PFNQSDWW)(void* ctx, void* nm, int* out);
static PFNQSDWW g_qsdWw;
static int __fastcall HookQsdWw(void* ctx, void* nm, int* out) {
    BYTE* from = (BYTE*)_ReturnAddress();
    return Asked(from, g_qsdWw(ctx, nm, out), out);
}
#else
typedef int (*PFNLIST)(void* ctx, void* nm, int max, void* cols, int* n);
static PFNLIST g_basic, g_composite;
// g_qsd is the export itself here. It fills 60h bytes.
static void AskWdir(void* from, void* ctx, void* nm) {
    int out[32] = { 0 };
    if ((BYTE*)from >= g_lo && (BYTE*)from < g_hi) t_wdir = g_qsd(ctx, nm, out) == 0 ? out[1] : 0;
}
static int HookBasic(void* ctx, void* nm, int max, void* cols, int* n) {
    AskWdir(_ReturnAddress(), ctx, nm); return g_basic(ctx, nm, max, cols, n);
}
static int HookComposite(void* ctx, void* nm, int max, void* cols, int* n) {
    AskWdir(_ReturnAddress(), ctx, nm); return g_composite(ctx, nm, max, cols, n);
}
// B of 2016 MSI. sects = the page's list of sections, with footnotes: page+18h. A list has its first node at 8, a node the section
// at 28h and the next node at 38h. As in the other builds the last section counts.
typedef int (*PFNB)(void* ctx, int notes, BYTE* page, BYTE* sects, void* a5, void* a6, void* a7, void* a8, void* a9);
static PFNB g_b;
static int HookB(void* ctx, int notes, BYTE* page, BYTE* sects, void* a5, void* a6, void* a7, void* a8, void* a9) {
    int r = g_b(ctx, notes, page, sects, a5, a6, a7, a8, a9), out[32] = { 0 };
    if (r != 0) return r;                                    // E does not run
    if (notes) sects = *(BYTE**)(page + 0x18);
    for (BYTE* n = sects ? *(BYTE**)(sects + 8) : NULL; n; n = *(BYTE**)(n + 0x38)) g_qsd(ctx, *(void**)(n + 0x28), out);
    t_wdir = out[1];
    return r;
}
#endif
static int __fastcall HookE(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6) {
    const int* before = t_info; t_info = info;
    int r = g_e(ctx, wdir, info, a4, a5, a6);
    t_info = before; return r;
}
static int __fastcall HookK(void* ctx, void* list, int shift, int* rect) {
    return g_k(ctx, list, t_info ? FixBand(rect, t_info, shift) : shift, rect);
}
#ifdef _M_IX86
typedef int (__stdcall *PFNE13)(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6);
typedef int (__fastcall *PFNK13)(void* ctx, void* none, void* list, int shift, int* rect);
static PFNE13 g_e13; static PFNK13 g_k13;
static int __stdcall HookE13(void* ctx, int wdir, const int* info, void* a4, void* a5, void* a6) {
    const int* before = t_info; t_info = info;
    int r = g_e13(ctx, wdir, info, a4, a5, a6);
    t_info = before; return r;
}
static int __fastcall HookK13(void* ctx, void* none, void* list, int shift, int* rect) {
    return g_k13(ctx, none, list, t_info ? FixBand(rect, t_info, shift) : shift, rect);
}
#else
#define HookE13 HookE        // one calling convention in 64-bit
#define HookK13 HookK
#define g_e13 g_e
#define g_k13 g_k
#endif

// on: 0 = off, 1 = fix, -1 = only read. Returns: bit 0 = installed; bit 1 = the on/off switch; bit 2 = suppress;
// high word = bands mirrored so far.
static void Install(void);
__declspec(dllexport) int WINAPI VjFixConfigure(int on) {
    static volatile LONG tried; if (!InterlockedExchange(&tried, 1)) Install();     // the first call hooks Word
    if (on >= 0) InterlockedExchange(&g_on, on ? 1 : 0);
    return (g_installed ? 1 : 0) | (g_on ? 2 : 0) | (g_suppress ? 4 : 0) | (int)((g_mirrored & 0x7FFF) << 16);
}
// 1 = vertical "Justified" adds no space anywhere (layout as "Top"); 0 = normal. Returns VjFixConfigure(-1).
__declspec(dllexport) int WINAPI VjFixSuppress(int on) {
    InterlockedExchange(&g_suppress, on ? 1 : 0);
    return VjFixConfigure(-1);
}
__declspec(dllexport) DWORD WINAPI VjFixRemote(LPVOID p) { return (DWORD)VjFixConfigure((int)(INT_PTR)p); }

// Word without MSPTS70: the engine inside WWLIB. FALSE = this WWLIB has none that is known.
static BOOL InstallInWw(void) {
    HMODULE ww = GetModuleHandleW(L"wwlib.dll");
    if (!ww) return FALSE;
    int rows = WordRows(ww);                                                 // Word 2013: none of these, WWLIB is not searched
    for (int i = 0; i < ARRAYSIZE(kInWw); i++) {
        const INWW* w = &kInWw[i];
        if (!(w->rows & rows)) continue;
        BYTE *e = FIND(ww, w->e), *ask = e ? FIND(ww, w->ask) : NULL, *k = ask ? FIND(ww, w->k) : NULL;
        if (!k) continue;
        BYTE* back = ask + (lstrlenA(w->ask) + 1) / 3 + 4;                    // where B's call returns
        BYTE* qsd = back + *(INT32*)(back - 4);
        if (!MATCHES(qsd, w->qsd)) continue;
        g_lo = back; g_hi = back + 1;
        BOOL dir;
#ifdef _M_IX86
        dir = w->std ? HOOK(qsd, w->qsdLen, HookQsd, g_qsd) : HOOK(qsd, w->qsdLen, HookQsdWw, g_qsdWw);
#else
        if (w->b) {
            BYTE* b = FIND(ww, w->b);
            if (!b) continue;
            g_qsd = (PFNQSD)qsd;
            dir = HOOK(b, B_WW, HookB, g_b);
        } else dir = HOOK(qsd, w->qsdLen, HookQsd, g_qsd);
#endif
        g_installed = dir && HOOK(e, E_WW, HookE, g_e) && HOOK(k, K_WW, HookK, g_k);
        return TRUE;
    }
    return FALSE;
}

// B's calls come from all of m.
static void Range(HMODULE m) {
    g_lo = (BYTE*)m; g_hi = g_lo + ((IMAGE_NT_HEADERS*)(g_lo + ((IMAGE_DOS_HEADER*)m)->e_lfanew))->OptionalHeader.SizeOfImage;
}

// Word 2013
static void InstallIn13(void) {
    HMODULE m = GetModuleHandleW(L"msptls.dll");   // loaded by the add-in, as MSPTS70
    if (!m) return;
    BYTE *e = FIND(m, kE13), *k = FIND(m, kK13), *qsd = (BYTE*)GetProcAddress(m, kQsd13Name);
    if (!e || !k || !qsd || !MATCHES(qsd, kQsd13)) return;
    Range(m);
    g_installed = HOOK(qsd, QSD_13, HookQsd, g_qsd) && HOOK(e, E_13, HookE13, g_e13) && HOOK(k, K_13, HookK13, g_k13);
}

static void Install(void) {
    HMODULE m = GetModuleHandleW(L"mspts70.dll");   // no LoadLibrary under the loader lock: the add-in loads it before this DLL
    if (!m) { if (!InstallInWw()) InstallIn13(); return; }
    Range(m);
    // K last: without it the other two only pass through
#ifdef _M_IX86
    BYTE* e = NULL; for (int i = 0; i < ARRAYSIZE(kE32) && !e; i++) e = FindUnique32(m, kE32[i]);
    BYTE* k = FindUnique32(m, kK32);
    BYTE* qsd = (BYTE*)GetProcAddress(m, "?FsQuerySectionDetails@PTLS7@@YGJPAUfscontext@1@PBUfssection@1@PAUfssectiondetails@1@@Z");
    if (!e || !k || !qsd || !(Matches32(qsd, kQsd32[0]) || Matches32(qsd, kQsd32[1]))) return;
    g_installed = Hook32(qsd, 5, -1, (void*)HookQsd, (void**)&g_qsd) && Hook32(e, 6, -1, (void*)HookE, (void**)&g_e)
        && Hook32(k, 6, -1, (void*)HookK, (void**)&g_k);
#else
    BYTE *e = NULL, *k = NULL; int elen = 0, klen = 0; BOOL lists = FALSE;
    for (int i = 0; i < ARRAYSIZE(kE64) && !e; i++) { e = FindUnique64(m, kE64[i].sig); elen = kE64[i].len; lists = kE64[i].lists; }
    for (int i = 0; i < ARRAYSIZE(kK64) && !k; i++) { k = FindUnique64(m, kK64[i].sig); klen = kK64[i].len; }
    BYTE* qsd = (BYTE*)GetProcAddress(m, "?FsQuerySectionDetails@PTLS7@@YAJPEAUfscontext@1@PEBUfssection@1@PEAUfssectiondetails@1@@Z");
    if (!e || !k || !qsd || !(Matches64(qsd, kQsd64[0]) || Matches64(qsd, kQsd64[1]))) return;
    BOOL dir;
    if (lists) {
        BYTE* basic = (BYTE*)GetProcAddress(m, "?FsQuerySectionBasicColumnList@PTLS7@@YAJPEAUfscontext@1@PEBUfssection@1@JPEAUfstrackdescription@1@PEAJ@Z");
        BYTE* comp = (BYTE*)GetProcAddress(m, "?FsQuerySectionCompositeColumnList@PTLS7@@YAJPEAUfscontext@1@PEBUfssection@1@JPEAUfscompositecolumndescription@1@PEAJ@Z");
        if (!Matches64(basic, kBasic64) || !Matches64(comp, kComposite64)) return;
        g_qsd = (PFNQSD)qsd;
        dir = Hook64(basic, 6, (void*)HookBasic, (void**)&g_basic) && Hook64(comp, 7, (void*)HookComposite, (void**)&g_composite);
    } else dir = Hook64(qsd, 7, (void*)HookQsd, (void**)&g_qsd);
    g_installed = dir && Hook64(e, elen, (void*)HookE, (void**)&g_e)
        && Hook64(k, klen, (void*)HookK, (void**)&g_k);
#endif
}

