namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// Page text of PDF files with PDFium (folder indexes, search snippets). PDFium is one engine per process and not
/// thread-safe, so every document is read under one lock: callers on several threads take turns.
/// The text is PDFium's own reading of the page (lines end in "\r\n"); it can differ slightly from pdf.js's, which the
/// viewer uses, so a hit is opened by page and found on that page by the viewer's own text.
/// </summary>
public static class PdfiumTextExtractor
{
    /// <summary>Every PDFium call runs under this lock (PdfiumPageCrop too).</summary>
    internal static readonly object Gate = new();
    private static bool _initialised;

    /// <summary>The text of pages 1..<paramref name="maxPages"/> (0: all); [i] = page i + 1, null for a page PDFium could not
    /// read. Throws <see cref="InvalidDataException"/> when the document does not open (corrupt, encrypted).</summary>
    public static string?[] Extract(byte[] pdf, int maxPages = 0, CancellationToken cancel = default)
    {
        return WithDocument(pdf, document =>
        {
            int count = PdfiumNative.GetPageCount(document);
            if (maxPages > 0) count = Math.Min(count, maxPages);
            var pages = new string?[Math.Max(0, count)];
            for (int i = 0; i < pages.Length; i++)
            {
                cancel.ThrowIfCancellationRequested();
                pages[i] = PageText(document, i);
            }
            return pages;
        });
    }

    /// <summary>The text of the given 1-based pages (a page out of range or unreadable: null), in the order asked.</summary>
    public static string?[] ExtractPages(byte[] pdf, IReadOnlyList<int> pageNumbers, CancellationToken cancel = default)
    {
        return WithDocument(pdf, document =>
        {
            int count = PdfiumNative.GetPageCount(document);
            var pages = new string?[pageNumbers.Count];
            for (int i = 0; i < pages.Length; i++)
            {
                cancel.ThrowIfCancellationRequested();
                int page = pageNumbers[i];
                pages[i] = page >= 1 && page <= count ? PageText(document, page - 1) : null;
            }
            return pages;
        });
    }

    /// <summary>Opens the document, runs <paramref name="read"/>, closes it. The lock is taken per PDFium call group (open, each
    /// page, close), not for the whole document: a snippet's few pages never wait for a whole book being indexed.</summary>
    internal static unsafe T WithDocument<T>(byte[] pdf, Func<nint, T> read)
    {
        ArgumentNullException.ThrowIfNull(pdf);
        // the bytes stay pinned while the document is open (PDFium reads them in place)
        var pin = System.Runtime.InteropServices.GCHandle.Alloc(pdf, System.Runtime.InteropServices.GCHandleType.Pinned);
        try
        {
            nint document;
            lock (Gate)
            {
                if (!_initialised)
                {
                    PdfiumNative.InitLibrary();
                    _initialised = true;
                }
                document = PdfiumNative.LoadMemDocument64((byte*)pin.AddrOfPinnedObject(), (nuint)pdf.Length, null);
                if (document == 0)
                    throw new InvalidDataException($"PDFium could not open the PDF: {PdfiumNative.ErrorText(PdfiumNative.GetLastError())}");
            }
            try { return read(document); }
            finally { lock (Gate) PdfiumNative.CloseDocument(document); }
        }
        finally { pin.Free(); }
    }

    private static string? PageText(nint document, int pageIndex)
    {
        lock (Gate) return PageTextLocked(document, pageIndex);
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
