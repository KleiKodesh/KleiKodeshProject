using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// The PDFium calls the text extraction uses (pdfium.dll of the bblanchon.PDFium.Win32 package, win-x64). Source-generated
/// imports (AOT-safe). PDFium is not thread-safe: every call goes through <see cref="PdfiumTextExtractor"/>'s lock.
/// </summary>
internal static partial class PdfiumNative
{
    private const string Library = "pdfium";

    [LibraryImport(Library, EntryPoint = "FPDF_InitLibrary")]
    internal static partial void InitLibrary();

    [LibraryImport(Library, EntryPoint = "FPDF_LoadMemDocument64")]
    internal static unsafe partial nint LoadMemDocument64(byte* data, nuint size, byte* password);

    [LibraryImport(Library, EntryPoint = "FPDF_GetLastError")]
    internal static partial uint GetLastError();

    [LibraryImport(Library, EntryPoint = "FPDF_CloseDocument")]
    internal static partial void CloseDocument(nint document);

    [LibraryImport(Library, EntryPoint = "FPDF_GetPageCount")]
    internal static partial int GetPageCount(nint document);

    [LibraryImport(Library, EntryPoint = "FPDF_LoadPage")]
    internal static partial nint LoadPage(nint document, int pageIndex);

    [LibraryImport(Library, EntryPoint = "FPDF_ClosePage")]
    internal static partial void ClosePage(nint page);

    [LibraryImport(Library, EntryPoint = "FPDFText_LoadPage")]
    internal static partial nint TextLoadPage(nint page);

    [LibraryImport(Library, EntryPoint = "FPDFText_ClosePage")]
    internal static partial void TextClosePage(nint textPage);

    [LibraryImport(Library, EntryPoint = "FPDFText_CountChars")]
    internal static partial int TextCountChars(nint textPage);

    /// <summary>UTF-16 text of <paramref name="count"/> characters from <paramref name="start"/> into <paramref name="buffer"/>
    /// (count + 1 slots: a NUL is written); returns the characters written, the NUL included.</summary>
    [LibraryImport(Library, EntryPoint = "FPDFText_GetText")]
    internal static unsafe partial int TextGetText(nint textPage, int start, int count, char* buffer);

    /// <summary>The box of character <paramref name="index"/> in page points (PDF space: y grows upward). False: no box.</summary>
    [LibraryImport(Library, EntryPoint = "FPDFText_GetCharBox")]
    internal static unsafe partial int TextGetCharBox(nint textPage, int index, double* left, double* right, double* bottom, double* top);

    [LibraryImport(Library, EntryPoint = "FPDF_GetPageWidthF")]
    internal static partial float GetPageWidthF(nint page);

    [LibraryImport(Library, EntryPoint = "FPDF_GetPageHeightF")]
    internal static partial float GetPageHeightF(nint page);

    /// <summary>The page's /Rotate in quarter turns (0-3).</summary>
    [LibraryImport(Library, EntryPoint = "FPDFPage_GetRotation")]
    internal static partial int PageGetRotation(nint page);

    /// <summary>A BGRx bitmap (alpha 0: 4 bytes per pixel, the 4th unused).</summary>
    [LibraryImport(Library, EntryPoint = "FPDFBitmap_Create")]
    internal static partial nint BitmapCreate(int width, int height, int alpha);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_FillRect")]
    internal static partial int BitmapFillRect(nint bitmap, int left, int top, int width, int height, uint color);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_GetBuffer")]
    internal static partial nint BitmapGetBuffer(nint bitmap);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_GetStride")]
    internal static partial int BitmapGetStride(nint bitmap);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_Destroy")]
    internal static partial void BitmapDestroy(nint bitmap);

    /// <summary>Draws the page scaled to <paramref name="sizeX"/> x <paramref name="sizeY"/> pixels at (<paramref name="startX"/>,
    /// <paramref name="startY"/>) of the bitmap (negative = the part above / left of the bitmap is cut off).</summary>
    [LibraryImport(Library, EntryPoint = "FPDF_RenderPageBitmap")]
    internal static partial void RenderPageBitmap(nint bitmap, nint page, int startX, int startY, int sizeX, int sizeY, int rotate, int flags);

    /// <summary>FPDF_RenderPageBitmap flags: annotations drawn.</summary>
    internal const int RenderAnnotations = 0x01;

    /// <summary>FPDF_GetLastError codes.</summary>
    internal static string ErrorText(uint code) => code switch
    {
        1 => "unknown error",
        2 => "file not found or could not be opened",
        3 => "not a PDF or corrupted",
        4 => "password required or incorrect",
        5 => "unsupported security scheme",
        6 => "page not found or content error",
        _ => $"error {code}",
    };
}
