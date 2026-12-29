// centerlast.dll - centers the last line of Distribute paragraphs instead of stretching it.
// Inline-hooks WWLIB!LserrFGetLastLineJustification (not exported; found by RVA + exact prologue bytes):
//   LSERR f(ols*, lsparaclient*, lskjust kjust, int, lskalign align, endres, int* pfJustify, lskalign* palignOut)
// Distribute paragraphs reach it with kjust == 1 (live check, FINDINGS.md case 3). For those we answer
// "do not justify, align center". Every other paragraph keeps Word's answer.
#include <windows.h>
#ifdef _M_IX86
#include "../../Native32/hook32.h"
#pragma comment(linker, "/EXPORT:CenterLastConfigure=_CenterLastConfigure@4")
#endif

typedef LONG (WINAPI *PFN)(void*, void*, int, int, int, int, int*, int*);
static PFN g_orig;
static volatile LONG g_enabled = 1;
#ifndef _M_IX86
#define RVA 0x3fce0   // WWLIB 16.0 build of 2026-12 (checked by kPrologue)
static const BYTE kPrologue[15] = {   // push rbx,rbp,rsi,rdi; sub rsp,48h; mov edi,r9d; mov esi,r8d
    0x40,0x53, 0x55, 0x56, 0x57, 0x48,0x83,0xec,0x48, 0x41,0x8b,0xf9, 0x41,0x8b,0xf0 };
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
    BYTE* target = wwlib + RVA;
    __try { if (memcmp(target, kPrologue, sizeof kPrologue) != 0) return FALSE; }   // unknown build: do nothing
    __except (EXCEPTION_EXECUTE_HANDLER) { return FALSE; }
    BYTE* tr = (BYTE*)VirtualAlloc(NULL, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!tr) return FALSE;
    memcpy(tr, target, 15);
    tr[15] = 0xFF; tr[16] = 0x25; *(DWORD*)(tr + 17) = 0;
    *(ULONG_PTR*)(tr + 21) = (ULONG_PTR)(target + 15);
    DWORD old;
    VirtualProtect(tr, 64, PAGE_EXECUTE_READ, &old);
    g_orig = (PFN)tr;
    BYTE patch[15]; patch[0] = 0xFF; patch[1] = 0x25; *(DWORD*)(patch + 2) = 0;
    *(ULONG_PTR*)(patch + 6) = (ULONG_PTR)Hook; patch[14] = 0x90;
    if (!VirtualProtect(target, 15, PAGE_EXECUTE_READWRITE, &old)) { g_orig = NULL; return FALSE; }
    memcpy(target, patch, 15);
    VirtualProtect(target, 15, old, &old);
    FlushInstructionCache(GetCurrentProcess(), target, 15);
    return TRUE;
#endif
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
