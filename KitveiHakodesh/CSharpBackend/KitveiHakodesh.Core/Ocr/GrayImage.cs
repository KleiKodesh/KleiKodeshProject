namespace KitveiHakodesh.Core.Ocr;

/// <summary>An 8-bit gray image (one byte per pixel, rows packed), drawn at <see cref="Dpi"/>: what Tesseract reads.</summary>
internal sealed class GrayImage(int width, int height, byte[] pixels, int dpi)
{
    public int Width { get; } = width;
    public int Height { get; } = height;
    public byte[] Pixels { get; } = pixels;
    public int Dpi { get; } = dpi;

    /// <summary>A Leptonica Pix copy (8 bpp); the caller destroys it. Leptonica keeps the bytes of a 32-bit word
    /// big-endian, so on x86 each word's four pixels are written in reverse.</summary>
    public unsafe nint ToPix()
    {
        nint pix = TesseractNative.PixCreate(Width, Height, 8);
        if (pix == 0) throw new InvalidOperationException($"Leptonica could not make a {Width} x {Height} image");
        TesseractNative.PixSetResolution(pix, Dpi, Dpi);
        byte* data = (byte*)TesseractNative.PixGetData(pix);
        int rowBytes = TesseractNative.PixGetWpl(pix) * 4;
        fixed (byte* source = Pixels)
        {
            for (int y = 0; y < Height; y++)
            {
                byte* from = source + (long)y * Width;
                byte* to = data + (long)y * rowBytes;
                for (int x = 0; x < Width; x++) to[x ^ 3] = from[x];
            }
        }
        return pix;
    }

    /// <summary>The image's rows from <paramref name="top"/> (exclusive end <paramref name="bottom"/>) as a new image.</summary>
    public GrayImage Rows(int top, int bottom)
    {
        var rows = new byte[(bottom - top) * Width];
        Array.Copy(Pixels, top * Width, rows, 0, rows.Length);
        return new GrayImage(Width, bottom - top, rows, Dpi);
    }

    /// <summary>Images stacked top to bottom on white, as wide as the widest (an area that spans pages).</summary>
    public static GrayImage Stack(IReadOnlyList<GrayImage> parts)
    {
        if (parts.Count == 1) return parts[0];
        int width = parts.Max(p => p.Width), height = parts.Sum(p => p.Height);
        var pixels = new byte[width * height];
        Array.Fill(pixels, (byte)255);
        int top = 0;
        foreach (var part in parts)
        {
            for (int y = 0; y < part.Height; y++) Array.Copy(part.Pixels, y * part.Width, pixels, (top + y) * width, part.Width);
            top += part.Height;
        }
        return new GrayImage(width, height, pixels, parts[0].Dpi);
    }
}
