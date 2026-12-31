// hebnum.c (in WordPatches32/64.dll) - fixes Word/Office Hebrew numbering above 392 and adds Hebrew numbering styles.
// Inline-hooks MSO!MsoCchFormatLongNfc (an export by ordinal, kOrd):
//   int MsoCchFormatLongNfc(long n, wchar_t* buf, int nfc, int cch, WORD lid, int flags)
// nfc 45 (hebrew1, gematria) and 47 (hebrew2, alphabetic) are produced here; every other format goes to Office.
// No threads are started: the hook runs on whatever Word thread asks for a number.
// See FINDINGS.md (MsWordPatch) for how the function, its 392 limit and the callers were found.
#include <windows.h>
#ifdef _M_IX86
#include "../../Native/hook32.h"
#pragma comment(linker, "/EXPORT:HebnumFormat=_HebnumFormat@20")
#pragma comment(linker, "/EXPORT:HebnumConfigure=_HebnumConfigure@24")
#pragma comment(linker, "/EXPORT:HebnumRemote=_HebnumRemote@4")
#else
#include "../../Native/hook64.h"
#endif

typedef int (WINAPI *PFN)(long, wchar_t*, int, int, WORD, int);
static BOOL Install(void);
static PFN g_orig;                         // trampoline to the original function
// MSO exports by ordinal, the numbers differ between versions: MsoCchFormatLongNfc, MsoNfcFirstLast.
typedef struct { int format, firstLast; } ORDS;
typedef struct { const char* sig; int len; } SIG;   // len = first bytes, whole instructions, that the hook replaces
#ifndef _M_IX86
static const ORDS kOrd[] = { { 12096, 42491 },    // 16.0.17932 (Word 2024), 19127 (Word 2016, 2019), 20326 (2021), 365
                             { 4927, 3811 },      // 16.0.14334 (LTSC 2021), 16.0.10417 (LTSC 2019)
                             { 2194, 4422 }, { 9807, 5742 } };   // Word 2016 from an MSI; Word 2013
// MsoCchFormatLongNfc in 16.0.20326, 20625 and 20729; in 17932 and 14334; in 19127; in 10417; in 2016 MSI; in 2013
static const SIG kFormat[] = {
    { "48 89 5c 24 20 55 56 57 48 81 ec 40 02 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 84 24 30 02 00 00 41 8b f1 41 8b d8 "
      "48 8b fa 8b e9 45 85 c9 0f 8e", 5 },
    { "40 53 55 56 57 41 56 48 81 ec 70 04 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 84 24 60 04 00 00 41 8b f1 41 8b d8 "
      "48 8b fa 8b e9 45 33 f6 45 85 c9 0f 8e", 5 },
    { "40 53 55 56 57 41 56 48 81 ec 40 02 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 84 24 30 02 00 00 41 8b f1 41 8b d8 "
      "48 8b fa 8b e9 45 33 f6 45 85 c9 7e", 5 },
    { "40 53 55 56 57 41 56 48 81 ec 40 02 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 84 24 30 02 00 00 45 33 f6 41 8b f1 "
      "41 8b d8 48 8b fa 8b e9 45 85 c9 7e", 5 },
    { "53 55 56 57 41 56 48 81 ec 40 02 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 84 24 30 02 00 00 45 33 f6 41 8b f1 "
      "41 8b d8 48 8b fa 8b e9 45 85 c9 0f 8e", 6 },
    { "48 89 5c 24 20 55 48 8b ec 56 57 41 56 41 57 48 81 ec 40 02 00 00 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 45 d0 45 33 ff "
      "41 8b f1 41 8b d8 48 8b fa 44 8b f1 45 85 c9 0f 8e", 5 } };
// MsoNfcFirstLast in all but 2013; in 2013
static const SIG kFirstLast[] = {
    { "48 89 5c 24 08 55 56 57 41 56 41 57 48 83 ec 20 83 cb ff 45 8b f9 89 5c 24 58 8b fb 89 5c 24 60 49 8b f0 4c 8b f2 "
      "8b e9 e8", 5 },
    { "48 8b c4 48 89 58 08 48 89 70 20 55 48 8b ec 57 41 54 41 56 41 57 48 83 ec 20 83 cb ff 45 8b e1 49 8b f0 4c 8b f2 "
      "44 8b f9 89 58 10 8b fb 89 58 18 e8", 7 } };
// Bytes up to WWLIB!CchXchFootnote's call to CchLongToRgxchNfc (one of these, once, in each WWLIB): footnote/endnote marks.
static const char* const kFootnoteSite[] = {
    "44 8b cd 0f 48 ce 66 89 44 24 20 e8",
    "66 89 4c 24 20 45 8b ce 8b c8 49 8b d7 e8",                 // 14334, 10417
    "66 89 4c 24 20 33 c2 2b c2 49 8b d7 8b c8 e8",              // 2013
    // 2016 MSI: CchXchFootnote ends in a jump to CchLongToRgxchNfc, so these are the two calls of CchXchFootnote
    "48 8b 54 24 70 44 89 64 24 30 48 89 44 24 28 44 89 7c 24 20 e8",
    "48 8b 09 48 89 44 24 28 c7 44 24 20 fd 00 00 00 e8" };
#define MATCHES Matches64
#define HOOK(at, len, hook, orig) Hook64(at, len, (void*)(hook), (void**)(orig))
#else
static const ORDS kOrd[] = { { 3981, 33424 }, { 3487, 720 }, { 3483, 3161 }, { 832, 7803 } };   // the same versions as in 64-bit
// MsoCchFormatLongNfc in 16.0.14334 and later; in 10417; in 2016 MSI and 2013
static const SIG kFormat[] = {
    { "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 81 ec", 5 },
    { "55 8b ec 81 ec 08 02 00 00 a1 ?? ?? ?? ?? 33 c5 89 45 fc 83 7d 14 00 56 57 8b 7d 0c 7e ?? 8b 4d 10 e8", 9 },
    { "55 8b ec 81 ec 04 02 00 00 a1 ?? ?? ?? ?? 33 c5 89 45 fc 83 7d 14 00 57 8b 7d 0c 0f 8e ?? ?? ?? ?? 56 ff 75 10 e8", 9 } };
// MsoNfcFirstLast in 10417 and later; in 2016 MSI and 2013
static const SIG kFirstLast[] = {
    { "55 8b ec 51 51 8b 4d 08 56 83 ce ff 57 8b fe 89 75 fc 89 7d f8 e8", 5 },
    { "55 8b ec 51 51 56 57 ff 75 08 83 ce ff 8b fe 89 75 fc 89 7d f8 e8", 5 } };
static const char* const kFootnoteSite[] = {
    "8b c6 99 33 c2 2b c2 8b 55 08 51 8b c8 e8",
    "8b c6 99 33 c2 2b c2 8b 55 08 8b c8 e8",                    // 14334, 10417
    "50 ff 75 14 8b ?? 99 33 c2 2b c2 50 e8" };                  // 2016 MSI, 2013
#define MATCHES Matches32
#define HOOK(at, len, hook, orig) Hook32(at, len, -1, (void*)(hook), (void**)(orig))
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
        for (int j = 0; j < ARRAYSIZE(kFootnoteSite); j++)
            if (MATCHES((BYTE*)frames[i] - 4 - (lstrlenA(kFootnoteSite[j]) + 1) / 3, kFootnoteSite[j])) return TRUE;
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
    static volatile LONG tried; if (!InterlockedExchange(&tried, 1)) Install();     // the first call hooks Word
    InterlockedExchange(&g_enabled, enabled ? 1 : 0);
    InterlockedExchange(&g_marks, marks);
    InterlockedExchange(&g_footMarksNone, footnoteMarksNone ? 1 : 0);
    InterlockedExchange(&g_taboo, taboo);
    InterlockedExchange(&g_thousands, thousands);
    InterlockedExchange(&g_alpha, alphabetic);
    return g_orig != NULL;
}
// For tests from outside (one argument): 0 / 1 = off / on, Word's own style.
__declspec(dllexport) DWORD WINAPI HebnumRemote(LPVOID p) { return (DWORD)HebnumConfigure((int)(INT_PTR)p, 0, 0, 0, 0, 0); }

// MSO!MsoNfcFirstLast: void (int nfc, int* first, int* last, DWORD flags).
// Word asks it for a format's allowed range; for hebrew1/hebrew2 Office's data says 1..392, so Word refuses a list
// "start at" above 392 (WWLIB!NValidateNfcNStartAt -> OurNfcFirstLast, which caps last at 0x7FFF itself).
typedef void (WINAPI *PFN_FL)(int, int*, int*, DWORD);
static PFN_FL g_origFL;
#define HEBREW_LAST 32767                  // Word's own list maximum
#define ALPHA_WORD_LAST 999                // Word-style hebrew2 = one tav per 22: 999 is 46 letters; 5787 (264) overflows
                                           // Word's list buffer and shows nothing

static void WINAPI HookFL(int nfc, int* first, int* last, DWORD flags) {
    g_origFL(nfc, first, last, flags);
    if (!g_enabled || !last || *last <= 0 || (nfc != 45 && nfc != 47)) return;
    int lim = (nfc == 47 && g_alpha == ALPHA_WORD) ? ALPHA_WORD_LAST : HEBREW_LAST;
    if (*last < lim) *last = lim;
}

// How many bytes of f the hook replaces; 0 = none of these signatures.
static int Known(BYTE* f, const SIG* sigs, int n) {
    for (int i = 0; f && i < n; i++) if (MATCHES(f, sigs[i].sig)) return sigs[i].len;
    return 0;
}

static BOOL Install(void) {
    HMODULE mso = GetModuleHandleW(L"mso.dll");
    if (!mso) return FALSE;
    for (int i = 0; i < ARRAYSIZE(kOrd); i++) {
        BYTE* f = (BYTE*)GetProcAddress(mso, MAKEINTRESOURCEA(kOrd[i].format));
        BYTE* r = (BYTE*)GetProcAddress(mso, MAKEINTRESOURCEA(kOrd[i].firstLast));
        int len = Known(f, kFormat, ARRAYSIZE(kFormat));
        if (!len) continue;
        if (!HOOK(f, len, Hook, &g_orig)) return FALSE;            // the range hook only makes sense with the formatter
        len = Known(r, kFirstLast, ARRAYSIZE(kFirstLast));
        if (len) HOOK(r, len, HookFL, &g_origFL);
        return TRUE;
    }
    return FALSE;
}

