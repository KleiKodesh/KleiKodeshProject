#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.HebrewBooks;

/// <summary>
/// The catalog titles of HebrewBooks files: a {bookId}.pdf directly in the user's HebrewBooks folder is shown by its book title,
/// not its number (file lists, folder search results). Display only.
/// </summary>
public static class HebrewBooksFileTitles
{
    private static readonly Lazy<HebrewBooksCatalogDbQueries?> Catalog =
        new(() => HebrewBooksCatalogDbQueries.Locate() is { } path ? new HebrewBooksCatalogDbQueries(path) : null);

    /// <summary>Parallel to <paramref name="paths"/>: the book title, or "" for a path that is not a book in the HebrewBooks folder.</summary>
    public static List<string> Titles(IReadOnlyList<string> paths, IReadOnlyList<bool> isFolder)
    {
        var titles = new List<string>(paths.Count);
        var ids = new int?[paths.Count];
        string folder = AppSettingsRegistry.GetHebrewBooksLocalFolder();
        var wanted = new HashSet<int>();
        for (int i = 0; i < paths.Count; i++)
        {
            titles.Add("");
            if (i < isFolder.Count && isFolder[i]) continue;
            if (((string.IsNullOrWhiteSpace(folder) ? null : BookIdOf(paths[i], folder)) ?? DtLibraryBookIdOf(paths[i])) is int id) { ids[i] = id; wanted.Add(id); }
        }
        if (wanted.Count == 0 || Catalog.Value is not { } catalog) return titles;

        Dictionary<int, string> byId = catalog.TitlesOf(wanted);
        for (int i = 0; i < paths.Count; i++)
            if (ids[i] is int id && byId.TryGetValue(id, out string? title)) titles[i] = title;
        return titles;
    }

    /// <summary>
    /// The book id of a PDF of a HebrewBooks DT library (the one hbsearch.exe serves: &lt;root&gt;\Books\&lt;folder&gt;\{bookId}.pdf beside
    /// &lt;root&gt;\App\Katalog.db), whose hits the HebrewBooks search page shows when it searches through the DT search.
    /// </summary>
    // A library folder is one disk probe (its Katalog.db), not one per result row; a folder may become one later (a drive plugged in):
    // only the yes answers are kept.
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> LibraryRoots = new(StringComparer.OrdinalIgnoreCase);

    public static int? DtLibraryBookIdOf(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || !string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase)) return null;
        string name = Path.GetFileNameWithoutExtension(path);
        if (!HebrewBooksLocalFolder.IsValidBookId(name) || name.Length > 9) return null;
        string? folder = Path.GetDirectoryName(path);
        string? books = folder == null ? null : Path.GetDirectoryName(folder);
        if (books == null || !string.Equals(Path.GetFileName(books), "Books", StringComparison.OrdinalIgnoreCase)) return null;
        string? root = Path.GetDirectoryName(books);
        if (root == null) return null;
        if (!LibraryRoots.ContainsKey(root))
        {
            if (!DtSearch.HebrewBooksDtSearchHost.IsLibrary(root)) return null;
            LibraryRoots.TryAdd(root, true);
        }
        return int.Parse(name, System.Globalization.CultureInfo.InvariantCulture);
    }

    /// <summary>The book id of <paramref name="path"/> when it is {bookId}.pdf directly in <paramref name="folder"/>.</summary>
    public static int? BookIdOf(string? path, string folder)
    {
        if (string.IsNullOrWhiteSpace(path)) return null;
        if (!string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase)) return null;
        string parent, home;
        try
        {
            parent = Path.GetFullPath(Path.GetDirectoryName(path) ?? "").TrimEnd('\\', '/');
            home = Path.GetFullPath(folder).TrimEnd('\\', '/');
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException)
        {
            return null;   // not a usable path: it is shown as stored
        }
        if (!string.Equals(parent, home, StringComparison.OrdinalIgnoreCase)) return null;
        string name = Path.GetFileNameWithoutExtension(path);
        if (!HebrewBooksLocalFolder.IsValidBookId(name) || name.Length > 9) return null;
        return int.Parse(name, System.Globalization.CultureInfo.InvariantCulture);
    }
}
