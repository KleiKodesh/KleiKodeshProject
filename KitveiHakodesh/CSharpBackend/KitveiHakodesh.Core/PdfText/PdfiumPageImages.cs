using System.Buffers.Binary;
using System.IO.Compression;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>A drawn strip of a PDF page around a hit: a grayscale PNG, and the boxes of the words asked for, 4 numbers per box
/// (left, top, right, bottom: x a fraction of the width, y of the strip's height).</summary>
public sealed record PdfStripImage(byte[] Png, float[] Marks);

/// <summary>A strip to draw: the 1-based page, the words to centre it on and box (found in the page's text), and the hit's rough
/// place as a fraction of the page's height for a page whose text does not hold them (a scan; NaN = the middle).
/// <see cref="WholePage"/>: the whole page instead of a strip (the row's page preview), its words boxed the same way.
/// <see cref="Positions"/>: the hit's matched word positions from the index (the engine's word numbering of this page's text,
/// <see cref="FtsLib.Tokenization.WordPositions"/>): those exact words are boxed, <see cref="Words"/> only when there are none.</summary>
public readonly record struct PdfStripRequest(int Page, string[] Words, float Center, bool WholePage = false, int[]? Positions = null, bool PageTop = false);

/// <summary>
/// Strips of PDF pages drawn with PDFium for the folder search's PDF results (each row shows the strip of its page around its
/// words): native drawing of a scanned page (CCITT fax, JBIG2) takes PDFium a fraction of the time pdf.js needs, and only the
/// strip is drawn (about half the time of the page, a third of the image). Every strip has the same shape
/// (<see cref="StripHeightOfWidth"/>), so every row is as tall. The file is read only where PDFium needs it and kept open a while
/// (<see cref="PdfiumOpenFiles"/>). Every PDFium call goes through <see cref="PdfiumTextExtractor.Gate"/>, one strip at a time.
/// Speed (measured, see vue-frontend/src/features/user-space/README.md "PDF results"): native PDFium instead of pdf.js (0.15 s vs
/// 1.5-2.8 s a scanned page), only the strip drawn (half the time), grayscale (a third of the bytes), file kept open.
/// </summary>
public static class PdfiumPageImages
{
    /// <summary>Widest image drawn (the results list is never wider).</summary>
    private const int MaxWidthPx = 2000;
    /// <summary>Every strip's height as a share of the page's width: a few lines around the words.</summary>
    public const double StripHeightOfWidth = 0.24;
    /// <summary>The page's top (<see cref="PdfStripRequest.PageTop"/>) as a share of the page's height: its running head, which tells where in the book the page is.</summary>
    public const double PageTopOfHeight = 0.12;

    /// <summary>The strips asked for, drawn <paramref name="widthPx"/> wide, in the order asked; null for a page missing or not
    /// drawable. Throws IOException / UnauthorizedAccessException when the file cannot be opened, InvalidDataException when PDFium
    /// cannot read it.</summary>
    public static PdfStripImage?[] Render(string path, IReadOnlyList<PdfStripRequest> strips, int widthPx, CancellationToken cancel = default)
    {
        widthPx = Math.Clamp(widthPx, 16, MaxWidthPx);
        var images = new PdfStripImage?[strips.Count];
        for (int i = 0; i < strips.Count; i++)
        {
            cancel.ThrowIfCancellationRequested();
            PdfStripRequest strip = strips[i];
            // one strip per turn of the lock (the file stays open between turns); FAST: the PNG is compressed after the lock is
            // left, so the next strip draws meanwhile
            Drawn? drawn = PdfiumOpenFiles.Use(path, document => RenderLocked(document, strip, widthPx, out string? failure)
                ?? Failed(path, strip.Page, failure));
            images[i] = drawn is { } d ? new PdfStripImage(EncodeGrayPng(d.Gray, d.Width, d.Height), d.Marks) : null;
        }
        return images;
    }

    /// <summary>A drawn strip before compression: 8-bit gray rows, packed.</summary>
    private sealed record Drawn(byte[] Gray, int Width, int Height, float[] Marks);

    private static Drawn? Failed(string path, int page, string? failure)
    {
        if (failure is not null)
            Common.HandledErrorLog.Report($"PDF {path}: page {page} could not be drawn", new InvalidDataException(failure));
        return null;
    }

    /// <summary>The strip drawn; null with <paramref name="failure"/> set when PDFium could not (null failure: the page is not in
    /// the file - nothing to report).</summary>
    private static unsafe Drawn? RenderLocked(nint document, PdfStripRequest strip, int widthPx, out string? failure)
    {
        failure = null;
        int pageIndex = strip.Page - 1;
        if (pageIndex < 0 || pageIndex >= PdfiumNative.GetPageCount(document)) return null;
        nint page = PdfiumNative.LoadPage(document, pageIndex);
        if (page == 0) { failure = $"PDFium could not load the page: {PdfiumNative.ErrorText(PdfiumNative.GetLastError())}"; return null; }
        try
        {
            double width = PdfiumNative.GetPageWidthF(page), height = PdfiumNative.GetPageHeightF(page);
            if (width <= 0 || height <= 0) { failure = $"the page has no size ({width} x {height})"; return null; }
            // the words' boxes in page points (top-down); the strip centred on them, else on the hit's rough place
            var boxes = !strip.PageTop && (strip.Words.Length > 0 || strip.Positions is { Length: > 0 }) ? WordBoxesLocked(page, strip, width, height) : [];
            double stripHeight = strip.WholePage ? height : strip.PageTop ? height * PageTopOfHeight : Math.Min(height, width * StripHeightOfWidth);
            double center = boxes.Count > 0
                ? (boxes.Min(b => b.T) + boxes.Max(b => b.B)) / 2
                : (float.IsNaN(strip.Center) ? 0.5 : Math.Clamp(strip.Center, 0f, 1f)) * height;
            double top = strip.PageTop ? 0 : Math.Clamp(center - stripHeight / 2, 0, height - stripHeight);
            // FAST: the bitmap is only the strip - the page is drawn shifted up by topPx, so PDFium scales and fills just these
            // rows (about half the time of the whole page), and 8-bit gray keeps the PNG to a third
            double scale = widthPx / width;
            int pageHeightPx = Math.Max(1, (int)Math.Round(height * scale));
            int topPx = (int)Math.Round(top * scale);
            int stripPx = Math.Max(1, Math.Min(pageHeightPx - topPx, (int)Math.Round(stripHeight * scale)));
            nint bitmap = PdfiumNative.BitmapCreateEx(widthPx, stripPx, PdfiumNative.BitmapGray, 0, 0);
            if (bitmap == 0) { failure = $"PDFium could not make a {widthPx} x {stripPx} bitmap"; return null; }
            byte[] gray = new byte[widthPx * stripPx];
            try
            {
                PdfiumNative.BitmapFillRect(bitmap, 0, 0, widthPx, stripPx, 0xFFFFFFFF);
                PdfiumNative.RenderPageBitmap(bitmap, page, 0, -topPx, widthPx, pageHeightPx, 0, PdfiumNative.RenderAnnotations | PdfiumNative.RenderGrayscale);
                byte* buffer = (byte*)PdfiumNative.BitmapGetBuffer(bitmap);
                int stride = PdfiumNative.BitmapGetStride(bitmap);
                for (int y = 0; y < stripPx; y++) new ReadOnlySpan<byte>(buffer + (long)y * stride, widthPx).CopyTo(gray.AsSpan(y * widthPx));
            }
            finally { PdfiumNative.BitmapDestroy(bitmap); }
            double drawnTop = topPx / scale, drawnHeight = stripPx / scale;
            var marks = new float[boxes.Count * 4];
            for (int k = 0; k < boxes.Count; k++)
            {
                marks[k * 4] = (float)(boxes[k].L / width);
                marks[k * 4 + 1] = (float)((boxes[k].T - drawnTop) / drawnHeight);
                marks[k * 4 + 2] = (float)(boxes[k].R / width);
                marks[k * 4 + 3] = (float)((boxes[k].B - drawnTop) / drawnHeight);
            }
            return new Drawn(gray, widthPx, stripPx, marks);
        }
        finally { PdfiumNative.ClosePage(page); }
    }

    /// <summary>The hit's words boxed (a word that wraps gets a box per line), in points of the page as drawn (top-down, its
    /// rotation and crop box applied): the words at its index positions (the same text the page was indexed with, numbered by the
    /// index's own word scanner), else each asked word's first place in the text; none on a page without text (a scan).</summary>
    private static unsafe List<(double L, double T, double R, double B)> WordBoxesLocked(nint page, PdfStripRequest strip, double width, double height)
    {
        // page space to the page as drawn, through PDFium (it applies /Rotate and the crop box's origin), on a device 16x the
        // page's points so its whole-pixel answers keep sub-point precision
        const int Fine = 16;
        int deviceW = Math.Max(1, (int)Math.Round(width * Fine)), deviceH = Math.Max(1, (int)Math.Round(height * Fine));
        (double X, double Y) ToDrawn(double x, double y)
        {
            int dx = 0, dy = 0;
            if (PdfiumNative.PageToDevice(page, 0, 0, deviceW, deviceH, 0, x, y, &dx, &dy) == 0) return (x, height - y);   // unmapped: plain flip
            return (dx / (double)Fine, dy / (double)Fine);
        }
        var boxes = new List<(double L, double T, double R, double B)>();
        nint text = PdfiumNative.TextLoadPage(page);
        if (text == 0) return boxes;
        try
        {
            int count = PdfiumNative.TextCountChars(text);
            if (count <= 0) return boxes;
            char[] buffer = new char[count + 1];
            int written;
            fixed (char* p = buffer) written = PdfiumNative.TextGetText(text, 0, count, p);
            string pageText = new(buffer, 0, Math.Max(0, written - 1));
            foreach ((int at, int end) in Ranges(pageText, strip))
            {
                double l = double.MaxValue, t = double.MaxValue, r = double.MinValue, b = double.MinValue;
                for (int c = at; c < Math.Min(pageText.Length, end); c++)
                {
                    if (!IsWordChar(pageText[c])) continue;
                    // the text's index is not the character's: FPDFText_GetText leaves some out and adds others
                    int charIndex = PdfiumNative.TextGetCharIndexFromTextIndex(text, c);
                    if (charIndex < 0) continue;
                    double left, right, bottom, top;
                    if (PdfiumNative.TextGetCharBox(text, charIndex, &left, &right, &bottom, &top) == 0 || right <= left || top <= bottom) continue;
                    (double x1, double y1) = ToDrawn(left, top);
                    (double x2, double y2) = ToDrawn(right, bottom);
                    double charLeft = Math.Min(x1, x2), charRight = Math.Max(x1, x2), charTop = Math.Min(y1, y2), charBottom = Math.Max(y1, y2);
                    if (charRight <= charLeft || charBottom <= charTop) continue;
                    if (r > l && (charTop >= b || charBottom <= t))
                    {
                        // on another line: a box per line
                        boxes.Add((l, t, r, b));
                        l = t = double.MaxValue; r = b = double.MinValue;
                    }
                    l = Math.Min(l, charLeft); r = Math.Max(r, charRight);
                    t = Math.Min(t, charTop); b = Math.Max(b, charBottom);
                }
                if (r > l && b > t) boxes.Add((l, t, r, b));
            }
            return boxes;
        }
        finally { PdfiumNative.TextClosePage(text); }
    }

    /// <summary>The character ranges to box: the words at the hit's positions, else each asked word's first place.</summary>
    private static IEnumerable<(int Start, int End)> Ranges(string pageText, PdfStripRequest strip)
    {
        if (strip.Positions is { Length: > 0 } positions)
        {
            var wanted = new HashSet<int>(positions);
            foreach (FtsLib.Tokenization.WordPositions.Word word in FtsLib.Tokenization.WordPositions.Of(pageText))
                if (wanted.Contains(word.Position)) yield return (word.Start, word.End);
            yield break;
        }
        foreach (string word in strip.Words.Where(w => w.Length > 0).Distinct(StringComparer.Ordinal))
        {
            int at = pageText.IndexOf(word, StringComparison.Ordinal);
            if (at >= 0) yield return (at, at + word.Length);
        }
    }

    /// <summary>A character of a word's box: a word's range runs to past the separator that ended it.</summary>
    private static bool IsWordChar(char c) => char.IsLetterOrDigit(c) || char.GetUnicodeCategory(c) == System.Globalization.UnicodeCategory.NonSpacingMark || c is '"' or '\'' or '׳' or '״';

    /// <summary>8-bit grayscale rows (packed, <paramref name="width"/> each) as a PNG (filter 0 per row, zlib).</summary>
    private static byte[] EncodeGrayPng(byte[] gray, int width, int height)
    {
        var raw = new byte[(width + 1) * height];
        for (int y = 0; y < height; y++)
        {
            int o = y * (width + 1);
            raw[o] = 0;
            gray.AsSpan(y * width, width).CopyTo(raw.AsSpan(o + 1));
        }
        using var png = new MemoryStream();
        png.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height);
        header[8] = 8; header[9] = 0;   // 8 bits, grayscale; compression, filter, interlace 0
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
