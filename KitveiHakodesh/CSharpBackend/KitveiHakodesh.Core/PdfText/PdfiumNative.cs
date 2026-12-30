using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// The PDFium calls the text extraction uses (Pdfium/pdfium.dll, win-x64). Source-generated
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

    // What the check of a compressed PDF compares (PdfCompressVerifier). unsigned long = 32 bits on Windows.
    [LibraryImport(Library, EntryPoint = "FPDFPage_GetRotation")]
    internal static partial int PageGetRotation(nint page);

    [LibraryImport(Library, EntryPoint = "FPDF_GetPageLabel")]
    internal static unsafe partial uint GetPageLabel(nint document, int pageIndex, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFText_GetUnicode")]
    internal static partial uint TextGetUnicode(nint textPage, int index);

    [LibraryImport(Library, EntryPoint = "FPDFAction_GetType")]
    internal static partial uint ActionGetType(nint action);

    [LibraryImport(Library, EntryPoint = "FPDFAction_GetURIPath")]
    internal static unsafe partial uint ActionGetUriPath(nint document, nint action, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFDest_GetView")]
    internal static unsafe partial uint DestGetView(nint dest, uint* count, float* four);

    [LibraryImport(Library, EntryPoint = "FPDFLink_Enumerate")]
    internal static unsafe partial int LinkEnumerate(nint page, int* start, nint* link);

    [LibraryImport(Library, EntryPoint = "FPDFLink_GetAnnotRect")]
    internal static unsafe partial int LinkGetAnnotRect(nint link, float* four);

    [LibraryImport(Library, EntryPoint = "FPDFLink_GetDest")]
    internal static partial nint LinkGetDest(nint document, nint link);

    [LibraryImport(Library, EntryPoint = "FPDFLink_GetAction")]
    internal static partial nint LinkGetAction(nint link);

    [LibraryImport(Library, EntryPoint = "FPDFPage_GetAnnotCount")]
    internal static partial int PageGetAnnotCount(nint page);

    [LibraryImport(Library, EntryPoint = "FPDFPage_GetAnnot")]
    internal static partial nint PageGetAnnot(nint page, int index);

    [LibraryImport(Library, EntryPoint = "FPDFPage_CloseAnnot")]
    internal static partial void PageCloseAnnot(nint annot);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetSubtype")]
    internal static partial int AnnotGetSubtype(nint annot);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetRect")]
    internal static unsafe partial int AnnotGetRect(nint annot, float* four);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetFlags")]
    internal static partial int AnnotGetFlags(nint annot);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetColor")]
    internal static unsafe partial int AnnotGetColor(nint annot, int type, uint* r, uint* g, uint* b, uint* a);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_CountAttachmentPoints")]
    internal static partial nuint AnnotCountAttachmentPoints(nint annot);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetAttachmentPoints")]
    internal static unsafe partial int AnnotGetAttachmentPoints(nint annot, nuint index, float* eight);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetStringValue")]
    internal static unsafe partial uint AnnotGetStringValue(nint annot, byte* key, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFAnnot_GetAP")]
    internal static unsafe partial uint AnnotGetAppearance(nint annot, int mode, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFDoc_GetAttachmentCount")]
    internal static partial int GetAttachmentCount(nint document);

    [LibraryImport(Library, EntryPoint = "FPDFDoc_GetAttachment")]
    internal static partial nint GetAttachment(nint document, int index);

    [LibraryImport(Library, EntryPoint = "FPDFAttachment_GetName")]
    internal static unsafe partial uint AttachmentGetName(nint attachment, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFAttachment_GetFile")]
    internal static unsafe partial int AttachmentGetFile(nint attachment, void* buffer, uint length, uint* needed);

    [LibraryImport(Library, EntryPoint = "FPDF_GetMetaText")]
    internal static unsafe partial uint GetMetaText(nint document, byte* tag, void* buffer, uint length);

    [LibraryImport(Library, EntryPoint = "FPDFPage_CountObjects")]
    internal static partial int PageCountObjects(nint page);

    [LibraryImport(Library, EntryPoint = "FPDFPage_GetObject")]
    internal static partial nint PageGetObject(nint page, int index);

    [LibraryImport(Library, EntryPoint = "FPDFPageObj_GetType")]
    internal static partial int PageObjectGetType(nint pageObject);

    [LibraryImport(Library, EntryPoint = "FPDFImageObj_GetImagePixelSize")]
    internal static unsafe partial int ImageGetPixelSize(nint image, uint* width, uint* height);

    [LibraryImport(Library, EntryPoint = "FPDFFormObj_CountObjects")]
    internal static partial int FormCountObjects(nint form);

    [LibraryImport(Library, EntryPoint = "FPDFFormObj_GetObject")]
    internal static partial nint FormGetObject(nint form, uint index);

    /// <summary>A bitmap in colour, 4 bytes a pixel (blue, green, red, unused); FPDFPageObj_GetType: an image, a form.</summary>
    internal const int BitmapBgrx = 3, ObjectImage = 3, ObjectForm = 5;
}
