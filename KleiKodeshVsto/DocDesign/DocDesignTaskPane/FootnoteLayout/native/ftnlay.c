// ftnlay.c (in WordPatches32/64.dll) - footnote layout options for Word (15.0 = 2013, 16.0 MSI = 2016, 16.0.10417 = LTSC 2019,
// 14334 = LTSC 2021, 17932 = LTSC 2024, 19127, 20326, 20625, 20729 and 20827; 64 and 32-bit).
//   1. Gap between footnote columns (Word fixes it at 720 twips = 0.5").
//   2. Run-in footnotes: the add-in hides each footnote's final paragraph mark; Word then draws the next
//      footnote's text on the same line once both are in one layout segment. The hook (wwlib!GetCaFromCmnmseg)
//      widens the first note's segment over the joined notes and empties their own segments (no duplicates).
// Hooks wwlib!FserrGetFootnoteColumnInfo, the page-layout callback that returns the footnote columns as
// n entries of {gapBefore, width} in layout units (twips * res / 1440; res = a field of fsclient, the next one if flags & 2,
// read from the code: +0x140 / +0x144 in 64-bit 20729).
// Every function is found by byte signatures that match exactly once in WWLIB (Native\hook32.h, Native\hook64.h); a part
// that is not found stays off. See FINDINGS.md (MsWordPatch), cases 2 and 6.
#include <windows.h>
#ifdef _M_IX86
#include "../../Native/hook32.h"
#pragma comment(linker, "/EXPORT:FtnLayConfigure=_FtnLayConfigure@8")
#pragma comment(linker, "/EXPORT:FtnLayRemote=_FtnLayRemote@4")
#define WWCALL __fastcall      // 32-bit Word passes the first two arguments of its own functions in ecx, edx
#define DOD_KIND 0x48
#define SEG_DOD 0xc            // a layout segment's DOD and table depth, the same in every build with AtSegmentEnd
#define SEG_DEPTH 0x10
#else
#include "../../Native/hook64.h"
#define WWCALL
#define DOD_KIND 0x90
#define SEG_DOD 0x10
#define SEG_DEPTH 0x18
#endif

typedef long (WINAPI *PFNCOLINFO)(void* client, void* nm, ULONG flags, long maxCols, ULONG* dir, int* cols, long* n);
static PFNCOLINFO g_origColInfo;
static int g_resU = 0x140, g_resV = 0x144;   // fsclient: resolution, without and with flags & 2

// --- run-in. wwlib!GetCaFromCmnmseg(CA* out, client, CMNM* seg) gives a layout segment's cp range:
// out = {cpFirst +0, cpLim +4, DOD* +8}; footnote doc kind [DOD+DOD_KIND] = 0x800. A footnote whose previous footnote
// ends in a hidden paragraph mark is already drawn on that footnote's line (Word walks past a hidden mark), so its
// own segment is made empty (cpFirst = cpLim): no duplicate, no blank line.
typedef void* (WWCALL *PFNCA)(long* out, void* client, void* seg);
static PFNCA g_origCa;
// XchSafeFetchPdodCp(DOD*, cp, int, CHP* out): fetches one cp with a local CPO (no global fetch state).
typedef unsigned short (WWCALL *PFNXCH)(void* dod, long cp, int f, void* chp);
typedef unsigned short (WINAPI *PFNXCH16)(void* dod, long cp, int f, void* chp);   // Word 2016 MSI and 2013
static PFNXCH g_xch;
// GetNm1(kind, DOD*, cp, int, fsnameclient** out): the layout name of a footnote segment (kind 3), as
// FserrGetFootnoteSegment gets it.
typedef void (WWCALL *PFNNM)(int kind, void* dod, long cp, int f, void** out);
static PFNNM g_nm;
// Older builds: FserrGetFirstPara and FserrGetNextPara ask AtSegmentEnd(client, cp, CMNM* seg, cpFirst of seg): nonzero = cp
// is at or past the segment's end, no paragraph there. For a footnote it takes the end from CaOfNote(out {cpFirst, cpLim},
// the notes' PLC, cp), read here from inside it. Word 2024 LTSC has only this; 16.0.19127 and 20326 also have
// GetCaFromCmnmseg and choose between the two at run time, so both are hooked there. LTSC 2019 has no CaOfNote and 2021 uses
// it only behind a switch: there the end is read from the PLC, with IndexOfCp(cps, plc, cp) and CpOfIndex(plc, index).
// Word 2016 MSI and 2013 are asked the same way but take cpFirst from the segment (at SEG_DEPTH; the depth follows it).
typedef int (WWCALL *PFNATEND)(void* client, long cp, BYTE* seg, long cpFirst);
typedef int (WINAPI *PFNATEND16)(void* client, long cp, BYTE* seg);
typedef int (WINAPI *PFNATEND13)(void* client, long* cp, BYTE* seg, int next);
typedef long* (WWCALL *PFNCANOTE)(long* out, void* plc, long cp);
static PFNATEND g_atEnd; static PFNCANOTE g_caOfNote;
typedef int (WWCALL *PFNINDEX)(void* cps, void* plc, long cp);
#ifdef _M_IX86
typedef long (WWCALL *PFNCPOF)(void* plc, int unused, int index);   // the index is on the stack
#define CP_OF(plc, i) g_cpOf(plc, 0, i)
#else
typedef long (*PFNCPOF)(void* plc, int index);
#define CP_OF(plc, i) g_cpOf(plc, i)
#endif
static PFNINDEX g_indexOf; static PFNCPOF g_cpOf;
typedef struct {
    int rows;                            // which Word (WordRows, hook32.h / hook64.h)
    const char* atEnd; int len;          // AtSegmentEnd; first bytes, whole instructions, that the hook replaces
    const char* noteCall; int callAt;    // inside it: where it calls CaOfNote with [DOD+plc]
    const char* reads[3];                // inside it: where it reads the DOD's kind, the table depth and the mode below
    const char *ca, *xch;                // GetCaFromCmnmseg (NULL = this build has none), XchSafeFetchPdodCp
    int kind, plc;                       // DOD: kind, the notes' PLC
    int segFlags, cell;                  // segment: flags, those of a table's cell
    int opts, mode, modeBits;            // the client's mode that ends every segment elsewhere: its byte & modeBits, in the
                                         // client itself (opts = 0) or in what [client+opts] points to
    int cpAt;                            // not 0: noteCall stands elsewhere in WWLIB; it calls IndexOfCp at callAt, CpOfIndex here
    int held, cps, count;                // the PLC: is [DOD+plc] a pointer to its pointer; in it: cps, number of entries
    int old;                             // 2016 = 2016 MSI, 2013: their AtSegmentEnd; the cps stand in the PLC itself and are
                                         // read here (PlcCp); noteCall stands elsewhere in WWLIB and calls IndexOfCp at callAt
} ENDBUILD;
// LTSC 2021, 2019, 2016 MSI and 2013: "je; res = [client+x]; jmp; res = [client+y]": x is for flags & 2.
static const char kResNear[] = "74 05 8b ?? ?? eb 03 8b ?? ??";
typedef struct { int rows; const char* sig; int len; } COLNEAR;   // GetFootnoteColumnInfo with kResNear: which Word, the bytes the hook replaces
static const ENDBUILD* g_end;            // this build, if AtSegmentEnd is hooked
static BOOL g_runInOk;                   // run-in: every hook of this build is in place
#ifdef _M_IX86   // 32-bit; 365 = 16.0.20625, 20729 and 20827 (the same functions, by symbol name)
// res: "res = [client+e0h] if flags & 2, else [+dch]"; the two offsets are read from there
static const struct { const char* sig; int len; const char* res; } kColInfo[] = {
    // 16.0.20625 and 20729
    { "55 8b ec 51 8b 55 0c 8b 4d 10 53 8b 5d 18 8b 42 0c 56 8b 75 08 89 0b 89 45 fc 8b 46 08 80 b8 ?? 00 00 00 00 75 16 "
    "ff 75 20 ff 75 1c ff 75 14 51 52 56 e8", 7, "8b b6 ?? ?? 00 00 eb 06 8b b6 ?? ?? 00 00" },
    // 16.0.20827
    { "55 8b ec 8b 55 0c 8b 4d 10 53 8b 5d 1c 8b 42 0c 89 45 0c 8b 45 18 56 8b 75 08 89 08 8b 46 70 80 b8 ?? 00 00 00 00 75 14", 6, "8b b6 ?? ?? 00 00 eb 06 8b b6 ?? ?? 00 00" },
    // Word 2024 (16.0.17932)
    { "55 8b ec 51 8b 55 0c 8b 4d 10 56 8b 75 08 8b 42 0c 89 45 0c 8b 45 18 57 8b 7d 14 89 08 f7 46 0c 00 40 00 00 75 14 "
    "ff 75 20 ff 75 1c 57 51 52 56 e8", 7, "8b be ?? ?? 00 00 eb 06 8b be ?? ?? 00 00" },
    // 16.0.19127
    { "55 8b ec 51 8b 55 0c 8b 4d 10 53 8b 5d 18 8b 42 0c 56 8b 75 08 89 0b 89 45 fc 8b 86 48 03 00 00 80 78 4a 00 75 16 "
    "ff 75 20 ff 75 1c ff 75 14 51 52 56 e8", 7, "8b 9e ?? ?? 00 00 eb 06 8b 9e ?? ?? 00 00" } };
static const char kColInfo32v14334[] =   // 16.0.14334 and 10417 (LTSC 2021, 2019): the same arguments
    "55 8b ec 51 8b 55 0c 53 8b 5d 18 56 8b 42 0c 8b 75 08 89 45 fc 8b 45 10 89 03 f7 46 70 00 40 00 00 75 16 ff 75 20 ff 75 "
    "1c ff 75 14 50 52 56 e8";
static const char kColInfo32v10417[] =
    "55 8b ec 51 8b 55 0c 56 8b 75 18 57 8b 42 0c 8b 7d 08 89 45 fc 8b 45 10 89 06 f7 47 60 00 40 00 00 75 16 ff 75 20 ff 75 "
    "1c ff 75 14 50 52 57 e8";
static const char kColInfo32v2016[] =   // 2016 MSI and 2013: the same arguments
    "55 8b ec 51 53 56 57 ff 75 0c e8 ?? ?? ?? ?? 8b 75 18 8b 7d 08 8b 5d 10 8b 40 0c 89 1e f7 47 5c 00 80 00 00";
static const char kColInfo32v2013[] =
    "55 8b ec 51 53 57 ff 75 0c e8 ?? ?? ?? ?? 8b 40 0c 8b 5d 18 8b 7d 08 89 45 fc 8b 45 10 89 03 f7 47 58 00 80 00 00";
static const COLNEAR kColNear[] = { { WORD_2021, kColInfo32v14334, 7 }, { WORD_2019, kColInfo32v10417, 7 },
    { WORD_2016, kColInfo32v2016, 7 }, { WORD_2013, kColInfo32v2013, 6 } };
static const char* const kCa[] = {
    // 16.0.20625 and 20729
    "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 81 ec dc 00 00 00 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 "
    "64 a3 00 00 00 00 8b fa 89 4d e4 8b 75 08 33 db 89 5d e0 56 8b 46 0c 89 45 f0 e8 ?? ?? ?? ?? 8b 56 18 89 45 e8 f6 c2 20",
    // 16.0.20827
    "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 81 ec 10 01 00 00 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
    "8b c2 89 45 f0 89 4d dc 8b 75 08" };
static const char* const kXch[] = {
    // 16.0.20625, 20729 and 20827
    "55 8b ec b8 ?? 45 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c5 89 45 fc 8b 45 0c 53 56 57 33 db 89 85 ?? ba ff ff "
    "68 98 25 00 00 8d 85 60 da ff ff 88 9d ?? da ff ff 53 50 8b f2" };
static const char* const kNm[] = {
    // 16.0.20625 and 20729
    "55 8b ec 56 ff 75 10 33 c0 8b f1 8b 4a 10 6a ff 50 50 6a ff 68 ff ff ff 7f 6a ff 50 ff 75 08 8b 42 08 52 0f b6 40 ?? 50 "
    "e8 ?? ?? ?? ?? 8b d6 8b c8 e8 ?? ?? ?? ?? 5e 5d c2 0c 00",
    // 16.0.20827
    "55 8b ec 8b 42 08 56 8b 72 10 57 80 78 4d 00 8b f9 74 2b 8b 4e 2c 85 c9 74 24 ff 75 10 33 c0 6a ff 50 50 6a ff 68 ff ff ff 7f" };
static const ENDBUILD kEnd[] = {
    { WORD_NEW,   // Word 2024 (16.0.17932)
        "55 8b ec 83 ec 1c 53 56 8b 75 08 8b d9 57 89 55 fc bf 00 04 00 00 8b 56 14 85 d7 74 ?? ff b3 54 02 00 00", 6,
        "8b 45 08 8d 4d ?? ff 75 0c 8b 90 f4 02 00 00 e8 ?? ?? ?? ?? 8b 48 04", 15,
        { "8b 80 a8 02 00 00 3d 00 04 00 00 0f 87" },
        NULL,
        "55 8b ec 83 e4 f8 b8 84 45 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c4 89 84 24 80 45 00 00 8b 45 0c 53 56 57 33 db "
        "89 44 24 0c 68 98 25 00 00 8d 84 24 f4 1f 00 00 88 9c 24 f0 1f 00 00 53 50 8b f2 8b f9",
        0x2a8, 0x2f4, 0x14, 0x600, 0, 0xc, 0x10 },
    { WORD_NEW,   // 16.0.20326 (2021 retail)
        "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 83 ec 1c 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
        "8b c2 89 45 f0 8b d9 8b 75 08 8b 56 18 f6 c2 20 74 ?? 8b 46 0c 8d 55 e4 8b 8b d4 00 00 00", 5,
        "8b 45 08 8d 4d ?? ff 75 0c 8b 90 a4 00 00 00 e8 ?? ?? ?? ?? 8b 48 04", 15,
        { "8b 40 6c 3d 00 04 00 00 0f 87", "83 7e 10 00 0f 8e", "8b 4b 08 80 b9 9c 00 00 00 00 74" },
        "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 83 ec 28 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
        "89 55 f0 8b d9 8b 4d 08 51 8b 79 0c 89 7d e0 89 7d d4 e8 ?? ?? ?? ?? 8b 55 08 8b f0",
        "55 8b ec 83 e4 f8 b8 4c 45 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c4 89 84 24 48 45 00 00 8b 45 0c 53 56 57 33 db "
        "89 44 24 0c 68 6c 25 00 00 8d 84 24 e4 1f 00 00 88 9c 24 d8 1f 00 00 53 50 8b f2",
        0x6c, 0xa4, 0x18, 0x20, 8, 0x9c, 0xff },
    { WORD_NEW,   // 16.0.19127 (2016 and 2019 retail)
        "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 83 ec 1c 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
        "89 55 f0 8b d9 8b 75 08 8b 56 18 f6 c2 20 74 ?? 8b 46 0c 8d 55 e4 8b 8b d0 00 00 00", 5,
        "8b 45 08 8d 4d ?? ff 75 0c 8b 90 b0 00 00 00 e8 ?? ?? ?? ?? 8b 48 04", 15,
        { "8b 40 68 3d 00 04 00 00 0f 87", "8b ce e8 ?? ?? ?? ?? 84 c0 74", "8b 8b 48 03 00 00 80 79 40 00 74" },
        "55 8b ec 6a ff 68 ?? ?? ?? ?? 64 a1 00 00 00 00 50 83 ec 24 53 56 57 a1 ?? ?? ?? ?? 33 c5 50 8d 45 f4 64 a3 00 00 00 00 "
        "8b fa 89 7d f0 8b d9 8b 75 08 56 8b 46 0c 89 45 e4 e8 ?? ?? ?? ?? 8b 4e 18 8b d0",
        "55 8b ec 83 e4 f8 b8 84 45 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c4 89 84 24 80 45 00 00 8b 45 0c 53 56 57 33 db "
        "89 44 24 0c 68 94 25 00 00 8d 84 24 f4 1f 00 00 88 9c 24 f0 1f 00 00 53 50 8b f2 8b f9",
        0x68, 0xb0, 0x18, 0x20, 0x348, 0x40, 0xff },
    { WORD_2021,   // 16.0.14334 (LTSC 2021)
        "55 8b ec 83 ec 20 53 8b 5d 08 56 57 8b f9 89 55 fc 8b 73 14 89 7d f8 f7 c6 00 04 00 00 0f 85", 6,
        "8b b0 f4 02 00 00 8b d6 8b 4e 20 e8 ?? ?? ?? ?? 40 50 8b ce e8 ?? ?? ?? ?? 8b d0 e9", 11,
        { "8b 82 b0 02 00 00 3d 00 04 00 00 74", "39 43 10 0f 8f", "8b 4f 70 f6 c1 10 0f 85" },
        NULL,
        "55 8b ec 83 e4 f8 b8 54 44 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c4 89 84 24 50 44 00 00 8b 45 0c 53 56 57 33 db 89 44 "
        "24 0c 68 f8 24 00 00 8d 84 24 64 1f 00 00",
        0x2b0, 0x2f4, 0x14, 0x600, 0, 0x70, 0x10, 20, 0, 0x20, 4 },
    { WORD_2019,   // 16.0.10417 (LTSC 2019)
        "55 8b ec 83 e4 f8 83 ec 24 53 56 57 8b 7d 08 33 f6 46 89 54 24 10 8b d9 8b 47 14 a9 00 04 00 00 0f 85", 6,
        "8b b1 e4 02 00 00 ff 75 0c 8b 16 8b 4a 1c e8 ?? ?? ?? ?? 8b 0e 40 50 e8 ?? ?? ?? ?? e9", 14,
        { "8b 91 ac 02 00 00 85 d2 0f 84", "83 7f 10 00 0f 8f", "8b 4b 60 f6 c1 10 0f 85" },
        NULL,
        "55 8b ec 83 e4 f8 b8 84 44 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c4 89 84 24 80 44 00 00 8b 45 0c 83 8c 24 70 1f 00 00 "
        "ff 53 56 33 db 89 44 24 08",
        0x2ac, 0x2e4, 0x14, 0x600, 0, 0x60, 0x10, 23, 1, 0x1c, 0 },
    { WORD_2016,   // 2016 MSI
        "55 8b ec 83 ec 18 53 8b 5d 10 8b 43 18 a9 00 04 00 00 0f 85 ?? ?? ?? ?? 56 a9 00 02 00 00 0f 85", 6,
        "8b b6 18 03 00 00 ff 73 10 8b 16 8d 4a 1c e8 ?? ?? ?? ?? 8b ce 8d 50 01 eb", 14,
        { "8b 73 0c 8b 8e e4 02 00 00 85 c9 0f 84", "83 7b 14 00 0f 8f", "8b 57 5c f6 c2 20 0f 85" },
        NULL,
        "55 8b ec b8 4c 44 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c5 89 45 fc 53 56 8b 75 08 8d 85 b4 bb ff ff 57 8b 7d 14 33 db "
        "50 e8 ?? ?? ?? ?? 8d 85 20 db ff ff 50",
        0x2e4, 0x318, 0x18, 0x600, 0, 0x5c, 0x20, 0, 1, 0x1c, 0, 2016 },
    { WORD_2013,   // 2013
        "55 8b ec 83 ec 24 8b 45 0c 8b 00 53 8b 5d 10 89 45 fc 8b 43 18 56 57 a9 00 02 00 00 0f 85", 6,
        "8b b6 0e 03 00 00 8b 16 ff 73 10 8d 4a 1c e8 ?? ?? ?? ?? 8d 50 01 8b ce eb", 14,
        { "8b 73 0c 8b 8e e4 02 00 00 85 c9 0f 84", "33 ff 39 7b 14 0f 8f", "8b 51 58 f6 c2 20 0f 85" },
        NULL,
        "55 8b ec b8 68 44 00 00 e8 ?? ?? ?? ?? a1 ?? ?? ?? ?? 33 c5 89 45 fc 53 56 8b 75 08 57 8b 7d 14 8d 85 98 bb ff ff 50 33 "
        "db e8 ?? ?? ?? ?? 8d 85 1c db ff ff 50",
        0x2e4, 0x30e, 0x18, 0x200, 0, 0x58, 0x20, 0, 1, 0x1c, 0, 2013 } };
#else   // 64-bit: 365 = 16.0.20625, 20729 and 20827 (by symbol name); v2024 = LTSC 2024, 16.0.17932 (by structure)
static const char* const kColInfo[] = {
    // 16.0.20625, 20729 and 20827
    "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 30 48 8b 42 10 45 33 ff 4c 8b b4 24 90 00 00 00 41 8b d9 "
    "48 89 44 24 70 41 8b e8 48 8b f1 45 89 06",
    // Word 2024 (16.0.17932)
    "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 20 57 41 54 41 55 41 56 41 57 48 83 ec 30 4c 8b b4 24 80 00 00 00 41 8b d9 "
    "4c 8b 6a 10 41 8b e8 4c 8b bc 24 88 00 00 00 48 8b f9 45 89 06 f7 41 18 00 40 00 00",
    // 16.0.19127
    "48 89 5c 24 10 55 56 57 41 54 41 55 41 56 41 57 48 83 ec 30 48 8b 42 10 45 33 e4 4c 8b bc 24 90 00 00 00 41 8b d9 "
    "4c 8b b4 24 98 00 00 00 41 8b e8 48 89 44 24 70 48 8b f9 45 89 07" };
static const char kColInfo64v14334[] =   // 16.0.14334 and 10417 (LTSC 2021, 2019): the same arguments
    "4c 8b dc 49 89 5b 08 49 89 6b 10 49 89 73 20 57 41 54 41 55 41 56 41 57 48 83 ec 30 4c 8b b4 24 80 00 00 00 41 8b d9 4c "
    "8b 7a 10 41 8b e8 48 8b f9 45 89 06 f7 81";
static const char kColInfo64v10417[] =
    "4c 8b dc 49 89 5b 08 49 89 6b 10 49 89 73 20 57 41 54 41 55 41 56 41 57 48 83 ec 30 48 8b b4 24 80 00 00 00 41 8b d9 4c "
    "8b 7a 10 41 8b e8 48 8b f9 44 89 06 f7 41 7c";
static const char kColInfo64v2016[] =   // 2016 MSI and 2013: the same arguments
    "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 20 57 41 54 41 55 41 56 41 57 48 83 ec 30 41 8b d9 45 33 ed 44 8b 4a 0c 41 8b "
    "e8 48 8b f9 45 85 c9 79 06 48 8b 02 44 03 08 48 8b 02 44 3b 48 30 72 05 8b 48 34 eb 03 41 8b cd 03 4a 08 48 8b b4 24 80";
static const char kColInfo64v2013[] =
    "48 89 5c 24 08 48 89 74 24 10 48 89 7c 24 20 55 48 8b ec 41 54 41 55 41 56 41 57 48 83 ec 30 41 8b d9 44 8b 4a 0c 45 33 "
    "ed 45 8b f0 48 8b f9 45 85 c9 79 06 48 8b 02 44 03 08 48 8b 02 44 3b 48 30 72 05 8b 48 34 eb 03 41 8b cd 03 4a 08 48 8b 75 30";
static const COLNEAR kColNear[] = { { WORD_2021, kColInfo64v14334, 7 }, { WORD_2019, kColInfo64v10417, 7 },
    { WORD_2016, kColInfo64v2016, 5 }, { WORD_2013, kColInfo64v2013, 5 } };
// "test flags, 2; je / jne L; res = [client+x]" and at L "res = [client+y]; jmp": x and y are read from here.
static const char kRes64[] = "40 f6 c5 02 ?? ?? 8b ?? ?? ?? 00 00 8b 0d";
static const char kResOther64[] = "8b ?? ?? ?? 00 00 eb";
static const char* const kCa[] = {
    // 16.0.20625, 20729 and 20827
    "48 89 5c 24 08 55 56 57 41 54 41 55 41 56 41 57 48 8d ac 24 70 ff ff ff 48 81 ec 90 01 00 00 49 8b d8 4c 8b fa 48 8b f9 "
    "45 33 e4 45 8b ec 44 89 a5 e0 00 00 00 4d 8b 70 10 49 8b c8 e8" };
static const char* const kXch[] = {
    // 16.0.20625 and 20729
    "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 ?? ba ff ff b8 ?? 46 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 85 ?? 45 00 00 45 8b f8 c6 85 ?? 1f 00 00 00 8b fa 48 c7 85 ?? 1f 00 00 00 00 00 00 48 8b d9 33 d2 "
    "41 b8 28 26 00 00 48 8d 8d ?? 1f 00 00 4d 8b f1",
    // 16.0.20827
    "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 ?? ba ff ff b8 ?? 46 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 85 ?? 45 00 00 48 8b d9 c6 85 ?? 1f 00 00 00 48 8d 8d ?? 1f 00 00 48 c7 85 ?? 1f 00 00 00 00 00 00 4d 8b f1 45 8b f8 8b fa" };
static const char* const kNm[] = {
    // 16.0.20625 and 20729
    "48 83 ec 68 4c 8b d2 44 8b d9 48 8b 52 10 49 8b 4a 20 8a 52 ?? e8 ?? ?? ?? ?? 4c 8b 8c 24 90 00 00 00 83 ca ff "
    "4c 89 4c 24 58 33 c9",
    // 16.0.20827
    "48 83 ec 68 48 8b 42 10 45 33 db 4c 8b 4a 20 44 8b d1 44 38 58 4d 75 4a 49 8b 49 48 48 8b 84 24 90 00 00 00 45 8b c8 48 89 44 24 58" };
static const char kXch64v2024[] =   // Word 2024 and 16.0.19127
    "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 ?? ba ff ff b8 ?? 46 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
    "48 33 c4 48 89 85 ?? 45 00 00 45 8b f8 8b fa 48 8b d9 33 f6 33 d2 40 88 b5 ?? 1f 00 00 41 b8 28 26 00 00 "
    "48 8d 8d ?? 1f 00 00 4d 8b f1";
static const ENDBUILD kEnd[] = {
    { WORD_NEW,   // Word 2024 (16.0.17932)
        "48 89 5c 24 08 48 89 74 24 10 55 57 41 54 41 56 41 57 48 8b ec 48 83 ec 50 49 8b d8 45 33 ff 45 8b 40 1c bf 00 04 00 00 "
        "45 8b f1 44 8b e2 48 8b f1 44 85 c7 74 ?? 4c 8b 81", 5,
        "49 8b 91 14 04 00 00 48 8d 4d ?? 45 8b c6 e8 ?? ?? ?? ?? 8b 50 04", 14,
        { "4c 8b 4b 10 41 8b 89 90 03 00 00 83 e9 01 0f 84", "44 39 7b 18 0f 8e", "8b 51 18 f6 c2 10 74" },
        NULL, kXch64v2024,
        0x390, 0x414, 0x1c, 0x600, 0, 0x18, 0x10 },
    { WORD_NEW,   // 16.0.20326 (2021 retail)
        "48 89 5c 24 08 48 89 74 24 10 55 57 41 54 41 56 41 57 48 8b ec 48 83 ec 50 41 8b f1 49 8b f8 44 8b e2 4c 8b f1 "
        "45 8b 40 20 41 f6 c0 20 0f 85", 5,
        "44 8b c6 48 8b 92 40 01 00 00 48 8d 4d ?? e8 ?? ?? ?? ?? 8b 70 04", 14,
        { "49 8b 17 8b 8a d8 00 00 00 83 e9 01 74", "39 5f 18 0f 8f", "4c 8b 49 10 41 38 99 bc 00 00 00 0f 85" },
        "48 89 5c 24 08 48 89 74 24 10 55 57 41 55 41 56 41 57 48 8b ec 48 83 ec 50 49 8b f8 4c 8b ea 48 8b f1 4d 8b 78 10 "
        "49 8b c8 e8 ?? ?? ?? ?? 44 8b f0 44 8b 47 20 8b 57 18 41 f6 c0 20",
        "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 90 ba ff ff b8 70 46 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
        "48 33 c4 48 89 85 60 45 00 00 45 8b f8 c6 85 48 1f 00 00 00 8b fa 48 c7 85 50 1f 00 00 00 00 00 00 48 8b d9 33 d2 "
        "41 b8 00 26 00 00 48 8d 8d 60 1f 00 00 4d 8b f1",
        0xd8, 0x140, 0x20, 0x20, 0x10, 0xbc, 0xff },
    { WORD_NEW,   // 16.0.19127 (2016 and 2019 retail)
        "48 89 5c 24 08 48 89 74 24 10 48 89 7c 24 20 55 41 56 41 57 48 8b ec 48 83 ec 50 45 8b f1 49 8b f8 44 8b fa 48 8b f1 "
        "45 8b 40 20 41 f6 c0 20 74", 5,
        "45 8b c6 48 8b 92 58 01 00 00 48 8d 4d ?? e8 ?? ?? ?? ?? 8b 50 04", 14,
        { "48 8b 57 10 8b 8a d0 00 00 00 83 e9 01 0f 84", "39 5f 18 0f 8e", "4c 8b 89 28 04 00 00 41 38 59 4c 74" },
        "48 89 5c 24 08 55 56 57 41 54 41 55 41 56 41 57 48 8b ec 48 83 ec 60 4d 8b f0 4c 8b ea 48 8b f1 49 8b 58 10 48 89 5d f8 "
        "45 8b 48 0c 45 85 c9 79",
        kXch64v2024,
        0xd0, 0x158, 0x20, 0x20, 0x428, 0x4c, 0xff },
    { WORD_2021,   // 16.0.14334 (LTSC 2021)
        "48 89 5c 24 08 48 89 74 24 10 48 89 7c 24 20 55 41 54 41 55 41 56 41 57 48 8b ec 48 83 ec 50 49 8b d8 33 ff 45 8b 40 1c "
        "41 bf 00 04 00 00", 5,
        "48 8b 98 14 04 00 00 48 8b d3 48 8b 4b 24 e8 ?? ?? ?? ?? 8d 50 01 48 8b cb e8 ?? ?? ?? ?? e9", 14,
        { "41 8b 89 a0 03 00 00 83 e9 01 75", "39 7b 18 0f 8f", "8b 91 94 00 00 00 f6 c2 10 0f 85" },
        NULL,
        "40 55 53 56 57 41 54 41 56 41 57 48 8d ac 24 90 bb ff ff b8 70 45 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? 48 "
        "33 c4 48 89 85 60 44 00 00 45 8b f8 8b fa 48 8b d9 45 33 e4 33 d2",
        0x3a0, 0x414, 0x1c, 0x600, 0, 0x94, 0x10, 25, 0, 0x24, 8 },
    { WORD_2019,   // 16.0.10417 (LTSC 2019)
        "48 89 5c 24 08 48 89 6c 24 10 48 89 74 24 18 57 41 54 41 55 41 56 41 57 48 83 ec 50 49 8b d8 45 33 ed 45 8b 40 1c 41 be "
        "00 04 00 00", 5,
        "48 8b 99 f4 03 00 00 44 8b c7 48 8b 13 48 8b 4a 1c e8 ?? ?? ?? ?? 48 8b 0b 8d 50 01 e8 ?? ?? ?? ?? 90 e9", 17,
        { "8b 81 98 03 00 00 85 c0 0f 84", "44 39 6b 18 0f 8f", "8b 51 7c f6 c2 10 0f 85" },
        NULL,
        "48 89 5c 24 18 55 56 57 41 56 41 57 48 8d ac 24 60 bb ff ff b8 a0 45 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? "
        "48 33 c4 48 89 85 90 44 00 00 33 f6 48 8b d9",
        0x398, 0x3f4, 0x1c, 0x600, 0, 0x7c, 0x10, 28, 1, 0x1c, 0 },
    { WORD_2016,   // 2016 MSI
        "48 8b c4 48 89 58 08 48 89 68 10 48 89 70 18 48 89 78 20 41 54 41 56 41 57 48 83 ec 50 48 8b f1 33 ed 41 8b 48 20 41 b9 "
        "00 04 00 00", 7,
        "49 8b 98 2c 04 00 00 44 8b 47 18 48 8b 13 48 8d 4a 1c e8 ?? ?? ?? ?? 48 8b 0b ff c0 eb", 18,
        { "4d 8b 40 10 41 8b 80 d8 03 00 00 85 c0 0f 84", "41 39 68 1c 0f 8f", "8b 56 78 f6 c2 20 0f 85" },
        NULL,
        "53 55 56 57 41 56 b8 60 45 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 84 24 50 45 00 00 48 8b d9 "
        "49 8b f1 48 8d 4c 24 30 45 8b f0 8b fa 33 ed",
        0x3d8, 0x42c, 0x20, 0x600, 0, 0x78, 0x20, 0, 1, 0x1c, 0, 2016 },
    { WORD_2013,   // 2013
        "4c 8b dc 49 89 5b 08 49 89 73 18 49 89 7b 20 49 89 53 10 55 48 8b ec 41 54 41 55 41 56 41 57 48 83 ec 50 41 8b 40 20 44 "
        "8b 2a", 7,
        "49 8b 98 1a 04 00 00 44 8b 46 18 48 8b 13 48 8d 4a 1c e8 ?? ?? ?? ?? 48 8b 0b ff c0 eb", 18,
        { "4d 8b 40 10 41 8b 88 d8 03 00 00 85 c9 0f 84", "45 39 60 1c 0f 8f", "8b 51 70 f6 c2 20 0f 85" },
        NULL,
        "48 89 5c 24 18 55 48 8b ec 56 57 41 56 41 57 b8 a0 45 00 00 e8 ?? ?? ?? ?? 48 2b e0 48 8b 05 ?? ?? ?? ?? 48 33 c4 48 89 "
        "45 d0 48 8b d9 48 8d 4c 24 30 4d 8b f1 45 8b f8 8b fa 33 f6",
        0x3d8, 0x41a, 0x20, 0x200, 0, 0x70, 0x20, 0, 1, 0x1c, 0, 2013 } };
#endif
#define MAX_CHAIN 500
#define CHP_VANISH_DWORD 0   // fVanish = CHP dword 0, bit 16 (live: hidden mark 40018000, plain 40008000)
#define CHP_VANISH_BIT 16

static volatile LONG g_gapOn = 0, g_gapTwips = 720, g_runIn = 0;

// Pure: rewrites n column entries {gapBefore, width} so every gap is gapTwips; the total width is kept.
// Returns 1 if changed, 0 if left as is (n < 2, bad input, or columns would get no width).
__declspec(dllexport) int FtnLayColumns(int* cols, int n, int res, int gapTwips) {
    if (!cols || n < 2 || n > 64 || res <= 0 || gapTwips < 0) return 0;
    long long total = 0;
    for (int i = 0; i < n; i++) total += (long long)cols[2 * i] + cols[2 * i + 1];
    long long gap = ((long long)gapTwips * res + 720) / 1440;
    long long free = total - gap * (n - 1);
    if (free < n) return 0;
    long long w = free / n, rest = free - w * n;
    for (int i = 0; i < n; i++) { cols[2 * i] = i ? (int)gap : 0; cols[2 * i + 1] = (int)(w + (i == n - 1 ? rest : 0)); }
    return 1;
}

static long WINAPI HookColInfo(void* client, void* nm, ULONG flags, long maxCols, ULONG* dir, int* cols, long* n) {
    long hr = g_origColInfo(client, nm, flags, maxCols, dir, cols, n);
    if (hr == 0 && g_gapOn && n && *n >= 2) {
        int res = *(int*)((BYTE*)client + ((flags & 2) ? g_resV : g_resU));
        FtnLayColumns(cols, *n, res, g_gapTwips);
    }
    return hr;
}

static char g_log[MAX_PATH];

// Nonzero if cp - 1 in the DOD is a hidden paragraph mark.
static int HiddenMarkBefore(void* dod, long cp) {
    static __declspec(thread) DWORD chp[0x800 / 4];
    chp[CHP_VANISH_DWORD] = 0;
    unsigned short ch = g_end && g_end->old ? ((PFNXCH16)g_xch)(dod, cp - 1, 0, chp) : g_xch(dod, cp - 1, 0, chp);
    int r = ch == 13 && ((chp[CHP_VANISH_DWORD] >> CHP_VANISH_BIT) & 1);
    if (g_log[0]) {
        HANDLE f = CreateFileA(g_log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
        if (f != INVALID_HANDLE_VALUE) {
            char b[128]; int n = wsprintfA(b, "cp=%ld ch=%u chp0=%08lx joined=%d\r\n", cp, ch, chp[0], r);
            DWORD w; WriteFile(f, b, n, &w, NULL); CloseHandle(f);
        }
    }
    return r;
}

static void LogLine(const char* fmt, long a, long b, long c, long d) {
    if (!g_log[0]) return;
    HANDLE f = CreateFileA(g_log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, 0, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    char b2[160]; int n = wsprintfA(b2, fmt, a, b, c, d); DWORD w; WriteFile(f, b2, n, &w, NULL); CloseHandle(f);
}

// Builds of kEnd: does Word take this footnote segment's end from the note? Not in a table's cell, nor in the client's mode.
static BOOL EndsWithNote(BYTE* client, BYTE* seg) {
    if (*(long*)(seg + SEG_DEPTH + (g_end->old ? 4 : 0)) > 0 || (*(DWORD*)(seg + g_end->segFlags) & g_end->cell)) return FALSE;
    return !((g_end->opts ? *(BYTE**)(client + g_end->opts) : client)[g_end->mode] & g_end->modeBits);
}

// A cp of the PLC of 2016 MSI and 2013, as Word reads it: {count, count if flags & 4, ., gap index, gap delta, ., flags, cps}.
static long PlcCp(const DWORD* plc, DWORD i) {
    DWORD n = plc[plc[6] & 4 ? 1 : 0];
    return (long)(plc[7 + (i < n ? i : n)] + (i >= plc[3] ? plc[4] : 0));
}

// The footnote (cp range) that holds cp; out is left as it is if there is none.
static void NoteOf(long* out, BYTE* dod, long cp) {
    BYTE* plc = *(BYTE**)(dod + g_end->plc);
    if (plc && g_caOfNote) { g_caOfNote(out, plc, cp); return; }
    if (plc && g_end->held) plc = *(BYTE**)plc;
    if (!plc) return;
    int i = g_indexOf(g_end->old ? plc + g_end->cps : *(void**)(plc + g_end->cps), plc, cp);
    if (i < 0 || i + 1 >= *(int*)(plc + g_end->count)) return;   // the last entry is what follows the last note
    if (g_end->old) { out[0] = PlcCp((DWORD*)plc, i); out[1] = PlcCp((DWORD*)plc, i + 1); return; }
    out[0] = CP_OF(plc, i); out[1] = CP_OF(plc, i + 1);
}

static void* WWCALL HookCa(long* out, void* client, void* seg) {
    void* r = g_origCa(out, client, seg);
    if (!g_runIn || !out || out[1] <= out[0]) return r;
    BYTE* dod = *(BYTE**)(out + 2);
    if (!dod || *(DWORD*)(dod + (g_end ? g_end->kind : DOD_KIND)) != 0x800) return r;
    if (g_end && !EndsWithNote((BYTE*)client, (BYTE*)seg)) return r;
    if (out[0] > 0 && HiddenMarkBefore(dod, out[0])) { out[0] = out[1]; return r; }   // drawn by the note before
    // First note of a chain: its block runs on through every following note joined by a hidden final mark.
    long lim = out[1];
    for (int k = 0; k < MAX_CHAIN && HiddenMarkBefore(dod, lim); k++) {
        long next[4] = { 0 };
        if (g_end) NoteOf(next, dod, lim);
        else {
            void* nm = NULL;
            g_nm(3, dod, lim, 0, &nm);
            if (!nm) break;
            g_origCa(next, client, nm);
            if (*(BYTE**)(next + 2) != dod) break;
        }
        LogLine("  next of %ld: %ld-%ld\r\n", lim, next[0], next[1], 0);
        if (next[0] != lim || next[1] <= lim) break;
        lim = next[1];
    }
    if (lim != out[1]) LogLine("CA %ld-%ld widened to %ld\r\n", out[0], out[1], lim, 0);
    out[1] = lim;
    return r;
}

// The same two rules as HookCa. r = Word's own answer, 0 or 1.
static int AtEnd(int r, void* client, long cp, BYTE* seg, long cpFirst) {
    BYTE* dod = g_runIn && seg ? *(BYTE**)(seg + SEG_DOD) : NULL;
    if (!dod || *(DWORD*)(dod + g_end->kind) != 0x800 || !EndsWithNote((BYTE*)client, seg)) return r;
    if (cpFirst > 0 && HiddenMarkBefore(dod, cpFirst)) return 1;            // drawn by the note before
    if (!r) return 0;
    long ca[2] = { -1, -1 };
    NoteOf(ca, dod, cpFirst);
    long lim = ca[1];
    if (lim <= cpFirst || cp < lim) return r;
    for (int k = 0; k < MAX_CHAIN && cp >= lim && HiddenMarkBefore(dod, lim); k++) {
        long next[2] = { -1, -1 };
        NoteOf(next, dod, lim);
        if (next[0] != lim || next[1] <= lim) break;
        lim = next[1];
    }
    LogLine("at end: cp=%ld first=%ld end=%ld widened to %ld\r\n", cp, cpFirst, ca[1], lim);
    return cp >= lim;
}

static int WWCALL HookAtEnd(void* client, long cp, BYTE* seg, long cpFirst) {
    int r = (BYTE)g_atEnd(client, cp, seg, cpFirst);   // 16.0.19127 and 20326 set only al
    return AtEnd(r, client, cp, seg, cpFirst);
}
static int WINAPI HookAtEnd16(void* client, long cp, BYTE* seg) {
    int r = ((PFNATEND16)g_atEnd)(client, cp, seg);
    return AtEnd(r, client, cp, seg, *(long*)(seg + SEG_DEPTH));
}
static int WINAPI HookAtEnd13(void* client, long* cp, BYTE* seg, int next) {
    long at = *cp;
    int r = ((PFNATEND13)g_atEnd)(client, cp, seg, next);
    return AtEnd(r, client, at, seg, *(long*)(seg + SEG_DEPTH));
}

// Settings from the add-in. gapTwips < 0 = Word's own gap. Returns a bit mask of installed hooks (1 = columns, 2 = run-in).
static void Install(void);
__declspec(dllexport) int WINAPI FtnLayConfigure(int gapTwips, int runIn) {
    static volatile LONG tried; if (!InterlockedExchange(&tried, 1)) Install();     // the first call hooks Word
    InterlockedExchange(&g_gapTwips, gapTwips < 0 ? 720 : gapTwips);
    InterlockedExchange(&g_gapOn, gapTwips >= 0);
    InterlockedExchange(&g_runIn, runIn && g_runInOk ? 1 : 0);
    return (g_origColInfo ? 1 : 0) | (g_runInOk ? 2 : 0);
}

// Test entry for CreateRemoteThread (one argument): low 16 bits = gapTwips + 1 (0 = Word's gap), bit 16 = run-in on.
__declspec(dllexport) DWORD WINAPI FtnLayRemote(LPVOID p) {
    INT_PTR v = (INT_PTR)p;
    return (DWORD)FtnLayConfigure((int)(v & 0xFFFF) - 1, (int)((v >> 16) & 1));
}

#ifdef _M_IX86
#define FIND FindUnique32
#define MATCHES Matches32
#define HOOK(at, len, hook, orig) Hook32(at, len, -1, (void*)(hook), (void**)(orig))
#else
#define FIND FindUnique64
#define MATCHES Matches64
#define HOOK(at, len, hook, orig) Hook64(at, len, (void*)(hook), (void**)(orig))
#endif
#define FINDANY(ww, sigs) FindAny(ww, sigs, ARRAYSIZE(sigs))
static BYTE* FindAny(HMODULE ww, const char* const* sig, int n) { BYTE* f = NULL; for (int i = 0; i < n && !f; i++) f = FIND(ww, sig[i]); return f; }
static BYTE* Callee(BYTE* call) { return call + 5 + *(INT32*)(call + 1); }
// Run-in in the builds of kEnd: every part is found, or nothing is hooked.
static void InstallAtEnd(HMODULE ww, int rows) {
    const ENDBUILD* b = kEnd; BYTE* end = NULL;
    for (int i = 0; i < ARRAYSIZE(kEnd) && !end; i++) { b = &kEnd[i]; end = b->rows & rows ? FIND(ww, b->atEnd) : NULL; }
    if (!end) return;
    BOOL apart = b->cpAt || b->old, read[3] = { 0 };
    BYTE* call = apart ? FIND(ww, b->noteCall) : NULL;
    if (call && b->cpAt) g_cpOf = (PFNCPOF)Callee(call + b->cpAt);
    if (call) call += b->callAt;
    for (int i = 0; i < 0x300; i++) {
        if (!call && !apart && MATCHES(end + i, b->noteCall)) call = end + i + b->callAt;
        for (int k = 0; k < 3; k++) read[k] |= !b->reads[k] || MATCHES(end + i, b->reads[k]);
    }
    BYTE* ca = b->ca ? FIND(ww, b->ca) : NULL;
    g_xch = (PFNXCH)FIND(ww, b->xch);
    if (!call || !read[0] || !read[1] || !read[2] || !g_xch || (b->ca && !ca)) return;
    if (apart) g_indexOf = (PFNINDEX)Callee(call); else g_caOfNote = (PFNCANOTE)Callee(call);
    g_end = b;
    void* hook = b->old == 2016 ? (void*)HookAtEnd16 : b->old == 2013 ? (void*)HookAtEnd13 : (void*)HookAtEnd;
    g_runInOk = (!ca || HOOK(ca, 5, HookCa, &g_origCa)) && HOOK(end, b->len, hook, &g_atEnd);
}

// The gap in the builds of kColNear.
static void InstallColInfoNear(HMODULE ww, int rows) {
    BYTE* f = NULL; int len = 0;
    for (int i = 0; i < ARRAYSIZE(kColNear) && !f; i++) {
        if (kColNear[i].rows & rows) f = FIND(ww, kColNear[i].sig);
        len = kColNear[i].len;
    }
    for (int i = 0x80; f && i < 0x140; i++) {
        if (!MATCHES(f + i, kResNear)) continue;
        g_resV = (signed char)f[i + 4]; g_resU = (signed char)f[i + 9];
        HOOK(f, len, HookColInfo, &g_origColInfo);
        break;
    }
}

// Test log: only if a file ftnlay.log already exists beside the DLL.
static void FindLog(void) {
    HMODULE h; char path[MAX_PATH];
    if (!GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)FindLog, &h)) return;
    DWORD n = GetModuleFileNameA(h, path, MAX_PATH);
    while (n && path[n - 1] != '\\') n--;
    if (!n || n + 11 > MAX_PATH) return;
    lstrcpyA(path + n, "ftnlay.log");
    if (GetFileAttributesA(path) != INVALID_FILE_ATTRIBUTES) lstrcpyA(g_log, path);
}
static void Install(void) {
    FindLog();
    HMODULE ww = GetModuleHandleW(L"wwlib.dll");
    if (!ww) return;
    int rows = WordRows(ww); BOOL isNew = (rows & WORD_NEW) != 0;   // only what can fit this Word is looked for
    BYTE *f = NULL, *ca = NULL;
#ifdef _M_IX86
    int v = -1;
    while (isNew && !f && ++v < ARRAYSIZE(kColInfo)) f = FindUnique32(ww, kColInfo[v].sig);
    if (f) {
        int at = 0;
        for (int i = 0x80; i < 0x140 && !at; i++) if (Matches32(f + i, kColInfo[v].res)) at = i;
        if (at) {
            g_resV = *(int*)(f + at + 2); g_resU = *(int*)(f + at + 10);
            Hook32(f, kColInfo[v].len, -1, (void*)HookColInfo, (void**)&g_origColInfo);
        }
    } else InstallColInfoNear(ww, rows);
    if (isNew) ca = FINDANY(ww, kCa);
    if (ca) {
        g_xch = (PFNXCH)FINDANY(ww, kXch);
        g_nm = (PFNNM)FINDANY(ww, kNm);
        if (g_xch && g_nm) g_runInOk = Hook32(ca, 5, -1, (void*)HookCa, (void**)&g_origCa);
    }
#else
    if (isNew) f = FINDANY(ww, kColInfo);
    for (int i = 0x80; f && i < 0x140; i++) {
        BYTE* t = f + i;
        if (!Matches64(t, kRes64) || (t[4] != 0x74 && t[4] != 0x75) || !Matches64(t + 6 + (signed char)t[5], kResOther64)) continue;
        int next = *(int*)(t + 8), other = *(int*)(t + 6 + (signed char)t[5] + 2);
        g_resV = t[4] == 0x74 ? next : other; g_resU = t[4] == 0x74 ? other : next;     // je: the next line is for flags & 2
        Hook64(f, 5, (void*)HookColInfo, (void**)&g_origColInfo);
        break;
    }
    if (!f) InstallColInfoNear(ww, rows);
    if (isNew) ca = FINDANY(ww, kCa);
    if (ca) {
        g_xch = (PFNXCH)FINDANY(ww, kXch);
        g_nm = (PFNNM)FINDANY(ww, kNm);
        if (g_xch && g_nm) g_runInOk = Hook64(ca, 5, (void*)HookCa, (void**)&g_origCa);
    }
#endif
    if (!ca) InstallAtEnd(ww, rows);
}

