// hebnum.dll - fixes Word/Office Hebrew numbering above 392 and adds Hebrew numbering styles.
// Inline-hooks MSO!MsoCchFormatLongNfc (export ordinal 12096):
//   int MsoCchFormatLongNfc(long n, wchar_t* buf, int nfc, int cch, WORD lid, int flags)
// nfc 45 (hebrew1, gematria) and 47 (hebrew2, alphabetic) are produced here; every other format goes to Office.
// No threads are started: the hook runs on whatever Word thread asks for a number.
// See FINDINGS.md (MsWordPatch) for how the function, its 392 limit and the callers were found.
#include <windows.h>
#include <tlhelp32.h>
#ifdef _M_IX86
#include "../../Native32/hook32.h"
#pragma comment(linker, "/EXPORT:HebnumFormat=_HebnumFormat@20")
#pragma comment(linker, "/EXPORT:HebnumConfigure=_HebnumConfigure@24")
#endif

typedef int (WINAPI *PFN)(long, wchar_t*, int, int, WORD, int);
static PFN g_orig;                         // trampoline to the original function
#ifndef _M_IX86
static const BYTE kPrologue[15] = {        // 16.0.20625: mov [rsp+20h],rbx; push rbp; push rsi; push rdi; sub rsp,240h
    0x48,0x89,0x5c,0x24,0x20, 0x55, 0x56, 0x57, 0x48,0x81,0xec,0x40,0x02,0x00,0x00 };
// Bytes before WWLIB!CchXchFootnote's call to CchLongToRgxchNfc (unique in WWLIB 16.0.20625): footnote/endnote marks.
static const BYTE kFootnoteSite[12] = { 0x44,0x8b,0xcd,0x0f,0x48,0xce,0x66,0x89,0x44,0x24,0x20,0xe8 };
#define ORD_FORMAT 12096
#define ORD_FIRSTLAST 42491
#else   // 32-bit: other export ordinals, the same in 16.0.17932 (Word 2024), 20625 and 20729
static const BYTE kFootnoteSite[14] = { 0x8b,0xc6,0x99,0x33,0xc2,0x2b,0xc2,0x8b,0x55,0x08,0x51,0x8b,0xc8,0xe8 };
#define ORD_FORMAT 3981
#define ORD_FIRSTLAST 33424
#endif

// ---- settings (written by the add-in through HebnumConfigure) ----
enum { MARKS_NONE = 0, MARKS_UNICODE = 1, MARKS_ASCII = 2 };
enum { TABOO_OFF = 0, TABOO_COMMON = 1, TABOO_FULL = 2 };
enum { TH_GERESH = 0, TH_GERESH_SPACE = 1, TH_DROP = 2, TH_WORD = 3, TH_REPEAT_TAV = 4 };
enum { ALPHA_WORD = 0, ALPHA_GEMATRIA = 1 };
static volatile LONG g_enabled = 1, g_marks = MARKS_NONE, g_footMarksNone = 0,
                     g_taboo = TABOO_OFF, g_thousands = TH_GERESH, g_alpha = ALPHA_WORD;

#define GERESH 0x05F3
#define GERSHAYIM 0x05F4
static const wchar_t kOnes[] = L"\0\x05D0\x05D1\x05D2\x05D3\x05D4\x05D5\x05D6\x05D7\x05D8";   // - alef..tet
static const wchar_t kTens[] = L"\0\x05D9\x05DB\x05DC\x05DE\x05E0\x05E1\x05E2\x05E4\x05E6";   // - yod..tsadi
static const wchar_t kHund[] = L"\0\x05E7\x05E8\x05E9";                                       // - qof resh shin

// Reordered forms (to avoid unpleasant words), keyed by the value below 1000.
typedef struct { int n; int level; const wchar_t* s; } TABOO;
static const TABOO kTaboo[] = {
    { 270, TABOO_COMMON, L"\x05E2\x05E8" },               // ׳¢׳¨  (not ׳¨׳¢)
    { 304, TABOO_COMMON, L"\x05D3\x05E9" },               // ׳“׳©  (not ׳©׳“)
    { 272, TABOO_FULL,   L"\x05E2\x05E8\x05D1" },         // ׳¢׳¨׳‘ (not ׳¨׳¢׳‘)
    { 274, TABOO_FULL,   L"\x05E2\x05D3\x05E8" },         // ׳¢׳“׳¨ (not ׳¨׳¢׳“)
    { 298, TABOO_FULL,   L"\x05E8\x05D7\x05E6" },         // ׳¨׳—׳¦ (not ׳¨׳¦׳—)
    { 344, TABOO_FULL,   L"\x05E9\x05D3\x05DE" },         // ׳©׳“׳ (not ׳©׳׳“)
    { 670, TABOO_FULL,   L"\x05EA\x05E2\x05E8" },         // ׳×׳¢׳¨ (not ׳×׳¨׳¢)
    { 698, TABOO_FULL,   L"\x05EA\x05E8\x05D7\x05E6" },   // ׳×׳¨׳—׳¦ (not ׳×׳¨׳¦׳—)
};

// letters for 1..999 (hundreds above 400 as repeated tav); returns chars written
static int Letters999(int n, int taboo, wchar_t* out) {
    int k = 0, h = n / 100, r = n % 100;
    for (int i = 0; i < (int)(sizeof kTaboo / sizeof kTaboo[0]); i++)
        if (taboo >= kTaboo[i].level && kTaboo[i].n == n) { for (const wchar_t* p = kTaboo[i].s; *p; p++) out[k++] = *p; return k; }
    while (h >= 4) { out[k++] = 0x05EA; h -= 4; }
    if (h) out[k++] = kHund[h];
    if (r == 15) { out[k++] = 0x05D8; out[k++] = 0x05D5; }        // tet-vav, always
    else if (r == 16) { out[k++] = 0x05D8; out[k++] = 0x05D6; }   // tet-zayin, always
    else { if (r / 10) out[k++] = kTens[r / 10]; if (r % 10) out[k++] = kOnes[r % 10]; }
    return k;
}

// add geresh / gershayim to the k letters in out; returns new length
static int Mark(wchar_t* out, int k, int marks) {
    if (marks == MARKS_NONE || k == 0) return k;
    wchar_t g1 = marks == MARKS_ASCII ? L'\'' : GERESH, g2 = marks == MARKS_ASCII ? L'"' : GERSHAYIM;
    if (k == 1) { out[1] = g1; return 2; }
    out[k] = out[k - 1]; out[k - 1] = g2; return k + 1;
}

static int Copy(wchar_t* dst, const wchar_t* src) { int k = 0; while (src[k]) { dst[k] = src[k]; k++; } return k; }

// gematria for n >= 1 into out (room >= 600 chars); returns length or -1
static int Gematria(long n, int marks, int taboo, int thousands, wchar_t* out) {
    long th = n / 1000; int rest = (int)(n % 1000), k = 0;
    if (th >= 1000) return -1;                                          // above 999,999: leave to Office
    if (th == 0 || thousands == TH_REPEAT_TAV) {
        if (thousands == TH_REPEAT_TAV && th) {                         // whole number as hundreds of tav
            long h = n / 100; int r = (int)(n % 100);
            if (h / 4 > 500) return -1;
            for (long i = 0; i < h / 4; i++) out[k++] = 0x05EA;
            k += Letters999((int)(h % 4) * 100 + r, TABOO_OFF, out + k);
            return Mark(out, k, marks);
        }
        return Mark(out, Letters999(rest, taboo, out), marks);
    }
    if (thousands == TH_DROP && rest) return Mark(out, Letters999(rest, taboo, out), marks);
    if (thousands == TH_WORD) {
        if (th == 1) k += Copy(out + k, L"\x05D0\x05DC\x05E3");                           // ׳׳׳£
        else if (th == 2) k += Copy(out + k, L"\x05D0\x05DC\x05E4\x05D9\x05D9\x05DD");    // ׳׳׳₪׳™׳™׳
        else {
            int t = Letters999((int)th, taboo, out + k); k += Mark(out + k, t, marks);
            k += Copy(out + k, L" \x05D0\x05DC\x05E4\x05D9\x05DD");                     // " ׳׳׳₪׳™׳"
        }
        if (rest) { out[k++] = L' '; int t = Letters999(rest, taboo, out + k); k += Mark(out + k, t, marks); }
        return k;
    }
    // TH_GERESH / TH_GERESH_SPACE (also TH_DROP when the rest is 0): thousands letters + geresh, then the rest
    k = Letters999((int)th, taboo, out);
    out[k++] = marks == MARKS_ASCII ? L'\'' : GERESH;                  // thousands always marked, else 1000 = 1
    if (rest) {
        if (thousands == TH_GERESH_SPACE) out[k++] = L' ';
        int t = Letters999(rest, taboo, out + k); k += Mark(out + k, t, marks);
    }
    return k;
}

// Word's hebrew2: RLM, one tav per full round of 22 letters, then the letter
static int Alphabetic(long n, wchar_t* out, int room) {
    static const wchar_t L22[] = L"\x05D0\x05D1\x05D2\x05D3\x05D4\x05D5\x05D6\x05D7\x05D8\x05D9\x05DB"
                                 L"\x05DC\x05DE\x05E0\x05E1\x05E2\x05E4\x05E6\x05E7\x05E8\x05E9\x05EA";
    long q = (n - 1) / 22; int k = 0;
    if (q + 2 > room) return -1;
    out[k++] = 0x200F;
    for (long i = 0; i < q; i++) out[k++] = 0x05EA;
    out[k++] = L22[(n - 1) % 22];
    return k;
}

// ctx: 0 = general, 1 = footnote/endnote mark. Returns length, or -1 = let Office do it.
__declspec(dllexport) int WINAPI HebnumFormat(long n, int nfc, int ctx, wchar_t* buf, int cch) {
    wchar_t tmp[1100]; int k;
    if (n < 1 || !buf || cch <= 0) return -1;
    // Snapshot settings once: the pane may change them from another thread mid-call.
    int alpha = (int)g_alpha, taboo = (int)g_taboo, thousands = (int)g_thousands;
    int marks = (ctx == 1 && g_footMarksNone) ? MARKS_NONE : (int)g_marks;
    if (nfc == 45 || (nfc == 47 && alpha == ALPHA_GEMATRIA && n > 22))
        k = Gematria(n, marks, taboo, thousands, tmp);
    else if (nfc == 47)
        k = (alpha == ALPHA_GEMATRIA) ? Mark(tmp, Letters999((int)n, TABOO_OFF, tmp), marks) : Alphabetic(n, tmp, 1000);
    else return -1;
    if (k < 0) return -1;
    if (k >= cch) { buf[0] = 0; return 0; }
    for (int i = 0; i < k; i++) buf[i] = tmp[i];
    buf[k] = 0;
    return k;
}

// Looks a few frames up (inlining / tail jumps change the exact depth) for CchXchFootnote's return site.
static __declspec(noinline) BOOL IsFootnoteCaller(void) {
    void* frames[5];
    USHORT got = RtlCaptureStackBackTrace(0, 5, frames, NULL);
    for (USHORT i = 0; i < got; i++) {
        const BYTE* ret = (const BYTE*)frames[i];
        __try { if (memcmp(ret - 4 - sizeof kFootnoteSite, kFootnoteSite, sizeof kFootnoteSite) == 0) return TRUE; }
        __except (EXCEPTION_EXECUTE_HANDLER) { }
    }
    return FALSE;
}

static int WINAPI Hook(long n, wchar_t* buf, int nfc, int cch, WORD lid, int flags) {
    if (g_enabled && (nfc == 45 || nfc == 47)) {
        int ctx = (g_footMarksNone && g_marks != MARKS_NONE && IsFootnoteCaller()) ? 1 : 0;
        int k = HebnumFormat(n, nfc, ctx, buf, cch);
        if (k >= 0) return k;
    }
    return g_orig(n, buf, nfc, cch, lid, flags);
}

// Called by the add-in. Returns 1 when the hook is installed (Word build recognised), else 0.
__declspec(dllexport) int WINAPI HebnumConfigure(int enabled, int marks, int footnoteMarksNone,
                                                 int taboo, int thousands, int alphabetic) {
    InterlockedExchange(&g_enabled, enabled ? 1 : 0);
    InterlockedExchange(&g_marks, marks);
    InterlockedExchange(&g_footMarksNone, footnoteMarksNone ? 1 : 0);
    InterlockedExchange(&g_taboo, taboo);
    InterlockedExchange(&g_thousands, thousands);
    InterlockedExchange(&g_alpha, alphabetic);
    return g_orig != NULL;
}

// MSO!MsoNfcFirstLast (export ordinal 42491): void (int nfc, int* first, int* last, DWORD flags).
// Word asks it for a format's allowed range; for hebrew1/hebrew2 Office's data says 1..392, so Word refuses a list
// "start at" above 392 (WWLIB!NValidateNfcNStartAt -> OurNfcFirstLast, which caps last at 0x7FFF itself).
typedef void (WINAPI *PFN_FL)(int, int*, int*, DWORD);
static PFN_FL g_origFL;
#ifndef _M_IX86
static const BYTE kPrologueFL[16] = {      // 16.0.20625: mov [rsp+8],rbx; push rbp,rsi,rdi,r14,r15; sub rsp,20h
    0x48,0x89,0x5c,0x24,0x08, 0x55, 0x56, 0x57, 0x41,0x56, 0x41,0x57, 0x48,0x83,0xec,0x20 };
#endif
#define HEBREW_LAST 32767                  // Word's own list maximum
#define ALPHA_WORD_LAST 999                // Word-style hebrew2 = one tav per 22: 999 is 46 letters; 5787 (264) overflows
                                           // Word's list buffer and shows nothing

static void WINAPI HookFL(int nfc, int* first, int* last, DWORD flags) {
    g_origFL(nfc, first, last, flags);
    if (!g_enabled || !last || *last <= 0 || (nfc != 45 && nfc != 47)) return;
    int lim = (nfc == 47 && g_alpha == ALPHA_WORD) ? ALPHA_WORD_LAST : HEBREW_LAST;
    if (*last < lim) *last = lim;
}

#ifndef _M_IX86
// Other threads of Word are paused while the jump is written, so none runs half-written bytes.
static int SuspendOthers(HANDLE* th, int max) {
    int n = 0; DWORD me = GetCurrentThreadId(), pid = GetCurrentProcessId();
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    THREADENTRY32 te; te.dwSize = sizeof te;
    for (BOOL ok = Thread32First(snap, &te); ok && n < max; ok = Thread32Next(snap, &te)) {
        if (te.th32OwnerProcessID != pid || te.th32ThreadID == me) continue;
        HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT, FALSE, te.th32ThreadID);
        if (!h) continue;
        if (SuspendThread(h) == (DWORD)-1) { CloseHandle(h); continue; }
        th[n++] = h;
    }
    CloseHandle(snap);
    return n;
}
static BOOL AnyInside(HANDLE* th, int n, BYTE* p, int len) {
    for (int i = 0; i < n; i++) {
        CONTEXT c; c.ContextFlags = CONTEXT_CONTROL;
        if (GetThreadContext(th[i], &c) && c.Rip > (DWORD64)p && c.Rip < (DWORD64)(p + len)) return TRUE;
    }
    return FALSE;
}
static void ResumeAll(HANDLE* th, int n) { for (int i = 0; i < n; i++) { ResumeThread(th[i]); CloseHandle(th[i]); } }

// Inline hook: verify the exact prologue (len >= 14, position independent), copy it to a trampoline that jumps back,
// then write `jmp [rip]` to the hook. Returns the trampoline, or NULL (unknown build: nothing changed).
static void* InlineHook(BYTE* target, const BYTE* prologue, int len, void* hook) {
    if (!target || memcmp(target, prologue, len) != 0) return NULL;
    BYTE* tr = (BYTE*)VirtualAlloc(NULL, 64, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!tr) return NULL;
    memcpy(tr, target, len);
    tr[len] = 0xFF; tr[len + 1] = 0x25; *(DWORD*)(tr + len + 2) = 0;     // jmp [rip+0]
    *(ULONG_PTR*)(tr + len + 6) = (ULONG_PTR)(target + len);
    DWORD old;
    VirtualProtect(tr, 64, PAGE_EXECUTE_READ, &old);
    BYTE patch[16]; patch[0] = 0xFF; patch[1] = 0x25; *(DWORD*)(patch + 2) = 0;
    *(ULONG_PTR*)(patch + 6) = (ULONG_PTR)hook;
    for (int i = 14; i < len; i++) patch[i] = 0x90;
    if (!VirtualProtect(target, len, PAGE_EXECUTE_READWRITE, &old)) { VirtualFree(tr, 0, MEM_RELEASE); return NULL; }
    HANDLE th[256]; int nth = SuspendOthers(th, 256);
    BOOL busy = AnyInside(th, nth, target, len);
    if (!busy) memcpy(target, patch, len);
    ResumeAll(th, nth);
    VirtualProtect(target, len, old, &old);
    if (busy) { VirtualFree(tr, 0, MEM_RELEASE); return NULL; }   // a thread was mid-prologue: leave Word as is
    FlushInstructionCache(GetCurrentProcess(), target, len);
    return tr;
}
#endif

static BOOL Install(void) {
    HMODULE mso = GetModuleHandleW(L"mso.dll");
    if (!mso) return FALSE;
#ifdef _M_IX86
    BYTE* f = (BYTE*)GetProcAddress(mso, MAKEINTRESOURCEA(ORD_FORMAT));      // MsoCchFormatLongNfc@24
    if (!f || !Matches32(f, "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 81 ec")) return FALSE;
    if (!Hook32(f, 5, -1, (void*)Hook, (void**)&g_orig)) return FALSE;
    BYTE* r = (BYTE*)GetProcAddress(mso, MAKEINTRESOURCEA(ORD_FIRSTLAST));   // MsoNfcFirstLast@16
    if (r && Matches32(r, "55 8b ec 51 51 8b 4d 08 56 83 ce ff 57 8b fe 89 75 fc 89 7d f8 e8"))
        Hook32(r, 5, -1, (void*)HookFL, (void**)&g_origFL);
    return TRUE;
#else
    g_orig = (PFN)InlineHook((BYTE*)GetProcAddress(mso, MAKEINTRESOURCEA(ORD_FORMAT)), kPrologue, sizeof kPrologue, (void*)Hook);
    if (!g_orig) return FALSE;                                // the range hook only makes sense with the formatter
    g_origFL = (PFN_FL)InlineHook((BYTE*)GetProcAddress(mso, MAKEINTRESOURCEA(ORD_FIRSTLAST)), kPrologueFL, sizeof kPrologueFL, (void*)HookFL);
    return TRUE;
#endif
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) { DisableThreadLibraryCalls(h); Install(); }
    return TRUE;
}
