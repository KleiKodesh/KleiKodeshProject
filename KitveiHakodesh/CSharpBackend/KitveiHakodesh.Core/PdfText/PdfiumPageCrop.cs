using System.Buffers.Binary;
using System.IO.Compression;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>A strip of a PDF page around a search hit: what the results list shows for a PDF hit instead of its text.
/// Fractions of the page: <see cref="Top"/> / <see cref="Bottom"/> of its height (0 = the top edge); each mark is
/// (left, top, right, bottom) with x a fraction of the page width and y a fraction of the strip's height.</summary>
public sealed record PdfPageCrop(float Top, float Bottom, float[] Marks);

/// <summary>A hit to place on its 1-based <see cref="Page"/>: by its marked words' (start, length) <see cref="Ranges"/> in PDFium's
/// page text; else (its text came from elsewhere) by its marked <see cref="Words"/> looked up there; else (a scanned page, no
/// text in the PDF) around <see cref="Center"/>, the hit's place as a fraction of its text (NaN = none).</summary>
public readonly record struct PdfCropRequest(int Page, int[] Ranges, string[] Words, float Center);

/// <summary>
/// Page strips for PDF search hits with PDFium: where the hit's words are on the page (<see cref="Locate"/>, from their
/// places in the page text <see cref="PdfiumTextExtractor"/> gives), and those strips drawn as PNGs (<see cref="RenderPngs"/>).
/// Every PDFium call goes through <see cref="PdfiumTextExtractor.Gate"/>, per page.
/// </summary>
public static class PdfiumPageCrop
{
    /// <summary>Lines of context above and below the marked words, in line heights.</summary>
    private const double ContextLines = 1.6;
    /// <summary>Widest bitmap drawn (the results list is never wider).</summary>
    private const int MaxWidthPx = 2000;

    /// <summary>Half the height of a strip placed by <see cref="PdfCropRequest.Center"/> alone, as a fraction of the page.</summary>
    private const float GuessedHalfHeight = 0.1f;

    /// <summary>The strips of hits on pages of one PDF (see <see cref="PdfCropRequest"/>). Null for a request with nothing to place it
    /// by (no boxes found and no <see cref="PdfCropRequest.Center"/>).</summary>
    public static PdfPageCrop?[] Locate(byte[] pdf, IReadOnlyList<PdfCropRequest> requests, CancellationToken cancel = default)
    {
        return PdfiumTextExtractor.WithDocument(pdf, document =>
        {
            var crops = new PdfPageCrop?[requests.Count];
            // each page loaded once for all its hits
            foreach (var onPage in Enumerable.Range(0, requests.Count).GroupBy(i => requests[i].Page))
            {
                cancel.ThrowIfCancellationRequested();
                lock (PdfiumTextExtractor.Gate) LocateOnPageLocked(document, onPage.Key - 1, onPage.ToList(), requests, crops);
            }
            for (int i = 0; i < crops.Length; i++) crops[i] ??= Guessed(requests[i].Center);
            return crops;
        });
    }

    /// <summary>A strip around a place on the page known only roughly (the hit's place in a text not read from the PDF: a scanned page).</summary>
    private static PdfPageCrop? Guessed(float center)
    {
        if (float.IsNaN(center)) return null;
        float top = Math.Clamp(center - GuessedHalfHeight, 0, 1 - 2 * GuessedHalfHeight);
        return new PdfPageCrop(top, top + 2 * GuessedHalfHeight, []);
    }

    private static unsafe void LocateOnPageLocked(nint document, int pageIndex, List<int> slots, IReadOnlyList<PdfCropRequest> requests, PdfPageCrop?[] crops)
    {
        if (pageIndex < 0 || pageIndex >= PdfiumNative.GetPageCount(document)) return;
        nint page = PdfiumNative.LoadPage(document, pageIndex);
        if (page == 0) return;
        try
        {
            // character boxes are in the unrotated page's space; a rotated page is placed by its guess only
            if (PdfiumNative.PageGetRotation(page) != 0) return;
            double width = PdfiumNative.GetPageWidthF(page), height = PdfiumNative.GetPageHeightF(page);
            if (width <= 0 || height <= 0) return;
            nint text = PdfiumNative.TextLoadPage(page);
            if (text == 0) return;
            try
            {
                int count = PdfiumNative.TextCountChars(text);
                string? pageText = null;
                foreach (int slot in slots)
                {
                    int[] ranges = requests[slot].Ranges;
                    if (ranges.Length == 0 && requests[slot].Words.Length > 0 && count > 0)
                    {
                        // the hit's text did not come from this PDF (stored text): its words are looked up in PDFium's
                        if (pageText is null)
                        {
                            char[] buffer = new char[count + 1];
                            int written;
                            fixed (char* p = buffer) written = PdfiumNative.TextGetText(text, 0, count, p);
                            pageText = new string(buffer, 0, Math.Max(0, written - 1));
                        }
                        ranges = RangesOfWords(pageText, requests[slot].Words);
                    }
                    crops[slot] = CropOf(text, count, width, height, ranges);
                }
            }
            finally { PdfiumNative.TextClosePage(text); }
        }
        finally { PdfiumNative.ClosePage(page); }
    }

    /// <summary>Each word's first place in the page text, as (start, length) pairs; words not found are left out.</summary>
    private static int[] RangesOfWords(string pageText, string[] words)
    {
        var ranges = new List<int>(words.Length * 2);
        foreach (string word in words.Distinct(StringComparer.Ordinal))
        {
            if (word.Length == 0) continue;
            int at = pageText.IndexOf(word, StringComparison.Ordinal);
            if (at >= 0) { ranges.Add(at); ranges.Add(word.Length); }
        }
        return ranges.ToArray();
    }

    private static unsafe PdfPageCrop? CropOf(nint text, int count, double width, double height, int[] ranges)
    {
        if (ranges.Length < 2) return null;
        // per marked word: the union of its characters' boxes, top-down page points; a word that wraps to the next line gets a box per line
        var boxes = new List<(double L, double T, double R, double B)>();
        for (int r = 0; r + 1 < ranges.Length; r += 2)
        {
            double l = double.MaxValue, t = double.MaxValue, rr = double.MinValue, b = double.MinValue;
            int end = Math.Min(count, ranges[r] + ranges[r + 1]);
            for (int c = Math.Max(0, ranges[r]); c < end; c++)
            {
                double left, right, bottom, top;
                if (PdfiumNative.TextGetCharBox(text, c, &left, &right, &bottom, &top) == 0 || right <= left || top <= bottom) continue;
                double charTop = height - top, charBottom = height - bottom;
                if (rr > l && (charTop >= b || charBottom <= t))
                {
                    // on another line than the box so far
                    boxes.Add((l, t, rr, b));
                    l = t = double.MaxValue; rr = b = double.MinValue;
                }
                l = Math.Min(l, left); rr = Math.Max(rr, right);
                t = Math.Min(t, charTop); b = Math.Max(b, charBottom);
            }
            if (rr > l && b > t) boxes.Add((l, t, rr, b));
        }
        if (boxes.Count == 0) return null;
        double lineHeight = boxes.Average(x => x.B - x.T);
        double stripTop = Math.Max(0, boxes.Min(x => x.T) - ContextLines * lineHeight);
        double stripBottom = Math.Min(height, boxes.Max(x => x.B) + ContextLines * lineHeight);
        double stripHeight = stripBottom - stripTop;
        if (stripHeight <= 0) return null;
        var marks = new float[boxes.Count * 4];
        for (int k = 0; k < boxes.Count; k++)
        {
            marks[k * 4] = (float)(boxes[k].L / width);
            marks[k * 4 + 1] = (float)((boxes[k].T - stripTop) / stripHeight);
            marks[k * 4 + 2] = (float)(boxes[k].R / width);
            marks[k * 4 + 3] = (float)((boxes[k].B - stripTop) / stripHeight);
        }
        return new PdfPageCrop((float)(stripTop / height), (float)(stripBottom / height), marks);
    }

    /// <summary>Strips of pages of one PDF, each drawn <paramref name="widthPx"/> pixels wide, as PNGs in the order asked: per
    /// request the 1-based page and its top / bottom (fractions of the page height). The document opens once and each page loads
    /// once for all its strips. Null for a strip whose page is missing or unreadable. Throws <see cref="InvalidDataException"/>
    /// when the document does not open.</summary>
    public static byte[]?[] RenderPngs(byte[] pdf, IReadOnlyList<(int Page, float Top, float Bottom)> strips, int widthPx, CancellationToken cancel = default)
    {
        widthPx = Math.Clamp(widthPx, 16, MaxWidthPx);
        return PdfiumTextExtractor.WithDocument(pdf, document =>
        {
            var pngs = new byte[]?[strips.Count];
            foreach (var onPage in Enumerable.Range(0, strips.Count).GroupBy(i => strips[i].Page))
            {
                cancel.ThrowIfCancellationRequested();
                lock (PdfiumTextExtractor.Gate) RenderOnPageLocked(document, onPage.Key - 1, onPage.ToList(), strips, widthPx, pngs);
            }
            return pngs;
        });
    }

    private static unsafe void RenderOnPageLocked(nint document, int pageIndex, List<int> slots, IReadOnlyList<(int Page, float Top, float Bottom)> strips,
        int widthPx, byte[]?[] pngs)
    {
        if (pageIndex < 0 || pageIndex >= PdfiumNative.GetPageCount(document)) return;
        nint page = PdfiumNative.LoadPage(document, pageIndex);
        if (page == 0) return;
        try
        {
            double width = PdfiumNative.GetPageWidthF(page), height = PdfiumNative.GetPageHeightF(page);
            if (width <= 0 || height <= 0) return;
            int pageHeightPx = Math.Max(1, (int)Math.Round(height * widthPx / width));
            foreach (int slot in slots)
            {
                float top = Math.Clamp(strips[slot].Top, 0f, 1f), bottom = Math.Clamp(strips[slot].Bottom, top, 1f);
                int stripTopPx = (int)Math.Floor(top * pageHeightPx);
                int stripHeightPx = Math.Max(1, (int)Math.Ceiling(bottom * pageHeightPx) - stripTopPx);
                nint bitmap = PdfiumNative.BitmapCreate(widthPx, stripHeightPx, 0);
                if (bitmap == 0) continue;
                try
                {
                    PdfiumNative.BitmapFillRect(bitmap, 0, 0, widthPx, stripHeightPx, 0xFFFFFFFF);
                    PdfiumNative.RenderPageBitmap(bitmap, page, 0, -stripTopPx, widthPx, pageHeightPx, 0, PdfiumNative.RenderAnnotations);
                    pngs[slot] = EncodePng((byte*)PdfiumNative.BitmapGetBuffer(bitmap), PdfiumNative.BitmapGetStride(bitmap), widthPx, stripHeightPx);
                }
                finally { PdfiumNative.BitmapDestroy(bitmap); }
            }
        }
        finally { PdfiumNative.ClosePage(page); }
    }

    /// <summary>A BGRx bitmap as an RGB PNG (filter 0 per row, zlib).</summary>
    private static unsafe byte[] EncodePng(byte* bgrx, int stride, int width, int height)
    {
        var raw = new byte[(width * 3 + 1) * height];
        int o = 0;
        for (int y = 0; y < height; y++)
        {
            raw[o++] = 0;
            byte* row = bgrx + (long)y * stride;
            for (int x = 0; x < width; x++)
            {
                raw[o++] = row[x * 4 + 2];
                raw[o++] = row[x * 4 + 1];
                raw[o++] = row[x * 4];
            }
        }
        using var png = new MemoryStream();
        png.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height);
        header[8] = 8; header[9] = 2;   // 8 bits, RGB; compression, filter, interlace 0
        WriteChunk(png, "IHDR"u8, header);
        using (var deflated = new MemoryStream())
        {
            using (var z = new ZLibStream(deflated, CompressionLevel.Fastest, leaveOpen: true)) z.Write(raw);
            WriteChunk(png, "IDAT"u8, deflated.ToArray());
        }
        WriteChunk(png, "IEND"u8, []);
        return png.ToArray();
    }

    private static void WriteChunk(Stream png, ReadOnlySpan<byte> type, byte[] data)
    {
        Span<byte> four = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(four, data.Length);
        png.Write(four);
        png.Write(type);
        png.Write(data);
        uint crc = Crc32(data, Crc32(type, 0xFFFFFFFFu));   // over the type, then the data
        BinaryPrimitives.WriteUInt32BigEndian(four, crc ^ 0xFFFFFFFFu);
        png.Write(four);
    }

    private static readonly uint[] CrcTable = BuildCrcTable();

    private static uint[] BuildCrcTable()
    {
        var table = new uint[256];
        for (uint n = 0; n < 256; n++)
        {
            uint c = n;
            for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
            table[n] = c;
        }
        return table;
    }

    private static uint Crc32(ReadOnlySpan<byte> bytes, uint crc)
    {
        foreach (byte b in bytes) crc = CrcTable[(crc ^ b) & 0xFF] ^ (crc >> 8);
        return crc;
    }
}
