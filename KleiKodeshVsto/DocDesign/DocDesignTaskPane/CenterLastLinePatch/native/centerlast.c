// centerlast.dll - centers the last line of Distribute paragraphs instead of stretching it.
// Inline-hooks WWLIB!LserrFGetLastLineJustification (not exported; found by its bytes, Native32\hook32.h and Native64\hook64.h):
//   LSERR f(ols*, lsparaclient*, lskjust kjust, int, lskalign align, endres, int* pfJustify, lskalign* palignOut)
// Distribute paragraphs reach it with kjust == 1 (live check, FINDINGS.md case 3). For those we answer
// "do not justify, align center". Every other paragraph keeps Word's answer.
#include <windows.h>
#ifdef _M_IX86
#include "../../Native32/hook32.h"
#pragma comment(linker, "/EXPORT:CenterLastConfigure=_CenterLastConfigure@4")
#else
#include "../../Native64/hook64.h"
#endif

typedef LONG (WINAPI *PFN)(void*, void*, int, int, int, int, int*, int*);
static PFN g_orig;
static volatile LONG g_enabled = 1;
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
#else   // 32-bit 16.0.20625 and 20729: push ebp; mov ebp,esp; push esi; call FUseParaClientExtraProp ... ret 20h
static const char kSig32[] =
    "55 8b ec 56 e8 ?? ?? ?? ?? 8b 75 0c 84 c0 74 09 8b ce e8 ?? ?? ?? ?? eb 08 8d 86 ?? 02 00 00 89 30 8b c8 e8 ?? ?? ?? ?? "
    "ff 75 24 ff 75 20 ff 75 1c ff 75 18 ff 75 14 ff 75 10 84 c0 74 0b 56 ff 75 08 e8 ?? ?? ?? ?? eb 07 8b d6 e8 ?? ?? ?? ?? "
    "5e 5d c2 20 00";
// Word 2024 (16.0.17932), no symbols: slot 12 of the line services callback table, the same arguments (FINDINGS.md case 6)
static const char kSig32v2024[] =
    "55 8b ec 83 7d 14 00 8b 4d 24 8b 45 18 56 8b 75 20 89 01 c7 06 00 00 00 00 74 ?? 57 8b 7d 0c 8b cf e8 ?? ?? ?? ?? "
    "84 c0 8b 45 10 74 ?? 83 f8 05 77 ?? ff 24 85";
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
    if (err == 0) CenterLastDecide((int)g_enabled, kjust, pfJustify, palign);
    return err;
}

// Called by the add-in. Returns 1 when the hook is installed (Word build recognised), else 0.
__declspec(dllexport) int WINAPI CenterLastConfigure(int enabled) {
    InterlockedExchange(&g_enabled, enabled ? 1 : 0);
    return g_orig != NULL;
}

static BOOL Install(void) {
    BYTE* wwlib = (BYTE*)GetModuleHandleW(L"wwlib.dll");
    if (!wwlib) return FALSE;
#ifdef _M_IX86
    BYTE* f = FindUnique32((HMODULE)wwlib, kSig32);
    if (f) return Hook32(f, 9, 4, (void*)Hook, (void**)&g_orig);
    return Hook32(FindUnique32((HMODULE)wwlib, kSig32v2024), 7, -1, (void*)Hook, (void**)&g_orig);
#else
    BYTE* f = FindUnique64((HMODULE)wwlib, kSig64);
    if (!f) f = FindUnique64((HMODULE)wwlib, kSig64v2024);
    return Hook64(f, 5, (void*)Hook, (void**)&g_orig);          // unknown build: f is NULL, nothing is written
#endif
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
