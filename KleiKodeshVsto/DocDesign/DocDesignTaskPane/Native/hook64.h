// hook64.h - what the Word patches need on 64-bit Office (x64): find a function by its bytes, hook it with a 5-byte jump.
// The 64-bit twin of Native32\hook32.h. A signature has wildcards ("??") where the bytes are a displacement or an offset
// that differs between builds. It must match exactly once in the module's code, else nothing is patched.
#pragma once
#ifdef _M_X64
#include <windows.h>
#include <tlhelp32.h>

static int Hex64(char c) { return c <= '9' ? c - '0' : (c | 32) - 'a' + 10; }

// "48 8b ?? .." -> bytes + mask (1 = must match). Returns the length, 0 if the signature is longer than max.
static int ParseSig64(const char* s, BYTE* b, BYTE* m, int max) {
    int n = 0;
    while (*s) {
        if (*s == ' ') { s++; continue; }
        if (n == max) return 0;
        m[n] = s[0] != '?'; b[n] = m[n] ? (BYTE)(Hex64(s[0]) << 4 | Hex64(s[1])) : 0;
        n++; s += 2;
    }
    return n;
}
static BOOL Matches64(const BYTE* p, const char* sig) {
    BYTE b[256], m[256]; int n = ParseSig64(sig, b, m, sizeof b);
    if (!p) return FALSE;
    __try { for (int i = 0; i < n; i++) if (m[i] && p[i] != b[i]) return FALSE; }
    __except (EXCEPTION_EXECUTE_HANDLER) { return FALSE; }
    return n > 0;
}
// The one place in the module's executable sections that matches; NULL if there is none or more than one.
static BYTE* FindUnique64(HMODULE mod, const char* sig) {
    BYTE b[256], m[256]; int n = ParseSig64(sig, b, m, sizeof b);
    if (!mod || !n || !m[0]) return NULL;                        // every signature starts with a fixed byte
    IMAGE_NT_HEADERS* nt = (IMAGE_NT_HEADERS*)((BYTE*)mod + ((IMAGE_DOS_HEADER*)mod)->e_lfanew);
    IMAGE_SECTION_HEADER* sec = IMAGE_FIRST_SECTION(nt);
    BYTE* found = NULL;
    for (int s = 0; s < nt->FileHeader.NumberOfSections; s++, sec++) {
        if (!(sec->Characteristics & IMAGE_SCN_MEM_EXECUTE)) continue;
        BYTE* p = (BYTE*)mod + sec->VirtualAddress; DWORD size = sec->Misc.VirtualSize;
        for (DWORD i = 0; i + n <= size; i++) {
            if (p[i] != b[0]) continue;
            int k = 1; while (k < n && (!m[k] || p[i + k] == b[k])) k++;
            if (k == n) { if (found) return NULL; found = p + i; }
        }
    }
    return found;
}
// Which signature rows can fit this wwlib.dll: a scan of the whole DLL for a row of another Word is wasted time. The file version is read from
// the version resource in memory (safe in DllMain). Only leaves rows out: a row still has to match. A version not listed gets all rows.
#define WORD_2013 1                                              // 15.0
#define WORD_2016 2                                              // 16.0 below 10000 (MSI)
#define WORD_2019 4                                              // 16.0.10417 (volume)
#define WORD_2021 8                                              // 16.0.14334 (LTSC)
#define WORD_NEW 16                                              // 16.0.17000 and later (365, retail, LTSC 2024)
#define WORD_ANY 31
static __inline int WordRows(HMODULE mod) {
    __try {
        IMAGE_DATA_DIRECTORY d = ((IMAGE_NT_HEADERS*)((BYTE*)mod + ((IMAGE_DOS_HEADER*)mod)->e_lfanew))->OptionalHeader.DataDirectory[2];
        BYTE* res = (BYTE*)mod + d.VirtualAddress; DWORD at = 0;
        if (!d.VirtualAddress) return WORD_ANY;
        for (int level = 0; level < 3; level++) {                // type 16 (version), then the first name, then the first language
            IMAGE_RESOURCE_DIRECTORY* dir = (IMAGE_RESOURCE_DIRECTORY*)(res + at);
            IMAGE_RESOURCE_DIRECTORY_ENTRY* e = (IMAGE_RESOURCE_DIRECTORY_ENTRY*)(dir + 1);
            int n = dir->NumberOfNamedEntries + dir->NumberOfIdEntries, i = 0;
            if (level == 0) while (i < n && e[i].Name != 16) i++;
            if (i >= n) return WORD_ANY;
            at = e[i].OffsetToData & 0x7fffffff;
        }
        IMAGE_RESOURCE_DATA_ENTRY* data = (IMAGE_RESOURCE_DATA_ENTRY*)(res + at);
        DWORD* v = (DWORD*)((BYTE*)mod + data->OffsetToData + 40);   // VS_FIXEDFILEINFO: after 6 bytes, L"VS_VERSION_INFO" and padding
        if (data->Size < 40 + 16 || v[0] != 0xFEEF04BD) return WORD_ANY;
        DWORD build = v[3] >> 16;
        if (v[2] == 0x000F0000) return WORD_2013;
        if (v[2] != 0x00100000) return WORD_ANY;
        return build < 10000 ? WORD_2016 : build == 10417 ? WORD_2019 : build == 14334 ? WORD_2021 : build >= 17000 ? WORD_NEW : WORD_ANY;
    } __except (EXCEPTION_EXECUTE_HANDLER) { return WORD_ANY; }
}

// Where the "call rel32" (or "lea r, [rip+x]" with skip = 3) at p leads.
static BYTE* Rel64(BYTE* p, int skip) { return p + skip + 4 + *(INT32*)(p + skip); }

// Memory a "jmp rel32" at target reaches: the nearest free 64 KB slot, below or above, within 1.5 GB.
static BYTE* AllocNear64(BYTE* target) {
    const ULONG_PTR g = 0x10000, t = (ULONG_PTR)target & ~(g - 1);
    for (ULONG_PTR d = g; d < 0x60000000; d += g) {
        void* p = t > d ? VirtualAlloc((void*)(t - d), 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE) : NULL;
        if (!p) p = VirtualAlloc((void*)(t + d), 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
        if (p) return (BYTE*)p;
    }
    return NULL;
}
static void JmpAbs64(BYTE* p, void* to) { p[0] = 0xFF; p[1] = 0x25; *(DWORD*)(p + 2) = 0; *(void**)(p + 6) = to; }

// Hooks target with "jmp rel32" to a "jmp [rip]" beside the trampoline. len = whole instructions copied to the trampoline,
// 5..24 bytes, position independent: no rip-relative operand, no relative jump or call. *orig is set before the jump goes
// live. Word's other threads are paused while it is written; if one stands inside those bytes it is tried again, up to
// 20 times, and then Word is left as is.
static BOOL Hook64(BYTE* target, int len, void* hook, void** orig) {
    if (!target || len < 5 || len > 24) return FALSE;
    BYTE* tr = AllocNear64(target);                               // +0 trampoline, +40 way to the hook
    if (!tr) return FALSE;
    memcpy(tr, target, len); JmpAbs64(tr + len, target + len);
    JmpAbs64(tr + 40, hook);
    DWORD old, tmp;
    VirtualProtect(tr, 64, PAGE_EXECUTE_READ, &tmp);
    FlushInstructionCache(GetCurrentProcess(), tr, 64);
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
                if (GetThreadContext(h, &c) && c.Rip > (DWORD64)target && c.Rip < (DWORD64)(target + len)) busy = TRUE;
            }
            CloseHandle(snap);
        }
        if (!busy) {
            target[0] = 0xE9; *(INT32*)(target + 1) = (INT32)((tr + 40) - (target + 5));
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
