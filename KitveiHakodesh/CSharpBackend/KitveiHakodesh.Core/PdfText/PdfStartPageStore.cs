using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>A <see cref="PdfStartPageStore"/> request: the PDF's path and, for a save, the reader's bytes (none: forget the PDF).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfStartPageArgs
{
    public string File { get; set; } = "";
    public byte[] Data { get; set; } = [];
    /// <summary>A load of the PDF's stamp alone.</summary>
    public bool StampOnly { get; set; }
}

/// <summary>What is kept of a PDF (empty: nothing), and the PDF's stamp now: its size and time, "" when it is not a file.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfStartPages
{
    public string Stamp { get; set; } = "";
    public byte[] Data { get; set; } = [];
}

/// <summary>
/// What the reader needs to show each PDF again at once - its page count, page sizes, and the pages last on screen with their text (<c>PdfStartPages\</c> beside the app), so coming
/// back starts on them while the file is still being opened. One file per PDF, the last view only, in the reader's own bytes
/// (vue-frontend pdfStartPages.ts). Beyond <see cref="MaxTotalBytes"/> the least recently used files are deleted.
/// </summary>
public static class PdfStartPageStore
{
    private const long MaxTotalBytes = 200L * 1024 * 1024;
    private static readonly object Lock = new();
    private static string Folder => AppFileLocator.ResolveWritablePath("PdfStartPages");

    private static string PathOf(string pdf)
    {
        if (string.IsNullOrEmpty(pdf)) throw new ArgumentException("The PDF is required.", nameof(pdf));
        return Path.Combine(Folder, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(pdf))) + ".bin");
    }

    private static string StampOf(string pdf)
    {
        // Without a path of its own the reader's name for it is an address.
        var file = Path.IsPathFullyQualified(pdf) ? new FileInfo(pdf) : null;
        return file is { Exists: true } ? $"{file.Length}-{file.LastWriteTimeUtc.Ticks}" : "";
    }

    /// <summary>The PDF's stamp and its saved start pages, now the most recently used.</summary>
    public static PdfStartPages Load(string pdf, bool stampOnly) =>
        new() { Stamp = StampOf(pdf), Data = stampOnly ? [] : Read(pdf) };

    private static byte[] Read(string pdf)
    {
        string path = PathOf(pdf);
        lock (Lock)
        {
            if (!File.Exists(path)) return [];
            byte[] data = File.ReadAllBytes(path);
            try { File.SetLastWriteTimeUtc(path, DateTime.UtcNow); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { HandledErrorLog.Report($"PDF start pages {path}: use time not set", ex); }
            return data;
        }
    }

    /// <summary>Saves the PDF's start pages in place of its earlier ones (no data: only deletes those), then deletes the least recently used files over the limit.</summary>
    public static void Save(string pdf, byte[] data)
    {
        string path = PathOf(pdf);
        lock (Lock)
        {
            if (data.Length == 0)
            {
                if (File.Exists(path)) File.Delete(path);
                return;
            }
            Directory.CreateDirectory(Folder);
            string temp = path + ".tmp";
            File.WriteAllBytes(temp, data);
            File.Move(temp, path, overwrite: true);
            Trim();
        }
    }

    private static void Trim()
    {
        long total = 0;
        foreach (FileInfo file in new DirectoryInfo(Folder).GetFiles().OrderByDescending(f => f.LastWriteTimeUtc))
        {
            total += file.Length;
            if (total <= MaxTotalBytes) continue;
            try { file.Delete(); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { HandledErrorLog.Report($"PDF start pages {file.FullName}: not deleted", ex); }
        }
    }
}
