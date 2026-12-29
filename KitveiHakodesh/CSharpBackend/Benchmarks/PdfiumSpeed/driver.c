/* Loads one pdfium.dll and makes the calls PdfiumTextExtractor.cs makes.
   driver DLL time REPS PDF...      CPU time of reading every page's text REPS times
   driver DLL dump OUT PDF...       OUT.txt = raw UTF-16 text of every page; OUT.tsv = per page: characters, hash of the
                                    character boxes + text indexes, hash of the drawn page (the first 2 pages of a file and every 25th);
                                    a page that does not load = characters -1 */
#include <windows.h>
#include <psapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef void *P;
typedef struct { unsigned long len; int (*get)(void *, unsigned long, unsigned char *, unsigned long); void *param; } Access;
typedef unsigned long long U;
static HMODULE lib;
static void *fn(const char *n) { void *f = (void *)GetProcAddress(lib, n); if (!f) { printf("missing export %s\n", n); exit(3); } return f; }
#define F(r, n, a) static r (*n) a
F(void, FPDF_InitLibrary, (void)); F(P, FPDF_LoadCustomDocument, (Access *, const char *)); F(void, FPDF_CloseDocument, (P));
F(int, FPDF_GetPageCount, (P)); F(unsigned long, FPDF_GetLastError, (void)); F(P, FPDF_LoadPage, (P, int)); F(void, FPDF_ClosePage, (P)); F(P, FPDFText_LoadPage, (P));
F(void, FPDFText_ClosePage, (P)); F(int, FPDFText_CountChars, (P)); F(int, FPDFText_GetText, (P, int, int, unsigned short *));
F(int, FPDFText_GetCharBox, (P, int, double *, double *, double *, double *)); F(int, FPDFText_GetCharIndexFromTextIndex, (P, int));
F(float, FPDF_GetPageWidthF, (P)); F(float, FPDF_GetPageHeightF, (P)); F(P, FPDFBitmap_CreateEx, (int, int, int, void *, int));
F(int, FPDFBitmap_FillRect, (P, int, int, int, int, unsigned long)); F(void *, FPDFBitmap_GetBuffer, (P)); F(int, FPDFBitmap_GetStride, (P));
F(void, FPDFBitmap_Destroy, (P)); F(void, FPDF_RenderPageBitmap, (P, P, int, int, int, int, int, int));
static int rd(void *f, unsigned long p, unsigned char *b, unsigned long n) { return !fseek(f, p, SEEK_SET) && fread(b, 1, n, f) == n; }
static double cpu(void) { FILETIME c, e, k, u; GetProcessTimes(GetCurrentProcess(), &c, &e, &k, &u);
  return ((((U)k.dwHighDateTime << 32) + k.dwLowDateTime) + (((U)u.dwHighDateTime << 32) + u.dwLowDateTime)) * 1e-7; }
static U hash(U h, const void *d, size_t n) { const unsigned char *p = d; while (n--) h = (h ^ *p++) * 1099511628211ull; return h; }
/* everything written is on its way before the process ends, whatever the DLL does as it is unloaded */
static int done(int code) { fflush(NULL); return code; }
int main(int c, char **v) {
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
  lib = LoadLibraryExA(v[1], 0, LOAD_WITH_ALTERED_SEARCH_PATH);
  if (!lib) { printf("cannot load %s: %lu\n", v[1], GetLastError()); return 2; }
#define G(n) n = fn(#n)
  G(FPDF_InitLibrary); G(FPDF_LoadCustomDocument); G(FPDF_CloseDocument); G(FPDF_GetPageCount); G(FPDF_GetLastError); G(FPDF_LoadPage); G(FPDF_ClosePage);
  G(FPDFText_LoadPage); G(FPDFText_ClosePage); G(FPDFText_CountChars); G(FPDFText_GetText); G(FPDFText_GetCharBox);
  G(FPDFText_GetCharIndexFromTextIndex); G(FPDF_GetPageWidthF); G(FPDF_GetPageHeightF); G(FPDFBitmap_CreateEx); G(FPDFBitmap_FillRect);
  G(FPDFBitmap_GetBuffer); G(FPDFBitmap_GetStride); G(FPDFBitmap_Destroy); G(FPDF_RenderPageBitmap);
  FPDF_InitLibrary();
  int dump = !strcmp(v[2], "dump"), reps = dump ? 1 : atoi(v[3]);
  FILE *txt = 0, *tsv = 0; char name[1024];
  if (dump) { sprintf(name, "%s.txt", v[3]); txt = fopen(name, "wb"); sprintf(name, "%s.tsv", v[3]); tsv = fopen(name, "wb"); }
  long pages = 0, chars = 0; double t0 = cpu();
  for (int r = 0; r < reps; r++) for (int i = 4; i < c; i++) {
    FILE *f = fopen(v[i], "rb"); fseek(f, 0, SEEK_END); Access a = { (unsigned long)ftell(f), rd, f };
    P d = FPDF_LoadCustomDocument(&a, 0); if (!d) { printf("cannot open: error %lu\n", FPDF_GetLastError()); return done(4); }
    int n = FPDF_GetPageCount(d);
    for (int k = 0; k < n; k++) {
      P p = FPDF_LoadPage(d, k); if (!p) { if (dump) fprintf(tsv, "%d\t%d\t-1\t0\t0\t0\n", i - 3, k + 1); continue; }
      P t = FPDFText_LoadPage(p); int m = t ? FPDFText_CountChars(t) : 0, w = 0; unsigned short *s = 0;
      if (m > 0) { s = calloc(m + 1, 2); w = FPDFText_GetText(t, 0, m, s); chars += m; }
      if (dump) {
        if (w) fwrite(s, 2, w, txt); U h = 14695981039346656037ull, b = h;
        for (int j = 0; j < m; j++) { double x[4] = { 0 }; int ok = FPDFText_GetCharBox(t, j, x, x + 1, x + 2, x + 3), q = FPDFText_GetCharIndexFromTextIndex(t, j);
          h = hash(hash(hash(h, x, sizeof x), &ok, 4), &q, 4); }
        if (k < 2 || k % 25 == 0) { int W = (int)(FPDF_GetPageWidthF(p) * 1.4f), H = (int)(FPDF_GetPageHeightF(p) * 1.4f); P bm = FPDFBitmap_CreateEx(W, H, 1, 0, 0);
          FPDFBitmap_FillRect(bm, 0, 0, W, H, 0xFFFFFFFF); FPDF_RenderPageBitmap(bm, p, 0, 0, W, H, 0, 0x09);
          char *px = FPDFBitmap_GetBuffer(bm); int st = FPDFBitmap_GetStride(bm); for (int y = 0; y < H; y++) b = hash(b, px + (size_t)y * st, W); FPDFBitmap_Destroy(bm); }
        fprintf(tsv, "%d\t%d\t%d\t%d\t%llx\t%llx\n", i - 3, k + 1, m, w, h, b);
      }
      free(s); if (t) FPDFText_ClosePage(t); FPDF_ClosePage(p); pages++;
    }
    FPDF_CloseDocument(d); fclose(f);
  }
  PROCESS_MEMORY_COUNTERS mem = { sizeof mem }; double t = cpu() - t0; GetProcessMemoryInfo(GetCurrentProcess(), &mem, sizeof mem);
  printf("%.4f %ld %ld %.0f\n", t, pages, chars, mem.PeakPagefileUsage / 1048576.0);
  return done(0);
}
