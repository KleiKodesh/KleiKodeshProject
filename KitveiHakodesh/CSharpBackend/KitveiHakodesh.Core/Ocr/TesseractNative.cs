using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.Ocr;

/// <summary>
/// The Tesseract 5 C API and the few Leptonica calls it needs, both in our kk_ocr.dll (static Tesseract + Leptonica,
/// built by .github/workflows/ocr-native.yml: no runtime dependency besides Windows). Source-generated imports
/// (AOT-safe). <see cref="TesseractLibrary.EnsureLoaded"/> loads the DLL by full path first, so these by-name
/// imports bind to the already loaded module. One TessBaseAPI handle is used by one thread at a time.
/// </summary>
internal static partial class TesseractNative
{
    internal const string Tesseract = "kk_ocr";
    internal const string Leptonica = "kk_ocr";

    internal const int OemLstmOnly = 1;
    internal const int PsmAuto = 3;
    internal const int PsmSingleBlock = 6;
    internal const int PsmSingleLine = 7;

    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPICreate")]
    internal static partial nint Create();

    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPIDelete")]
    internal static partial void Delete(nint api);

    /// <summary>0 = ready. <paramref name="language"/> may join models with '+' (heb+DictaRashi).</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPIInit2", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial int Init2(nint api, string dataPath, string language, int oem);

    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPISetVariable", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial int SetVariable(nint api, string name, string value);

    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPISetPageSegMode")]
    internal static partial void SetPageSegMode(nint api, int mode);

    /// <summary>Takes a copy of the image (Leptonica Pix).</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPISetImage2")]
    internal static partial void SetImage2(nint api, nint pix);

    /// <summary>The page image the PDF renderer measures (not copied: keep the Pix alive until the page is added).</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPISetInputImage")]
    internal static partial void SetInputImage(nint api, nint pix);

    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPISetSourceResolution")]
    internal static partial void SetSourceResolution(nint api, int ppi);

    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPISetRectangle")]
    internal static partial void SetRectangle(nint api, int left, int top, int width, int height);

    /// <summary>0 = done. <paramref name="monitor"/> may be 0.</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPIRecognize")]
    internal static partial int Recognize(nint api, nint monitor);

    /// <summary>UTF-8, freed with <see cref="DeleteText"/>.</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPIGetUTF8Text")]
    internal static partial nint GetUtf8Text(nint api);

    [LibraryImport(Tesseract, EntryPoint = "TessDeleteText")]
    internal static partial void DeleteText(nint text);

    /// <summary>Layout analysis only (no text read): an iterator over blocks, lines and words, freed with
    /// <see cref="PageIteratorDelete"/>; 0 when nothing was found.</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPIAnalyseLayout")]
    internal static partial nint AnalyseLayout(nint api);

    /// <summary>Page iterator levels (TessPageIteratorLevel).</summary>
    internal const int LevelTextLine = 2;

    [LibraryImport(Tesseract, EntryPoint = "TessPageIteratorBoundingBox")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static unsafe partial bool PageIteratorBoundingBox(nint iterator, int level, int* left, int* top, int* right, int* bottom);

    [LibraryImport(Tesseract, EntryPoint = "TessPageIteratorNext")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool PageIteratorNext(nint iterator, int level);

    [LibraryImport(Tesseract, EntryPoint = "TessPageIteratorDelete")]
    internal static partial void PageIteratorDelete(nint iterator);

    /// <summary>Frees the last image and results; the loaded models stay.</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessBaseAPIClear")]
    internal static partial void Clear(nint api);

    /// <summary>Text-only PDF (invisible text, no image) written to <paramref name="outputBase"/>.pdf.</summary>
    [LibraryImport(Tesseract, EntryPoint = "TessPDFRendererCreate", StringMarshalling = StringMarshalling.Utf8)]
    internal static partial nint PdfRendererCreate(string outputBase, string dataDir, [MarshalAs(UnmanagedType.Bool)] bool textOnly);

    [LibraryImport(Tesseract, EntryPoint = "TessResultRendererBeginDocument", StringMarshalling = StringMarshalling.Utf8)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool RendererBeginDocument(nint renderer, string title);

    [LibraryImport(Tesseract, EntryPoint = "TessResultRendererAddImage")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool RendererAddImage(nint renderer, nint api);

    [LibraryImport(Tesseract, EntryPoint = "TessResultRendererEndDocument")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static partial bool RendererEndDocument(nint renderer);

    [LibraryImport(Tesseract, EntryPoint = "TessDeleteResultRenderer")]
    internal static partial void DeleteResultRenderer(nint renderer);

    // Leptonica: an 8-bit gray Pix filled from our buffer (32-bit words, big-endian byte order within a word).

    [LibraryImport(Leptonica, EntryPoint = "pixCreate")]
    internal static partial nint PixCreate(int width, int height, int depth);

    [LibraryImport(Leptonica, EntryPoint = "pixGetData")]
    internal static partial nint PixGetData(nint pix);

    [LibraryImport(Leptonica, EntryPoint = "pixGetWpl")]
    internal static partial int PixGetWpl(nint pix);

    [LibraryImport(Leptonica, EntryPoint = "pixSetResolution")]
    internal static partial int PixSetResolution(nint pix, int xres, int yres);

    [LibraryImport(Leptonica, EntryPoint = "pixDestroy")]
    internal static unsafe partial void PixDestroy(nint* pix);

    /// <summary>L_SEVERITY_NONE: Leptonica writes nothing to stderr (the service's console).</summary>
    internal const int LeptSeverityNone = 6;

    [LibraryImport(Leptonica, EntryPoint = "setMsgSeverity")]
    internal static partial int SetMsgSeverity(int severity);
}
