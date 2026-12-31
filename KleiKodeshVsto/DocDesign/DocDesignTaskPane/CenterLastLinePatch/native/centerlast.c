// centerlast.c (in WordPatches32/64.dll) - centers the last line of Distribute paragraphs instead of stretching it.
// Inline-hooks WWLIB!LserrFGetLastLineJustification (not exported; found by its bytes, Native\hook32.h and Native\hook64.h):
//   LSERR f(ols*, lsparaclient*, lskjust kjust, int, lskalign align, endres, int* pfJustify, lskalign* palignOut)
// Distribute paragraphs reach it with kjust == 1 (live check, FINDINGS.md case 3). For those we answer
// "do not justify, align center". Every other paragraph keeps Word's answer.
#include <windows.h>
#ifdef _M_IX86
#include "../../Native/hook32.h"
#pragma comment(linker, "/EXPORT:CenterLastConfigure=_CenterLastConfigure@4")
#else
#include "../../Native/hook64.h"
#endif

typedef LONG (WINAPI *PFN)(void*, void*, int, int, int, int, int*, int*);
static PFN g_orig;
static int g_pcKjust;                                          // Word 2013: where the paraclient (argument 1) holds the real kjust
static volatile LONG g_enabled = 1;
static BOOL Install(void);
#ifndef _M_IX86
// 64-bit 16.0.20625 and 20729: push rbx,rbp,rsi,rdi; sub rsp,48h; call FUseParaClientExtraProp ... the paraclient's own flag, then
// the rest of the arguments go on to the function that decides
static const char kSig64[] =
    "40 53 55 56 57 48 83 ec 48 41 8b f9 41 8b f0 48 8b da 48 8b e9 e8 ?? ?? ?? ?? 84 c0 74 0a 48 8b cb e8 ?? ?? ?? ?? eb 0a "
    "48 8d 83 ?? 03 00 00 48 89 18 48 8b c8 e8 ?? ?? ?? ?? 84 c0 44 8b cf 48 8b 84 24 a8 00 00 00 44 8b c6 48 89 44 24 38 48 8b d3";
// Word 2024 (16.0.17932), no symbols: slot 12 of the line services callback table, the same arguments
static const char kSig64v2024[] =
    "48 89 5c 24 08 48 89 74 24 10 57 48 83 ec 20 48 8b 4c 24 68 41 8b d8 48 8b 7c 24 60 48 8b f2 8b 44 24 50 89 01 "
    "c7 07 00 00 00 00 45 85 c9 0f 84 ?? ?? ?? ?? 0f b6 05";
// Other builds, the same slot and arguments: which Word (WordRows), how many bytes the hook replaces. Word 2013: in compatibility mode 15
// kjust is always 4 here; Word's own code (cold, the target of the "jne" at coldAt) reads the real one from the paraclient, argument 1.
static const struct { int rows; const char* sig; int len; const char* cold; int coldAt, pcKjust; } kMore[] = {
    // 16.0.20827: as 20625 and 20729, the "no extra properties" part moved out of line
    { WORD_NEW, "40 53 55 56 57 48 83 ec 48 41 8b f9 41 8b f0 48 8b da 48 8b e9 e8 ?? ?? ?? ?? 84 c0 74 5e 48 8b cb e8 ?? ?? ?? ?? 48 8b c8 e8 "
      "?? ?? ?? ?? 84 c0 44 8b cf 48 8b 84 24 a8 00 00 00 44 8b c6 48 89 44 24 38 48 8b d3", 5 },
    // 16.0.20326 (2021 retail)
    { WORD_NEW, "40 53 55 56 57 48 83 ec 48 48 8b e9 41 8b f9 48 8d 8a f0 02 00 00 41 8b f0 48 89 11 48 8b da e8 ?? ?? ?? ?? 84 c0 44 8b cf "
      "48 8b 84 24 a8 00 00 00 44 8b c6 48 89 44 24 38 48 8b d3", 5 },
    // 16.0.19127 (2019 and 2016 retail)
    { WORD_NEW, "48 8b c4 48 89 58 08 48 89 68 10 48 89 70 18 48 89 78 20 41 54 41 56 41 57 48 83 ec 40 41 8b d9 41 8b f8 48 8b f2 48 8b e9 "
      "e8 ?? ?? ?? ?? 84 c0 75 5d 48 8b 84 24 98 00 00 00", 7 },
    // 16.0.14334 (LTSC 2021)
    { WORD_2021, "48 8b 4c 24 40 4c 8b 54 24 38 8b 44 24 28 89 01 41 83 22 00 45 85 c9 75 03 33 c0 c3", 5 },
    // 16.0.10417 (LTSC 2019)
    { WORD_2019, "48 89 5c 24 08 48 89 74 24 10 57 48 83 ec 20 48 8b 4c 24 68 41 8b d8 48 8b 7c 24 60 48 8b f2 8b 44 24 50 89 01 83 27 00 45 85 c9 75 "
      "12 48 8b 5c 24 30 33 c0 48 8b 74 24 38 48 83 c4 20 5f c3", 5 },
    // 16.0.5569 (2016 MSI)
    { WORD_2016, "48 89 5c 24 08 48 89 74 24 10 57 48 83 ec 20 48 8b 4c 24 68 41 8b d8 48 8b 7c 24 60 48 8b f2 8b 44 24 50 89 01 83 27 00 45 85 c9 0f 85 "
      "?? ?? ?? ?? 48 8b 5c 24 30 33 c0 48 8b 74 24 38", 5 },
    // 15.0.5603 and 5589 (2013 retail and MSI)
    { WORD_2013, "48 89 5c 24 08 48 89 7c 24 10 55 48 8b ec 48 83 ec 20 48 8b 54 24 68 8b 44 24 50 48 8b 5c 24 60 89 02 83 23 00 48 8b f9 45 85 c9 0f 85", 5,
      "48 8b 49 10 e8 ?? ?? ?? ?? ba 01 00 00 00 84 c0 8b 87 c8 00 00 00", 43, 0xc8 },
};
#else   // 32-bit 16.0.20625 and 20729: push ebp; mov ebp,esp; push esi; call FUseParaClientExtraProp ... ret 20h
static const char kSig32[] =
    "55 8b ec 56 e8 ?? ?? ?? ?? 8b 75 0c 84 c0 74 09 8b ce e8 ?? ?? ?? ?? eb 08 8d 86 ?? 02 00 00 89 30 8b c8 e8 ?? ?? ?? ?? "
    "ff 75 24 ff 75 20 ff 75 1c ff 75 18 ff 75 14 ff 75 10 84 c0 74 0b 56 ff 75 08 e8 ?? ?? ?? ?? eb 07 8b d6 e8 ?? ?? ?? ?? "
    "5e 5d c2 20 00";
// Word 2024 (16.0.17932), no symbols: slot 12 of the line services callback table, the same arguments (FINDINGS.md case 6)
static const char kSig32v2024[] =
    "55 8b ec 83 7d 14 00 8b 4d 24 8b 45 18 56 8b 75 20 89 01 c7 06 00 00 00 00 74 ?? 57 8b 7d 0c 8b cf e8 ?? ?? ?? ?? "
    "84 c0 8b 45 10 74 ?? 83 f8 05 77 ?? ff 24 85";
// Other builds, the same slot and arguments: which Word (WordRows), how many bytes the hook replaces and where a call stands in them
// (-1 = none). 2016 MSI and 2013 differ only in the cold part (the target of the "jne" at coldAt). Word 2013: in compatibility mode 15 kjust is
// always 4 here; Word's own code reads the real one from the paraclient, argument 1.
static const struct { int rows; const char* sig; int len, callAt; const char* cold; int coldAt, pcKjust; } kMore[] = {
    // 16.0.20827: FUseParaClientExtraProp and the callback itself compiled in
    { WORD_NEW, "55 8b ec a0 ?? ?? ?? ?? 84 c0 0f 88 ?? ?? ?? ?? 0f 95 c0 57 8b 7d 0c 84 c0 0f 84 ?? ?? ?? ?? 8b cf e8 ?? ?? ?? ?? 83 c0 10 8b c8 89 38 e8",
      8, -1 },
    // 16.0.20326 (2021 retail)
    { WORD_NEW, "55 8b ec 83 e4 f8 51 56 8b 75 0c 8d 8e 5c 02 00 00 89 31 e8 ?? ?? ?? ?? ff 75 24 ff 75 20 ff 75 1c ff 75 18 ff 75 14 ff 75 10 "
      "84 c0 74 0b 56 ff 75 08 e8 ?? ?? ?? ?? eb 07 8b d6 e8 ?? ?? ?? ?? 5e 8b e5 5d c2 20 00", 6, -1 },
    // 16.0.19127 (2019 and 2016 retail)
    { WORD_NEW, "55 8b ec e8 ?? ?? ?? ?? 84 c0 74 47 56 57 ff 75 24 8b 7d 20 57 ff 75 1c ff 75 18 ff 75 14 ff 75 10 ff 75 0c ff 75 08 e8 ?? ?? ?? ?? "
      "8b f0 e8", 8, 3 },
    // 16.0.14334 (LTSC 2021)
    { WORD_2021, "55 8b ec 8b 4d 24 8b 45 18 89 01 8b 4d 20 83 21 00 83 7d 14 00 75 06 33 c0 5d c2 20 00", 6, -1 },
    // 16.0.10417 (LTSC 2019)
    { WORD_2019, "55 8b ec 8b 4d 24 8b 45 18 56 8b 75 20 89 01 83 26 00 83 7d 14 00 75 07 33 c0 5e 5d c2 20 00", 6, -1 },
    // 16.0.5569 (2016 MSI)
    { WORD_2016, "55 8b ec 8b 4d 24 8b 45 18 56 8b 75 20 89 01 83 26 00 83 7d 14 00 0f 85 ?? ?? ?? ?? 33 c0 5e 5d c2 20 00", 6, -1,
      "57 8b 7d 0c ff 37 e8 ?? ?? ?? ?? 33 c9 41 84 c0 8b 45 10", 22, 0 },
    // 15.0.5603 and 5589 (2013 retail and MSI)
    { WORD_2013, "55 8b ec 8b 4d 24 8b 45 18 56 8b 75 20 89 01 83 26 00 83 7d 14 00 0f 85 ?? ?? ?? ?? 33 c0 5e 5d c2 20 00", 6, -1,
      "57 8b 7d 08 ff 77 08 e8 ?? ?? ?? ?? 33 c9 41 84 c0 8b 87 a8 00 00 00", 22, 0xa8 },
};
#endif
#define LSKJ_DISTRIBUTE 1
#define LSKALIGN_CENTER 1

// Pure decision, exported for unit tests. Returns 1 when it changed the answer.
__declspec(dllexport) int CenterLastDecide(int enabled, int kjust, int* pfJustify, int* palign) {
    if (!enabled || kjust != LSKJ_DISTRIBUTE || !pfJustify || !palign) return 0;
    *pfJustify = 0; *palign = LSKALIGN_CENTER;
    return 1;
}

static LONG WINAPI Hook(void* ols, void* pc, int kjust, int a4, int align, int endres, int* pfJustify, int* palign) {
    LONG err = g_orig(ols, pc, kjust, a4, align, endres, pfJustify, palign);
    if (g_pcKjust) kjust = *(int*)((BYTE*)ols + g_pcKjust);
    if (err == 0) CenterLastDecide((int)g_enabled, kjust, pfJustify, palign);
    return err;
}

// Called by the add-in. Returns 1 when the hook is installed (Word build recognised), else 0.
__declspec(dllexport) int WINAPI CenterLastConfigure(int enabled) {
    static volatile LONG tried; if (!InterlockedExchange(&tried, 1)) Install();     // the first call hooks Word
    InterlockedExchange(&g_enabled, enabled ? 1 : 0);
    return g_orig != NULL;
}

#ifdef _M_IX86
#define FIND FindUnique32
#define MATCHES Matches32
#define HOOK_ROW(f, r) Hook32(f, (r).len, (r).callAt, (void*)Hook, (void**)&g_orig)
#else
#define FIND FindUnique64
#define MATCHES Matches64
#define HOOK_ROW(f, r) Hook64(f, (r).len, (void*)Hook, (void**)&g_orig)
#endif
static BOOL Install(void) {
    HMODULE w = GetModuleHandleW(L"wwlib.dll");
    if (!w) return FALSE;
    int rows = WordRows(w); BYTE* f = NULL;
    if (rows & WORD_NEW) {
#ifdef _M_IX86
        if ((f = FIND(w, kSig32)) != NULL) return Hook32(f, 9, 4, (void*)Hook, (void**)&g_orig);
        if ((f = FIND(w, kSig32v2024)) != NULL) return Hook32(f, 7, -1, (void*)Hook, (void**)&g_orig);
#else
        if ((f = FIND(w, kSig64)) == NULL) f = FIND(w, kSig64v2024);
        if (f) return Hook64(f, 5, (void*)Hook, (void**)&g_orig);
#endif
    }
    for (int i = 0; i < (int)(sizeof kMore / sizeof *kMore); i++) {
        if (!(rows & kMore[i].rows) || (f = FIND(w, kMore[i].sig)) == NULL) continue;
        if (kMore[i].cold) { BYTE* p = f + kMore[i].coldAt; if (!MATCHES(p + 6 + *(INT32*)(p + 2), kMore[i].cold)) continue; }
        g_pcKjust = kMore[i].pcKjust;
        return HOOK_ROW(f, kMore[i]);
    }
    return FALSE;                                               // unknown build: nothing is written
}

