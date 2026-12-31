#nullable enable
using System;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>A shell bitmap (HBITMAP: a menu item's picture, a file's icon) as PNG bytes. Written by hand: System.Drawing is not in the service's AOT build.</summary>
internal static class ShellBitmapPng
{
    [DllImport("gdi32.dll", EntryPoint = "GetObjectW")] private static extern unsafe int GetObject(nint handle, int size, Bitmap* bitmap);
    [DllImport("gdi32.dll")] private static extern unsafe int GetDIBits(nint dc, nint bitmap, uint start, uint lines, byte* bits, BitmapInfo* info, uint usage);
    [DllImport("user32.dll")] private static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint hwnd, nint dc);

    [StructLayout(LayoutKind.Sequential)]
    private struct Bitmap { public int Type, Width, Height, WidthBytes; public ushort Planes, BitsPixel; public nint Bits; }

    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo { public uint Size; public int Width, Height; public ushort Planes, BitCount; public uint Compression, SizeImage; public int XPels, YPels; public uint ClrUsed, ClrImportant; public uint Color0, Color1, Color2; }

    /// <summary>Null when it is not a readable bitmap. The caller keeps ownership of the handle.</summary>
    public static unsafe byte[]? From(nint handle)
    {
        Bitmap bitmap;
        if (GetObject(handle, sizeof(Bitmap), &bitmap) == 0) return null;
        int width = bitmap.Width, height = Math.Abs(bitmap.Height);
        if (width <= 0 || height <= 0 || width > 1024 || height > 1024) return null;

        var pixels = new byte[width * height * 4];
        var info = new BitmapInfo { Size = 40, Width = width, Height = -height, Planes = 1, BitCount = 32 };
        nint dc = GetDC(0);
        int read;
        fixed (byte* bits = pixels) read = GetDIBits(dc, handle, 0, (uint)height, bits, &info, 0);
        ReleaseDC(0, dc);
        if (read == 0) return null;

        // No transparency in it (an old 24-bit picture): the whole square is drawn.
        bool hasAlpha = false;
        if (bitmap.BitsPixel == 32) for (int i = 3; i < pixels.Length; i += 4) if (pixels[i] != 0) { hasAlpha = true; break; }
        for (int i = 0; i < pixels.Length; i += 4)
        {
            byte b = pixels[i], g = pixels[i + 1], r = pixels[i + 2], a = hasAlpha ? pixels[i + 3] : (byte)255;
            pixels[i] = Plain(r, a); pixels[i + 1] = Plain(g, a); pixels[i + 2] = Plain(b, a); pixels[i + 3] = a;
        }
        return Encode(pixels, width, height);
    }

    /// <summary>Shell bitmaps hold colours already multiplied by their transparency; PNG holds them plain.</summary>
    private static byte Plain(byte colour, byte alpha) => alpha == 0 ? (byte)0 : (byte)Math.Min(255, (colour * 255 + alpha / 2) / alpha);

    private static byte[] Encode(byte[] rgba, int width, int height)
    {
        var raw = new byte[(width * 4 + 1) * height];
        for (int y = 0; y < height; y++) Buffer.BlockCopy(rgba, y * width * 4, raw, y * (width * 4 + 1) + 1, width * 4);

        using var data = new MemoryStream();
        data.WriteByte(0x78); data.WriteByte(0x9C);
        using (var deflate = new DeflateStream(data, CompressionLevel.Fastest, leaveOpen: true)) deflate.Write(raw, 0, raw.Length);
        uint s1 = 1, s2 = 0;
        foreach (byte value in raw) { s1 = (s1 + value) % 65521; s2 = (s2 + s1) % 65521; }
        WriteUInt(data, (s2 << 16) | s1);

        using var png = new MemoryStream();
        png.Write(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }, 0, 8);
        using var header = new MemoryStream();
        WriteUInt(header, (uint)width); WriteUInt(header, (uint)height);
        header.Write(new byte[] { 8, 6, 0, 0, 0 }, 0, 5);
        Chunk(png, "IHDR", header.ToArray()); Chunk(png, "IDAT", data.ToArray()); Chunk(png, "IEND", Array.Empty<byte>());
        return png.ToArray();
    }

    private static void Chunk(Stream to, string type, byte[] body)
    {
        WriteUInt(to, (uint)body.Length);
        uint crc = 0xFFFFFFFF;
        void Put(byte value)
        {
            to.WriteByte(value);
            crc ^= value;
            for (int k = 0; k < 8; k++) crc = (crc & 1) != 0 ? 0xEDB88320 ^ (crc >> 1) : crc >> 1;
        }
        foreach (char c in type) Put((byte)c);
        foreach (byte value in body) Put(value);
        WriteUInt(to, ~crc);
    }

    private static void WriteUInt(Stream to, uint value)
    {
        to.WriteByte((byte)(value >> 24)); to.WriteByte((byte)(value >> 16)); to.WriteByte((byte)(value >> 8)); to.WriteByte((byte)value);
    }
}
