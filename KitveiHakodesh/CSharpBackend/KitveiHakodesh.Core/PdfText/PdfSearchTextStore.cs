using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// The in-document PDF search's index: each page's text, read once with PDFium and kept ON DISK beside the app
/// (<c>PdfSearchIndex\</c>), never held in memory past a call. Shared by every window, the desktop app and the add-in
/// (they all ask the service). Per PDF version (full path, size, last write time; a changed file gets a new entry and the
/// old one is pruned in time) two files:
///   <c>key.idx</c> - page count, then per page (offset int64, byte length int32; length -1 = not read yet);
///   <c>key.txt</c> - the pages' UTF-8 text, appended as they are read.
/// A search reads only the pages its step needs; PDFium reads only the pages not in the index, one page per turn of its
/// lock (<see cref="PdfiumTextExtractor.ExtractPages"/>), never the whole document, and the reader's pdf.js is not involved.
/// </summary>
public static class PdfSearchTextStore
{
    private const string FolderName = "PdfSearchIndex";
    private const int SavedFiles = 200;
    private const long SavedBytes = 1L << 30;   // 1 GB of page text
    private const int HeaderBytes = 8;   // "KHPI" + page count
    private const int EntryBytes = 12;   // offset int64 + length int32
    private static ReadOnlySpan<byte> Magic => "KHPI"u8;

    /// <summary>Every index file is read and written under this lock (PDFium reads run outside it).</summary>
    private static readonly object Lock = new();

    /// <summary>The page count of the PDF at <paramref name="path"/>. Throws as <see cref="PdfiumTextExtractor.ExtractPages"/>.</summary>
    public static int PageCount(string path)
    {
        string key = KeyOf(path);
        lock (Lock)
        {
            int? known = ReadPageCount(key);
            if (known is int count) return count;
        }
        int pages = PdfiumOpenFiles.Use(path, PdfiumNative.GetPageCount);
        lock (Lock) return ReadPageCount(key) ?? CreateIndex(key, pages);
    }

    /// <summary>The raw text of the 0-based pages <paramref name="first"/>..<paramref name="first"/>+<paramref name="count"/>-1
    /// ("" for a page PDFium could not read). Pages not in the index yet are read now with PDFium and added to it.</summary>
    public static string[] Pages(string path, int first, int count, CancellationToken cancel = default)
    {
        string key = KeyOf(path);
        int? known;
        lock (Lock) known = ReadPageCount(key, touch: false);
        int pageCount = known ?? PageCount(path);
        int end = Math.Min(pageCount, first + count);
        if (end <= first) return [];
        var texts = new string?[end - first];
        lock (Lock) ReadPages(key, first, texts);

        var missing = new List<int>();
        for (int i = 0; i < texts.Length; i++)
            if (texts[i] is null) missing.Add(first + i + 1);
        if (missing.Count > 0)
        {
            string?[] read = PdfiumTextExtractor.ExtractPages(path, missing, cancel);
            for (int k = 0; k < missing.Count; k++) texts[missing[k] - 1 - first] = read[k] ?? "";
            lock (Lock)
            {
                try { AppendPages(key, missing, read); }
                // the search still answers from what it read; the next one reads these pages again
                catch (Exception ex) { HandledErrorLog.Report($"PDF search index {key}: pages not saved", ex); }
            }
        }
        var result = new string[texts.Length];
        for (int i = 0; i < texts.Length; i++) result[i] = texts[i] ?? "";
        return result;
    }

    private static string KeyOf(string path)
    {
        var info = new FileInfo(path);
        if (!info.Exists) throw new FileNotFoundException("The PDF is not there.", path);
        string version = $"{Path.GetFullPath(info.FullName).ToUpperInvariant()}|{info.Length}|{info.LastWriteTimeUtc.Ticks}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(version)))[..32];
    }

    private static string Folder => AppFileLocator.ResolveWritablePath(FolderName);
    private static string IndexFile(string key) => Path.Combine(Folder, key + ".idx");
    private static string TextFile(string key) => Path.Combine(Folder, key + ".txt");

    // ---- under Lock ----

    private static int? ReadPageCount(string key, bool touch = true)
    {
        string file = IndexFile(key);
        if (!File.Exists(file)) return null;
        Span<byte> header = stackalloc byte[HeaderBytes];
        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            int count = stream.Read(header) == HeaderBytes ? BinaryPrimitives.ReadInt32LittleEndian(header[4..]) : -1;
            // a bad header, or entries cut short (a crash while it was made): made anew
            if (!header[..4].SequenceEqual(Magic) || count < 0 || stream.Length != HeaderBytes + (long)count * EntryBytes)
            {
                stream.Dispose();
                Discard(key);
                return null;
            }
        }
        if (touch) File.SetLastWriteTimeUtc(file, DateTime.UtcNow);   // recently used: pruned last
        return BinaryPrimitives.ReadInt32LittleEndian(header[4..]);
    }

    private static int CreateIndex(string key, int pageCount)
    {
        Directory.CreateDirectory(Folder);
        var bytes = new byte[HeaderBytes + (long)pageCount * EntryBytes];
        Magic.CopyTo(bytes);
        BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(4), pageCount);
        for (int i = 0; i < pageCount; i++)
            BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(HeaderBytes + i * EntryBytes + 8), -1);
        File.WriteAllBytes(TextFile(key), []);
        string temp = IndexFile(key) + ".tmp";
        File.WriteAllBytes(temp, bytes);
        File.Move(temp, IndexFile(key), overwrite: true);   // whole or not at all
        Prune();
        return pageCount;
    }

    private static void ReadPages(string key, int first, string?[] texts)
    {
        var entries = new byte[texts.Length * EntryBytes];
        using var index = new FileStream(IndexFile(key), FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        index.Position = HeaderBytes + (long)first * EntryBytes;
        index.ReadExactly(entries);
        using var text = new FileStream(TextFile(key), FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        for (int i = 0; i < texts.Length; i++)
        {
            long offset = BinaryPrimitives.ReadInt64LittleEndian(entries.AsSpan(i * EntryBytes));
            int length = BinaryPrimitives.ReadInt32LittleEndian(entries.AsSpan(i * EntryBytes + 8));
            if (length < 0 || offset + length > text.Length) continue;   // not read yet (or cut short: read again)
            var bytes = new byte[length];
            text.Position = offset;
            text.ReadExactly(bytes);
            texts[i] = Encoding.UTF8.GetString(bytes);
        }
    }

    private static void AppendPages(string key, List<int> pageNumbers, string?[] read)
    {
        using var text = new FileStream(TextFile(key), FileMode.Append, FileAccess.Write, FileShare.Read);
        using var index = new FileStream(IndexFile(key), FileMode.Open, FileAccess.ReadWrite, FileShare.Read);
        Span<byte> entry = stackalloc byte[EntryBytes];
        for (int k = 0; k < pageNumbers.Count; k++)
        {
            // another window's search read this page meanwhile: its text is in already (never twice)
            index.Position = HeaderBytes + (long)(pageNumbers[k] - 1) * EntryBytes;
            index.ReadExactly(entry);
            if (BinaryPrimitives.ReadInt32LittleEndian(entry[8..]) >= 0) continue;
            byte[] bytes = Encoding.UTF8.GetBytes(read[k] ?? "");
            long offset = text.Position;
            text.Write(bytes);
            BinaryPrimitives.WriteInt64LittleEndian(entry, offset);
            BinaryPrimitives.WriteInt32LittleEndian(entry[8..], bytes.Length);
            index.Position = HeaderBytes + (long)(pageNumbers[k] - 1) * EntryBytes;
            index.Write(entry);
        }
        text.Flush(flushToDisk: false);   // the text before the entries that point at it
    }

    private static void Discard(string key)
    {
        foreach (string file in new[] { IndexFile(key), TextFile(key) })
        {
            try { File.Delete(file); }
            catch (Exception ex) { HandledErrorLog.Report($"PDF search index {file}: not deleted", ex); }
        }
    }

    /// <summary>The most recently used files are kept: at most <see cref="SavedFiles"/>, and <see cref="SavedBytes"/> of text in all.
    /// A text file left without its index (a crash between the two writes) goes too.</summary>
    private static void Prune()
    {
        var folder = new DirectoryInfo(Folder);
        var indexes = folder.GetFiles("*.idx").OrderByDescending(f => f.LastWriteTimeUtc).ToList();
        var keys = new HashSet<string>(indexes.Select(f => Path.GetFileNameWithoutExtension(f.Name)), StringComparer.OrdinalIgnoreCase);
        foreach (FileInfo text in folder.GetFiles("*.txt"))
            if (!keys.Contains(Path.GetFileNameWithoutExtension(text.Name))) Discard(Path.GetFileNameWithoutExtension(text.Name));
        long bytes = 0;
        for (int i = 0; i < indexes.Count; i++)
        {
            string key = Path.GetFileNameWithoutExtension(indexes[i].Name);
            var text = new FileInfo(TextFile(key));
            bytes += indexes[i].Length + (text.Exists ? text.Length : 0);
            if (i > 0 && (i >= SavedFiles || bytes > SavedBytes)) Discard(key);
        }
    }
}
