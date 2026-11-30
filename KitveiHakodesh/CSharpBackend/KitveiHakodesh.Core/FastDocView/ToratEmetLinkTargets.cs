using System.Collections.Concurrent;
using System.Text;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// Where a Torat Emet cross-book reference leads ("{דברים ו-ז}" -> the book whose title is "דברים"): the book of the SAME library as the
/// book the link is in, whose title line ("$ &lt;title&gt;") is the reference's book name. As the program's exported pages show
/// (their 91,342 links): of the books with that title the one that is no combined view (no MixedDisplay), lowest UniqueId first -
/// "דברים" is the Tanach book (764), never its combined view (1428). The library is the "Books" folder above the book (else the
/// folder three levels up); its titles are read once (each book's first lines only) and kept per library.
/// </summary>
public static class ToratEmetLinkTargets
{
    private const int HeadBytes = 8192;
    private static readonly ConcurrentDictionary<string, Lazy<Dictionary<string, string>>> Libraries = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The file of the book named <paramref name="bookName"/> in the library of <paramref name="fromFile"/>; null when there is none.</summary>
    public static string? Find(string fromFile, string bookName)
    {
        if (string.IsNullOrWhiteSpace(fromFile) || string.IsNullOrWhiteSpace(bookName) || LibraryOf(fromFile) is not { } root) return null;
        Dictionary<string, string> titles = Libraries.GetOrAdd(root, r => new Lazy<Dictionary<string, string>>(() => ReadTitles(r))).Value;
        return titles.TryGetValue(Normalize(bookName), out string? path) ? path : null;
    }

    private static string? LibraryOf(string file)
    {
        string? folder = Path.GetDirectoryName(Path.GetFullPath(file));
        string? third = null;
        for (int up = 0; folder is not null && up < 8; up++, folder = Path.GetDirectoryName(folder))
        {
            if (string.Equals(Path.GetFileName(folder), "Books", StringComparison.OrdinalIgnoreCase)) return folder;
            if (up == 2) third = folder;
        }
        return third;
    }

    private static Dictionary<string, string> ReadTitles(string root)
    {
        var best = new Dictionary<string, (int Id, string Path)>(StringComparer.Ordinal);
        IEnumerable<string> files;
        try { files = Directory.EnumerateFiles(root, "*.txt", SearchOption.AllDirectories).ToArray(); }
        catch (IOException) { return []; }
        catch (UnauthorizedAccessException) { return []; }
        Encoding hebrew = CodePagesEncodingProvider.Instance.GetEncoding(1255)!;
        byte[] buffer = new byte[HeadBytes];
        foreach (string file in files)
        {
            if (file.EndsWith(".notes.txt", StringComparison.OrdinalIgnoreCase)) continue;
            int read;
            try
            {
                using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1, FileOptions.None);
                read = stream.ReadAtLeast(buffer, buffer.Length, throwOnEndOfStream: false);
            }
            catch (IOException) { continue; }            // a book that cannot be read is no link target
            catch (UnauthorizedAccessException) { continue; }
            if (read == 0 || buffer[0] != (byte)'&') continue;
            bool isUtf8 = read >= 3 && buffer[0] == 0xEF && buffer[1] == 0xBB && buffer[2] == 0xBF;
            string head = (isUtf8 ? Encoding.UTF8 : hebrew).GetString(buffer, 0, read);
            int lineEnd = head.IndexOfAny(['\r', '\n']);
            string metadata = lineEnd < 0 ? head : head.Substring(0, lineEnd);
            if (Value(metadata, "MixedDisplay") is { Length: > 0 } mixed && mixed != "0") continue;   // a combined view is never a link's book
            if (!int.TryParse(Value(metadata, "UniqueId"), out int id)) id = int.MaxValue;
            string? title = null;
            foreach (string line in head.Split('\n').Skip(1).Take(60))
                if (line.StartsWith("$ ", StringComparison.Ordinal)) { title = line.Substring(2).Trim(); break; }
            if (title is null) continue;
            string key = Normalize(title);
            if (key.Length > 0 && (!best.TryGetValue(key, out var known) || id < known.Id)) best[key] = (id, file);
        }
        return best.ToDictionary(pair => pair.Key, pair => pair.Value.Path, StringComparer.Ordinal);
    }

    private static string? Value(string metadata, string key)
    {
        int at = metadata.IndexOf("&" + key + "=", StringComparison.OrdinalIgnoreCase);
        if (at < 0) return null;
        int start = at + key.Length + 2, end = metadata.IndexOf('&', start);
        return (end < 0 ? metadata.Substring(start) : metadata.Substring(start, end - start)).Trim();
    }

    /// <summary>A title as links compare it: no nikud or cantillation, no quote marks, white space collapsed.</summary>
    private static string Normalize(string text)
    {
        var plain = new StringBuilder(text.Length);
        bool isSpace = false;
        foreach (char c in text)
        {
            if (c is >= '֑' and <= 'ׇ' && c != '־') continue;
            if (c is '"' or '\'' or '׳' or '״') continue;
            if (char.IsWhiteSpace(c)) { isSpace = plain.Length > 0; continue; }
            if (isSpace) { plain.Append(' '); isSpace = false; }
            plain.Append(c);
        }
        return plain.ToString();
    }
}
