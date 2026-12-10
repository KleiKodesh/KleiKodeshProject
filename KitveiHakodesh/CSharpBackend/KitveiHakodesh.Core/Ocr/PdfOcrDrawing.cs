using KitveiHakodesh.Core.PdfText;

namespace KitveiHakodesh.Core.Ocr;

/// <summary>A piece of a page as the reader shows it (the page's own rotation applied): fractions 0..1 of its width and
/// height, top-down.</summary>
public readonly record struct PdfPageArea(int PageIndex, double Left, double Top, double Right, double Bottom);

/// <summary>
/// PDF pages drawn for Tesseract by PDFium, gray, white background, annotations included. Only the pixels asked for are
/// drawn: PDFium is given a bitmap of the area alone with the page shifted into it. Every call runs inside
/// <see cref="PdfiumOpenFiles"/>'s lock (PDFium is not thread-safe); Tesseract reads outside it.
/// </summary>
internal static class PdfOcrDrawing
{
    /// <summary>The largest image drawn (as the reader's OCR always capped it): 16 megapixels.</summary>
    internal const double MaxPixels = 16_000_000;

    /// <summary>The page drawn whole, and where the image's bottom-left, bottom-right and top-left corners are on the page
    /// (user space points; the text-layer PDF is placed by them).</summary>
    internal static (GrayImage Image, double[] Corners)? Page(nint document, int pageIndex, int dpi)
    {
        return WithPage(document, pageIndex, (page, width, height) =>
        {
            double scale = Math.Min(dpi / 72.0, Math.Sqrt(MaxPixels / (width * height)));
            int w = Math.Max(1, (int)Math.Ceiling(width * scale)), h = Math.Max(1, (int)Math.Ceiling(height * scale));
            var image = Draw(page, w, h, 0, 0, w, h, (int)Math.Round(scale * 72));
            var corners = new double[6];
            Corner(page, w, h, 0, h, corners, 0);
            Corner(page, w, h, w, h, corners, 2);
            Corner(page, w, h, 0, 0, corners, 4);
            return (image, corners);
        });
    }

    /// <summary>One area of a page at <paramref name="dpi"/> (smaller when the whole area would pass <see cref="MaxPixels"/>).</summary>
    internal static GrayImage? Area(nint document, PdfPageArea area, int dpi, double maxPixels = MaxPixels)
    {
        return WithPage(document, area.PageIndex, (page, width, height) =>
        {
            double left = Math.Clamp(Math.Min(area.Left, area.Right), 0, 1), right = Math.Clamp(Math.Max(area.Left, area.Right), 0, 1);
            double top = Math.Clamp(Math.Min(area.Top, area.Bottom), 0, 1), bottom = Math.Clamp(Math.Max(area.Top, area.Bottom), 0, 1);
            double areaPoints = (right - left) * width * (bottom - top) * height;
            if (areaPoints <= 0) return null;
            double scale = Math.Min(dpi / 72.0, Math.Sqrt(maxPixels / areaPoints));
            int pageW = Math.Max(1, (int)Math.Round(width * scale)), pageH = Math.Max(1, (int)Math.Round(height * scale));
            int x0 = (int)Math.Floor(left * pageW), y0 = (int)Math.Floor(top * pageH);
            int w = Math.Max(1, (int)Math.Ceiling(right * pageW) - x0), h = Math.Max(1, (int)Math.Ceiling(bottom * pageH) - y0);
            return Draw(page, w, h, -x0, -y0, pageW, pageH, (int)Math.Round(scale * 72));
        });
    }

    /// <summary>The top <paramref name="zone"/> of the page, <paramref name="widthPx"/> wide (the page header's strip).</summary>
    internal static GrayImage? Top(nint document, int pageIndex, int widthPx, double zone)
    {
        return WithPage(document, pageIndex, (page, width, height) =>
        {
            double scale = widthPx / width;
            int pageH = Math.Max(1, (int)Math.Round(height * scale));
            int h = Math.Max(1, (int)Math.Round(pageH * zone));
            return Draw(page, widthPx, h, 0, 0, widthPx, pageH, (int)Math.Round(scale * 72));
        });
    }

    private static T? WithPage<T>(nint document, int pageIndex, Func<nint, double, double, T?> draw)
    {
        if (pageIndex < 0 || pageIndex >= PdfiumNative.GetPageCount(document)) return default;
        nint page = PdfiumNative.LoadPage(document, pageIndex);
        if (page == 0) throw new InvalidDataException($"PDFium could not load page {pageIndex + 1}: {PdfiumNative.ErrorText(PdfiumNative.GetLastError())}");
        try
        {
            double width = PdfiumNative.GetPageWidthF(page), height = PdfiumNative.GetPageHeightF(page);
            if (width <= 0 || height <= 0) throw new InvalidDataException($"Page {pageIndex + 1} has no size ({width} x {height})");
            return draw(page, width, height);
        }
        finally { PdfiumNative.ClosePage(page); }
    }

    /// <summary>A <paramref name="w"/> x <paramref name="h"/> bitmap with the page (sized pageW x pageH) drawn at (startX, startY).</summary>
    private static unsafe GrayImage Draw(nint page, int w, int h, int startX, int startY, int pageW, int pageH, int dpi)
    {
        nint bitmap = PdfiumNative.BitmapCreateEx(w, h, PdfiumNative.BitmapGray, 0, 0);
        if (bitmap == 0) throw new InvalidOperationException($"PDFium could not make a {w} x {h} bitmap");
        var pixels = new byte[w * h];
        try
        {
            PdfiumNative.BitmapFillRect(bitmap, 0, 0, w, h, 0xFFFFFFFF);
            PdfiumNative.RenderPageBitmap(bitmap, page, startX, startY, pageW, pageH, 0, PdfiumNative.RenderAnnotations | PdfiumNative.RenderGrayscale);
            byte* buffer = (byte*)PdfiumNative.BitmapGetBuffer(bitmap);
            int stride = PdfiumNative.BitmapGetStride(bitmap);
            for (int y = 0; y < h; y++) new ReadOnlySpan<byte>(buffer + (long)y * stride, w).CopyTo(pixels.AsSpan(y * w));
        }
        finally { PdfiumNative.BitmapDestroy(bitmap); }
        return new GrayImage(w, h, pixels, dpi);
    }

    private static unsafe void Corner(nint page, int w, int h, int x, int y, double[] into, int at)
    {
        double px, py;
        PdfiumNative.DeviceToPage(page, 0, 0, w, h, 0, x, y, &px, &py);
        into[at] = px;
        into[at + 1] = py;
    }
}
