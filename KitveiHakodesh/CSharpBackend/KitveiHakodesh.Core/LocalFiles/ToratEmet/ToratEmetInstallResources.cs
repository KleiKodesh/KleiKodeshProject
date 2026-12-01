using System.Collections.Concurrent;
using System.Text;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.LocalFiles.ToratEmet;

/// <summary>
/// What a Torat Emet book points at inside its own install: another book by UniqueId (read from the install's BooksConfig.txt,
/// "[Books\dir\file_title]" sections with "UniqueId=n") and a picture by its path relative to the install's Pics folder.
/// Nothing is generated; a per-install map reloads when BooksConfig.txt changes.
/// </summary>
public static class ToratEmetInstallResources
{
    private sealed record IdMap(DateTime Stamp, Dictionary<int, string> RelativeFileById);

    private static readonly ConcurrentDictionary<string, IdMap> Maps = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Regex SectionFile = new(@"^Books\\(?<path>(?:[^\\\]]+\\)*[^\\\]]+?\.[A-Za-z0-9]+)_", RegexOptions.CultureInvariant);

    /// <summary>The install root (the folder holding Books) of a file under an install's Books folder; null otherwise.</summary>
    internal static string? InstallRoot(string? bookFile)
    {
        var rest = ToratEmetNames.SegmentsUnderInstallBooks(bookFile);
        if (rest == null) return null;
        string full = bookFile!.Replace('/', '\\');
        string books = full.Substring(0, full.Length - string.Join("\\", rest).Length).TrimEnd('\\');
        return Path.GetDirectoryName(books);
    }

    /// <summary>The book file with this UniqueId in the install of <paramref name="fromFile"/>; null when there is none or the file is missing.</summary>
    public static string? BookPathByUniqueId(string fromFile, int uniqueId)
    {
        string? root = InstallRoot(fromFile);
        if (root == null) return null;
        string config = Path.Combine(root, "BooksConfig.txt");
        if (!File.Exists(config)) return null;
        DateTime stamp = File.GetLastWriteTimeUtc(config);
        if (!Maps.TryGetValue(root, out var map) || map.Stamp != stamp)
        {
            map = new IdMap(stamp, Parse(config));
            Maps[root] = map;
        }
        if (!map.RelativeFileById.TryGetValue(uniqueId, out var relative)) return null;
        string path = Path.Combine(root, "Books", relative);
        return File.Exists(path) ? path : null;
    }

    private static Dictionary<int, string> Parse(string config)
    {
        var byId = new Dictionary<int, string>();
        string? current = null;
        foreach (string raw in File.ReadLines(config, HebrewWindows()))
        {
            string line = raw.Trim();
            if (line.StartsWith('[') && line.EndsWith(']'))
            {
                var match = SectionFile.Match(line.Substring(1, line.Length - 2));
                current = match.Success ? match.Groups["path"].Value : null;
            }
            else if (current != null && line.StartsWith("UniqueId=", StringComparison.Ordinal) && int.TryParse(line.AsSpan(9), out int id))
                byId.TryAdd(id, current);
        }
        return byId;
    }

    private static Encoding HebrewWindows()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        return Encoding.GetEncoding(1255);
    }

    /// <summary>
    /// A picture of a book as its page names it ("../pics/x.png", "..\pics\a\b.gif"): the file under the install's Pics folder.
    /// Null for a source that leaves that folder, or a file that is not there or not a picture a browser shows.
    /// </summary>
    public static (string Path, string ContentType)? PicturePath(string bookFile, string source)
    {
        string? root = InstallRoot(bookFile);
        if (root == null || string.IsNullOrWhiteSpace(source)) return null;
        string relative = source.Replace('\\', '/').Trim();
        int pics = relative.IndexOf("/pics/", StringComparison.OrdinalIgnoreCase);
        if (pics >= 0) relative = relative.Substring(pics + 6);
        else if (relative.StartsWith("pics/", StringComparison.OrdinalIgnoreCase)) relative = relative.Substring(5);
        else relative = relative.TrimStart('.', '/');
        if (relative.Length == 0 || relative.Contains(':')) return null;
        string folder = Path.GetFullPath(Path.Combine(root, "Pics"));
        string full = Path.GetFullPath(Path.Combine(folder, relative.Replace('/', '\\')));
        if (!full.StartsWith(folder + "\\", StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) return null;
        string? type = Path.GetExtension(full).ToLowerInvariant() switch
        {
            ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".gif" => "image/gif", ".bmp" => "image/bmp",
            ".svg" => "image/svg+xml", ".webp" => "image/webp", ".ico" => "image/x-icon", _ => null,
        };
        return type == null ? null : (full, type);
    }
}
