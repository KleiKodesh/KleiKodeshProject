using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.PdfText;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>
/// The no-loss check of a compressed PDF: both files read with PDFium and compared. The document: page count, bookmarks, properties,
/// attached files. Each page: size, rotation, label, every character with its box, links, annotations, and the drawn page pixel by
/// pixel, at a scale where an image as wide as the page is drawn at least 1:1. One page of each file is held at a time, and it is
/// drawn in bands, so memory follows a page, not the file.
/// </summary>
public static class PdfCompressVerifier
{
    private const double MinScale = 2;
    /// <summary>Most pixels a page is drawn at, and most in one band of it (4 bytes a pixel, two bands held).</summary>
    private const double MaxPagePixels = 60e6;
    private const int MaxBandPixels = 16_000_000;
    private const int MaxDepth = 64;

    /// <summary>What differs first between the two files ("page 3: text"), null when nothing does. A page PDFium cannot read counts as a difference:
    /// it cannot be checked.</summary>
    public static string? FirstDifference(string original, string compressed, Action<int, int>? progress = null)
    {
        using PdfiumOpenFiles.OwnedDocument a = PdfiumOpenFiles.OpenOwned(original), b = PdfiumOpenFiles.OpenOwned(compressed);
        int pages;
        lock (PdfiumTextExtractor.Gate)
        {
            pages = PdfiumNative.GetPageCount(a.Document);
            int other = PdfiumNative.GetPageCount(b.Document);
            if (pages != other) return $"page count {pages} -> {other}";
            if (Outline(a.Document) != Outline(b.Document)) return "bookmarks";
            if (Properties(a.Document) != Properties(b.Document)) return "document properties";
            if (Attachments(a.Document) != Attachments(b.Document)) return "attached files";
        }
        for (int i = 0; i < pages; i++)
        {
            progress?.Invoke(i + 1, pages);
            lock (PdfiumTextExtractor.Gate)
            {
                string? difference = Page(a.Document, b.Document, i);
                a.ReportReadErrors();
                if (difference is not null) return $"page {i + 1}: {difference}";
            }
        }
        return null;
    }

    private static string? Page(nint documentA, nint documentB, int index)
    {
        nint a = PdfiumNative.LoadPage(documentA, index), b = PdfiumNative.LoadPage(documentB, index);
        try
        {
            if (a == 0 || b == 0) return "cannot be read";
            float width = PdfiumNative.GetPageWidthF(a), height = PdfiumNative.GetPageHeightF(a);
            if (width != PdfiumNative.GetPageWidthF(b) || height != PdfiumNative.GetPageHeightF(b) || PdfiumNative.PageGetRotation(a) != PdfiumNative.PageGetRotation(b))
                return "size or rotation";
            if (Label(documentA, index) != Label(documentB, index)) return "label";
            if (!SameText(a, b)) return "text";
            if (Links(documentA, a) != Links(documentB, b)) return "links";
            if (Annotations(a) != Annotations(b)) return "annotations";
            return SamePixels(a, b, width, height) ? null : "pixels";
        }
        finally
        {
            if (a != 0) PdfiumNative.ClosePage(a);
            if (b != 0) PdfiumNative.ClosePage(b);
        }
    }

    // ── pixels ────────────────────────────────────────────────────────────

    private static unsafe bool SamePixels(nint a, nint b, float width, float height)
    {
        if (!(width > 0) || !(height > 0)) return true;   // nothing to draw
        double scale = Math.Max(MinScale, Math.Max(ImageScale(a, width, height), ImageScale(b, width, height)));
        scale = Math.Min(scale, Math.Sqrt(MaxPagePixels / ((double)width * height)));
        int w = Math.Max(1, (int)Math.Ceiling(width * scale)), h = Math.Max(1, (int)Math.Ceiling(height * scale));
        int band = Math.Clamp(MaxBandPixels / w, 1, h);
        nint bitmapA = PdfiumNative.BitmapCreateEx(w, band, PdfiumNative.BitmapBgrx, 0, 0), bitmapB = PdfiumNative.BitmapCreateEx(w, band, PdfiumNative.BitmapBgrx, 0, 0);
        try
        {
            if (bitmapA == 0 || bitmapB == 0) throw new InvalidOperationException($"PDFium could not make a {w} x {band} bitmap");
            for (int top = 0; top < h; top += band)
            {
                Draw(bitmapA, a, top);
                Draw(bitmapB, b, top);
                var bytesA = new ReadOnlySpan<byte>((void*)PdfiumNative.BitmapGetBuffer(bitmapA), PdfiumNative.BitmapGetStride(bitmapA) * band);
                var bytesB = new ReadOnlySpan<byte>((void*)PdfiumNative.BitmapGetBuffer(bitmapB), PdfiumNative.BitmapGetStride(bitmapB) * band);
                if (!bytesA.SequenceEqual(bytesB)) return false;
            }
            return true;
        }
        finally
        {
            if (bitmapA != 0) PdfiumNative.BitmapDestroy(bitmapA);
            if (bitmapB != 0) PdfiumNative.BitmapDestroy(bitmapB);
        }

        void Draw(nint bitmap, nint page, int top)
        {
            PdfiumNative.BitmapFillRect(bitmap, 0, 0, w, band, 0xFFFFFFFF);
            PdfiumNative.RenderPageBitmap(bitmap, page, 0, -top, w, h, 0, PdfiumNative.RenderAnnotations);
        }
    }

    /// <summary>The scale at which the page's largest image has at least a pixel on the page for each of its own, if it fills the page.</summary>
    private static double ImageScale(nint page, float width, float height)
    {
        double need = 0;
        int count = PdfiumNative.PageCountObjects(page);
        for (int i = 0; i < count; i++) Look(PdfiumNative.PageGetObject(page, i), 0);
        return need;

        unsafe void Look(nint item, int depth)
        {
            if (item == 0 || depth > MaxDepth) return;
            int type = PdfiumNative.PageObjectGetType(item);
            if (type == PdfiumNative.ObjectImage)
            {
                uint w = 0, h = 0;
                if (PdfiumNative.ImageGetPixelSize(item, &w, &h) != 0)
                    need = Math.Max(need, Math.Max((double)Math.Max(w, h) / Math.Max(width, height), (double)Math.Min(w, h) / Math.Min(width, height)));
            }
            else if (type == PdfiumNative.ObjectForm)
            {
                int inside = PdfiumNative.FormCountObjects(item);
                for (int i = 0; i < inside; i++) Look(PdfiumNative.FormGetObject(item, (uint)i), depth + 1);
            }
        }
    }

    // ── text, links, annotations ──────────────────────────────────────────

    private static unsafe bool SameText(nint pageA, nint pageB)
    {
        nint a = PdfiumNative.TextLoadPage(pageA), b = PdfiumNative.TextLoadPage(pageB);
        try
        {
            if (a == 0 || b == 0) return a == b;
            int count = PdfiumNative.TextCountChars(a);
            if (count != PdfiumNative.TextCountChars(b)) return false;
            double* boxA = stackalloc double[4], boxB = stackalloc double[4];
            for (int i = 0; i < count; i++)
            {
                if (PdfiumNative.TextGetUnicode(a, i) != PdfiumNative.TextGetUnicode(b, i)) return false;
                new Span<double>(boxA, 4).Clear();
                new Span<double>(boxB, 4).Clear();
                PdfiumNative.TextGetCharBox(a, i, boxA, boxA + 1, boxA + 2, boxA + 3);
                PdfiumNative.TextGetCharBox(b, i, boxB, boxB + 1, boxB + 2, boxB + 3);
                if (!new ReadOnlySpan<double>(boxA, 4).SequenceEqual(new ReadOnlySpan<double>(boxB, 4))) return false;
            }
            return true;
        }
        finally
        {
            if (a != 0) PdfiumNative.TextClosePage(a);
            if (b != 0) PdfiumNative.TextClosePage(b);
        }
    }

    private static unsafe string Links(nint document, nint page)
    {
        var said = new StringBuilder();
        int at = 0;
        nint link = 0;
        float* four = stackalloc float[4];
        while (PdfiumNative.LinkEnumerate(page, &at, &link) != 0)
        {
            new Span<float>(four, 4).Clear();
            PdfiumNative.LinkGetAnnotRect(link, four);
            Numbers(said, four, 4);
            Target(said, document, PdfiumNative.LinkGetDest(document, link), PdfiumNative.LinkGetAction(link));
        }
        return said.ToString();
    }

    private static unsafe string Annotations(nint page)
    {
        var said = new StringBuilder();
        int count = PdfiumNative.PageGetAnnotCount(page);
        float* numbers = stackalloc float[8];
        for (int i = 0; i < count; i++)
        {
            nint annot = PdfiumNative.PageGetAnnot(page, i);
            if (annot == 0) { said.Append("unreadable\n"); continue; }
            try
            {
                said.Append(PdfiumNative.AnnotGetSubtype(annot)).Append(' ').Append(PdfiumNative.AnnotGetFlags(annot)).Append(' ');
                new Span<float>(numbers, 8).Clear();
                PdfiumNative.AnnotGetRect(annot, numbers);
                Numbers(said, numbers, 4);
                for (int type = 0; type < 2; type++)   // the colour, the inside colour
                {
                    uint r = 0, g = 0, b = 0, alpha = 0;
                    said.Append(PdfiumNative.AnnotGetColor(annot, type, &r, &g, &b, &alpha)).Append(',').Append(r).Append(',').Append(g).Append(',').Append(b).Append(',').Append(alpha).Append(' ');
                }
                nuint quads = PdfiumNative.AnnotCountAttachmentPoints(annot);
                for (nuint quad = 0; quad < quads; quad++)
                {
                    new Span<float>(numbers, 8).Clear();
                    PdfiumNative.AnnotGetAttachmentPoints(annot, quad, numbers);
                    Numbers(said, numbers, 8);
                }
                foreach (byte[] key in AnnotationKeys)
                    fixed (byte* k = key)
                    {
                        byte* name = k;
                        Quote(said, Text((buffer, length) => PdfiumNative.AnnotGetStringValue(annot, name, buffer, length)));
                    }
                for (int mode = 0; mode < 3; mode++)   // the look: at rest, under the mouse, pressed
                {
                    int look = mode;
                    Quote(said, Text((buffer, length) => PdfiumNative.AnnotGetAppearance(annot, look, buffer, length)));
                }
                said.Append('\n');
            }
            finally { PdfiumNative.PageCloseAnnot(annot); }
        }
        return said.ToString();
    }

    /// <summary>The note, its author, a form field's name, value, tooltip and state, times.</summary>
    private static readonly byte[][] AnnotationKeys = new[] { "Contents", "T", "TU", "V", "AS", "DA", "NM", "M", "CreationDate", "Subj" }.Select(Name).ToArray();

    // ── the document ──────────────────────────────────────────────────────

    private static string Outline(nint document)
    {
        var said = new StringBuilder();
        var seen = new HashSet<nint>();   // a broken outline can loop
        void Walk(nint parent, int depth)
        {
            if (depth >= MaxDepth) return;
            for (nint bookmark = PdfiumNative.BookmarkGetFirstChild(document, parent); bookmark != 0 && seen.Add(bookmark); bookmark = PdfiumNative.BookmarkGetNextSibling(document, bookmark))
            {
                said.Append(depth).Append(' ');
                nint one = bookmark;
                unsafe { Quote(said, Text((buffer, length) => PdfiumNative.BookmarkGetTitle(one, buffer, length))); }
                Target(said, document, PdfiumNative.BookmarkGetDest(document, bookmark), PdfiumNative.BookmarkGetAction(bookmark));
                Walk(bookmark, depth + 1);
            }
        }
        Walk(0, 0);
        return said.ToString();
    }

    private static unsafe string Properties(nint document)
    {
        var said = new StringBuilder();
        foreach (byte[] key in PropertyKeys)
            fixed (byte* k = key)
            {
                byte* name = k;
                Quote(said, Text((buffer, length) => PdfiumNative.GetMetaText(document, name, buffer, length)));
            }
        return said.ToString();
    }

    private static readonly byte[][] PropertyKeys = new[] { "Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate" }.Select(Name).ToArray();

    private static unsafe string Attachments(nint document)
    {
        var said = new StringBuilder();
        int count = PdfiumNative.GetAttachmentCount(document);
        for (int i = 0; i < count; i++)
        {
            nint attachment = PdfiumNative.GetAttachment(document, i);
            if (attachment == 0) { said.Append("unreadable\n"); continue; }
            Quote(said, Text((buffer, length) => PdfiumNative.AttachmentGetName(attachment, buffer, length)));
            uint size = 0;
            if (PdfiumNative.AttachmentGetFile(attachment, null, 0, &size) != 0 && size > 0)
            {
                byte[] bytes = new byte[size];
                fixed (byte* p = bytes) PdfiumNative.AttachmentGetFile(attachment, p, size, &size);
                said.Append(Convert.ToHexString(SHA256.HashData(bytes)));
            }
            said.Append(size).Append('\n');
        }
        return said.ToString();
    }

    private static unsafe string Label(nint document, int page) => Text((buffer, length) => PdfiumNative.GetPageLabel(document, page, buffer, length));

    // ── how it is written down ────────────────────────────────────────────

    /// <summary>Where a link or a bookmark goes: the page and the place on it, or the action's kind and address.</summary>
    private static unsafe void Target(StringBuilder said, nint document, nint dest, nint action)
    {
        if (action != 0)
        {
            said.Append("action ").Append(PdfiumNative.ActionGetType(action)).Append(' ');
            uint length = PdfiumNative.ActionGetUriPath(document, action, null, 0);
            if (length > 0)
            {
                byte[] address = new byte[length];
                fixed (byte* p = address) PdfiumNative.ActionGetUriPath(document, action, p, length);
                said.Append(Convert.ToHexString(address)).Append(' ');
            }
            if (dest == 0) dest = PdfiumNative.ActionGetDest(document, action);
        }
        if (dest != 0)
        {
            uint count = 0;
            float* four = stackalloc float[4];
            new Span<float>(four, 4).Clear();
            said.Append("page ").Append(PdfiumNative.DestGetPageIndex(document, dest)).Append(" view ").Append(PdfiumNative.DestGetView(dest, &count, four)).Append(' ');
            Numbers(said, four, 4);
        }
        said.Append('\n');
    }

    private static unsafe void Numbers(StringBuilder said, float* numbers, int count)
    {
        for (int i = 0; i < count; i++) said.Append(numbers[i].ToString("R", CultureInfo.InvariantCulture)).Append(' ');
    }

    /// <summary>With its length, so that two texts beside each other are never read as two others.</summary>
    private static void Quote(StringBuilder said, string text) => said.Append(text.Length).Append(':').Append(text).Append(' ');

    private static byte[] Name(string key) => Encoding.ASCII.GetBytes(key + "\0");

    private unsafe delegate uint Fill(void* buffer, uint length);

    /// <summary>A UTF-16 text PDFium writes into a buffer; asked without one it says how many bytes it needs.</summary>
    private static unsafe string Text(Fill fill)
    {
        uint bytes = fill(null, 0);
        if (bytes <= 2) return "";
        char[] buffer = new char[(bytes + 1) / 2];
        fixed (char* p = buffer) fill(p, bytes);
        return new string(buffer);
    }
}
