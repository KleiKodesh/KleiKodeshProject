// hook32.h - what the Word patches need on 32-bit Office (x86): find a function by its bytes, hook it with a 5-byte jump.
// 32-bit code holds absolute addresses, so a signature has wildcards ("??") where the bytes are an address or an offset
// that differs between builds. It must match exactly once in the module's code, else nothing is patched.
// Signatures were made from Microsoft's public symbols (MsWordPatch\FINDINGS.md, case 6).
#pragma once
#ifdef _M_IX86
#include <windows.h>
#include <tlhelp32.h>

static int Hex32(char c) { return c <= '9' ? c - '0' : (c | 32) - 'a' + 10; }

// "55 8b ?? .." -> bytes + mask (1 = must match). Returns the length.
static int ParseSig32(const char* s, BYTE* b, BYTE* m, int max) {
    int n = 0;
    while (*s && n < max) {
        if (*s == ' ') { s++; continue; }
        m[n] = s[0] != '?'; b[n] = m[n] ? (BYTE)(Hex32(s[0]) << 4 | Hex32(s[1])) : 0;
        n++; s += 2;
    }
    return n;
}
static BOOL Matches32(const BYTE* p, const char* sig) {
    BYTE b[160], m[160]; int n = ParseSig32(sig, b, m, sizeof b);
    __try { for (int i = 0; i < n; i++) if (m[i] && p[i] != b[i]) return FALSE; }
    __except (EXCEPTION_EXECUTE_HANDLER) { return FALSE; }
    return n > 0;
}
// The one place in the module's executable sections that matches; NULL if there is none or more than one.
static BYTE* FindUnique32(HMODULE mod, const char* sig) {
    BYTE b[160], m[160]; int n = ParseSig32(sig, b, m, sizeof b);
    IMAGE_NT_HEADERS* nt = (IMAGE_NT_HEADERS*)((BYTE*)mod + ((IMAGE_DOS_HEADER*)mod)->e_lfanew);
    IMAGE_SECTION_HEADER* sec = IMAGE_FIRST_SECTION(nt);
    BYTE* found = NULL;
    for (int s = 0; s < nt->FileHeader.NumberOfSections; s++, sec++) {
        if (!(sec->Characteristics & IMAGE_SCN_MEM_EXECUTE)) continue;
        BYTE* p = (BYTE*)mod + sec->VirtualAddress; DWORD size = sec->Misc.VirtualSize;
        for (DWORD i = 0; i + n <= size; i++) {
            if (p[i] != b[0]) continue;                          // every signature starts with a fixed byte
            int k = 1; while (k < n && (!m[k] || p[i + k] == b[k])) k++;
            if (k == n) { if (found) return NULL; found = p + i; }
        }
    }
    return found;
}

// Hooks target with "jmp rel32". len = whole instructions copied to the trampoline, 5..16 bytes, position independent
// except for one "call rel32" that may be the last of them (callAt = its offset, else -1). *orig is set before the jump
// goes live. Word's other threads are paused while it is written; if one stands inside those bytes it is
// tried again, up to 20 times, and then Word is left as is.
static BOOL Hook32(BYTE* target, int len, int callAt, void* hook, void** orig) {
    if (!target || len < 5 || len > 16) return FALSE;
    BYTE* tr = (BYTE*)VirtualAlloc(NULL, 32, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!tr) return FALSE;
    memcpy(tr, target, len);
    if (callAt >= 0) *(INT32*)(tr + callAt + 1) += (INT32)(target - tr);
    tr[len] = 0xE9; *(INT32*)(tr + len + 1) = (INT32)((target + len) - (tr + len + 5));
    DWORD old, tmp;
    VirtualProtect(tr, 32, PAGE_EXECUTE_READ, &tmp);
    FlushInstructionCache(GetCurrentProcess(), tr, 32);
    if (!VirtualProtect(target, len, PAGE_EXECUTE_READWRITE, &old)) { VirtualFree(tr, 0, MEM_RELEASE); return FALSE; }
    *orig = tr;
    BOOL busy = TRUE;
    for (int tries = 0; busy && tries < 20; tries++) {
        if (tries) Sleep(1);
        HANDLE th[1024]; int n = 0; DWORD me = GetCurrentThreadId(), pid = GetCurrentProcessId();
        HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        busy = snap == INVALID_HANDLE_VALUE;                      // not every thread paused = not written
        if (!busy) {
            THREADENTRY32 te; te.dwSize = sizeof te;
            for (BOOL ok = Thread32First(snap, &te); ok; ok = Thread32Next(snap, &te)) {
                if (te.th32OwnerProcessID != pid || te.th32ThreadID == me) continue;
                if (n == 1024) { busy = TRUE; break; }
                HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT, FALSE, te.th32ThreadID);
                if (!h) continue;
                if (SuspendThread(h) == (DWORD)-1) { CloseHandle(h); continue; }
                th[n++] = h;
                CONTEXT c; c.ContextFlags = CONTEXT_CONTROL;
                if (GetThreadContext(h, &c) && c.Eip > (DWORD)target && c.Eip < (DWORD)(target + len)) busy = TRUE;
            }
            CloseHandle(snap);
        }
        if (!busy) {
            target[0] = 0xE9; *(INT32*)(target + 1) = (INT32)((BYTE*)hook - (target + 5));
            for (int i = 5; i < len; i++) target[i] = 0x90;
        }
        for (int i = 0; i < n; i++) { ResumeThread(th[i]); CloseHandle(th[i]); }
    }
    VirtualProtect(target, len, old, &tmp);
    FlushInstructionCache(GetCurrentProcess(), target, len);
    if (busy) { *orig = NULL; VirtualFree(tr, 0, MEM_RELEASE); return FALSE; }
    return TRUE;
}
#endif
