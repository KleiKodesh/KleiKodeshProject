namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// Page text of PDF files with PDFium (folder indexes, search snippets). PDFium is one engine per process and not
/// thread-safe, so every document is read under one lock: callers on several threads take turns.
/// The text is PDFium's own reading of the page (lines end in "\r\n"); it can differ slightly from pdf.js's, which the
/// viewer uses, so a hit is opened by page and found on that page by the viewer's own text.
/// </summary>
public static class PdfiumTextExtractor
{
    /// <summary>Every PDFium call runs under this lock (also the snippet text of folder search).</summary>
    internal static readonly object Gate = new();
    private static bool _initialised;

    /// <summary>Raised when PDFium comes to read pages differently (Pdfium/README.md): the folder indexes then read their PDFs again,
    /// once. 1: Hebrew words shown from right to left keep their order.</summary>
    public const int TextVersion = 1;

    /// <summary>
    /// Every page's text of the PDF at <paramref name="path"/> ([i] = page i + 1, null for a page PDFium could not read), for a
    /// folder index. FAST: the file is read only where PDFium needs it (never whole into memory: a 100 MB scan costs the few
    /// reads its first pages need), opened once, and when its first <paramref name="probePages"/> pages are all blank (a scan
    /// without a text layer) only those are returned - the rest is not read. The lock is taken per page, so snippets and page
    /// images never wait for a whole book. Throws IOException / UnauthorizedAccessException when the file cannot be opened,
    /// InvalidDataException when PDFium cannot read it.
    /// </summary>
    public static string?[] ExtractFile(string path, int probePages, CancellationToken cancel = default)
    {
        using PdfiumOpenFiles.OwnedDocument owned = PdfiumOpenFiles.OpenOwned(path);
        int count;
        lock (Gate) count = PdfiumNative.GetPageCount(owned.Document);
        var pages = new List<string?>(Math.Max(0, count));
        bool blank = true;
        for (int i = 0; i < count; i++)
        {
            cancel.ThrowIfCancellationRequested();
            string? text;
            lock (Gate)
            {
                text = PageTextLocked(owned.Document, i);
                owned.ReportReadErrors();
            }
            pages.Add(text);
            // a failed page (null) is not a blank one: the whole PDF is read
            blank &= text is not null && string.IsNullOrWhiteSpace(text);
            if (i + 1 == probePages && blank && count > probePages) break;
        }
        return pages.ToArray();
    }

    /// <summary>The text of the given 1-based pages of the PDF file at <paramref name="path"/>: read from the file only where
    /// PDFium needs it (a big scanned book is not read whole for a few pages), the file kept open a while (<see cref="PdfiumOpenFiles"/>).
    /// Throws IOException / UnauthorizedAccessException when the file cannot be opened, InvalidDataException when PDFium cannot read it.</summary>
    public static string?[] ExtractPages(string path, IReadOnlyList<int> pageNumbers, CancellationToken cancel = default)
    {
        var pages = new string?[pageNumbers.Count];
        for (int i = 0; i < pages.Length; i++)
        {
            cancel.ThrowIfCancellationRequested();
            int page = pageNumbers[i];
            // one page per turn of the lock: a page image asked meanwhile is not held up by a whole batch
            pages[i] = PdfiumOpenFiles.Use(path, document => page >= 1 && page <= PdfiumNative.GetPageCount(document) ? PageTextLocked(document, page - 1) : null);
        }
        return pages;
    }

    /// <summary>Starts PDFium once; call under <see cref="Gate"/>.</summary>
    internal static void EnsureInitialised()
    {
        if (_initialised) return;
        // Pdfium/pdfium.dll's allocator (mimalloc) reads this once, as the DLL is loaded by the call below: memory a page gave back
        // goes back to Windows at once, not after a second. Without it indexing takes about 30% more memory (Pdfium/README.md).
        Environment.SetEnvironmentVariable("MIMALLOC_PURGE_DELAY", "0");
        PdfiumNative.InitLibrary();
        _initialised = true;
    }

    private static unsafe string? PageTextLocked(nint document, int pageIndex)
    {
        nint page = PdfiumNative.LoadPage(document, pageIndex);
        if (page == 0) return null;
        try
        {
            nint text = PdfiumNative.TextLoadPage(page);
            if (text == 0) return null;
            try
            {
                int count = PdfiumNative.TextCountChars(text);
                if (count <= 0) return "";
                char[] buffer = new char[count + 1];
                int written;
                fixed (char* p = buffer) written = PdfiumNative.TextGetText(text, 0, count, p);
                return new string(buffer, 0, Math.Max(0, written - 1));
            }
            finally { PdfiumNative.TextClosePage(text); }
        }
        finally { PdfiumNative.ClosePage(page); }
    }
}
