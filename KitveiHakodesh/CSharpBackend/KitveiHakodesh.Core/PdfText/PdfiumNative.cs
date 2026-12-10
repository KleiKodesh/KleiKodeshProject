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

    /// <summary>FPDF_FILEACCESS: PDFium reads the file through <see cref="GetBlock"/> only where it needs to (unsigned long = 32 bits on Windows).</summary>
    [StructLayout(LayoutKind.Sequential)]
    internal unsafe struct FileAccess
    {
        public uint FileLength;
        public delegate* unmanaged[Cdecl]<nint, uint, byte*, uint, int> GetBlock;
        public nint Param;
    }

    [LibraryImport(Library, EntryPoint = "FPDF_LoadCustomDocument")]
    internal static unsafe partial nint LoadCustomDocument(FileAccess* access, byte* password);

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

    /// <summary>The character index of position <paramref name="textIndex"/> in the page's text (FPDFText_GetText leaves some
    /// characters out and adds others, so the two differ); -1 = none.</summary>
    [LibraryImport(Library, EntryPoint = "FPDFText_GetCharIndexFromTextIndex")]
    internal static partial int TextGetCharIndexFromTextIndex(nint textPage, int textIndex);

    /// <summary>A point in page space to the device space of a page drawn at (startX, startY) sized sizeX x sizeY with
    /// <paramref name="rotate"/> (0-3 quarter turns on top of the page's own /Rotate). The page's rotation and crop box are applied.</summary>
    [LibraryImport(Library, EntryPoint = "FPDF_PageToDevice")]
    internal static unsafe partial int PageToDevice(nint page, int startX, int startY, int sizeX, int sizeY, int rotate, double pageX, double pageY, int* deviceX, int* deviceY);

    /// <summary>The reverse of <see cref="PageToDevice"/>: a device pixel of the page drawn at (startX, startY) sized
    /// sizeX x sizeY to page space (user space points).</summary>
    [LibraryImport(Library, EntryPoint = "FPDF_DeviceToPage")]
    internal static unsafe partial int DeviceToPage(nint page, int startX, int startY, int sizeX, int sizeY, int rotate, int deviceX, int deviceY, double* pageX, double* pageY);

    [LibraryImport(Library, EntryPoint = "FPDF_GetPageWidthF")]
    internal static partial float GetPageWidthF(nint page);

    [LibraryImport(Library, EntryPoint = "FPDF_GetPageHeightF")]
    internal static partial float GetPageHeightF(nint page);

    /// <summary>A bitmap of <paramref name="format"/> (<see cref="BitmapGray"/>: 1 byte per pixel), its buffer PDFium's own.</summary>
    [LibraryImport(Library, EntryPoint = "FPDFBitmap_CreateEx")]
    internal static partial nint BitmapCreateEx(int width, int height, int format, nint firstScan, int stride);

    internal const int BitmapGray = 1;

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_FillRect")]
    internal static partial int BitmapFillRect(nint bitmap, int left, int top, int width, int height, uint color);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_GetBuffer")]
    internal static partial nint BitmapGetBuffer(nint bitmap);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_GetStride")]
    internal static partial int BitmapGetStride(nint bitmap);

    [LibraryImport(Library, EntryPoint = "FPDFBitmap_Destroy")]
    internal static partial void BitmapDestroy(nint bitmap);

    /// <summary>Draws the page into the bitmap: the page's top-left at (startX, startY), scaled to sizeX x sizeY pixels.</summary>
    [LibraryImport(Library, EntryPoint = "FPDF_RenderPageBitmap")]
    internal static partial void RenderPageBitmap(nint bitmap, nint page, int startX, int startY, int sizeX, int sizeY, int rotate, int flags);

    /// <summary>FPDF_RenderPageBitmap flags: annotations drawn; grayscale output.</summary>
    internal const int RenderAnnotations = 0x01, RenderGrayscale = 0x08;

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

    // The outline (bookmarks): a PDF's table of contents.
    [LibraryImport(Library, EntryPoint = "FPDFBookmark_GetFirstChild")]
    internal static partial nint BookmarkGetFirstChild(nint document, nint bookmark);

    [LibraryImport(Library, EntryPoint = "FPDFBookmark_GetNextSibling")]
    internal static partial nint BookmarkGetNextSibling(nint document, nint bookmark);

    /// <summary>The title as UTF-16LE with a terminating NUL; returns the bytes needed (unsigned long = 32 bits on Windows).</summary>
    [LibraryImport(Library, EntryPoint = "FPDFBookmark_GetTitle")]
    internal static unsafe partial uint BookmarkGetTitle(nint bookmark, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFBookmark_GetDest")]
    internal static partial nint BookmarkGetDest(nint document, nint bookmark);

    [LibraryImport(Library, EntryPoint = "FPDFBookmark_GetAction")]
    internal static partial nint BookmarkGetAction(nint bookmark);

    [LibraryImport(Library, EntryPoint = "FPDFAction_GetDest")]
    internal static partial nint ActionGetDest(nint document, nint action);

    /// <summary>The destination's 0-based page; -1 when none.</summary>
    [LibraryImport(Library, EntryPoint = "FPDFDest_GetDestPageIndex")]
    internal static partial int DestGetPageIndex(nint document, nint dest);
}
