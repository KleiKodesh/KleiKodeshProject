using FastDocView.Docx;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>fastDocViewKeptVersions: the versions kept beside a document, told to the user or not yet.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewKeptVersionsArgs
{
    /// <summary>The document's path, there or missing.</summary>
    public string Path { get; set; } = "";
    /// <summary>Kept versions the user was just told of.</summary>
    public string[]? Told { get; set; }
    /// <summary>All of them, also those the user was told of (the document was deleted: they stay).</summary>
    public bool WithTold { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewKeptVersionsResult
{
    public string[] Paths { get; set; } = [];
}

/// <summary>
/// The kept versions (<see cref="DocxSetAside.KeptFilesOf"/>) the user was told of, once for ever: a text file beside the app, one file name a line.
/// The name alone: it holds the time and its document's mark, and stays the same when the notebooks folder moves.
/// </summary>
public static class FastDocViewKeptVersions
{
    /// <summary>The oldest lines go beyond this: about 100 KB.</summary>
    private const int MostNames = 1000;

    private static readonly object Gate = new();

    private static string ListPath => Path.Combine(AppFileLocator.DataRoot, "FastDocViewKeptVersionsTold.txt");

    /// <summary>
    /// What the user was not told of yet; <see cref="FastDocViewKeptVersionsArgs.Told"/> are told from now on. For the page also when the document
    /// itself is missing (a program took away what would have brought it back).
    /// </summary>
    public static FastDocViewKeptVersionsResult Ask(FastDocViewKeptVersionsArgs args)
    {
        Add(args.Told ?? []);
        return new FastDocViewKeptVersionsResult { Paths = string.IsNullOrWhiteSpace(args.Path) ? [] : Untold(args.Path, args.WithTold) };
    }

    internal static string[] Untold(string documentPath, bool withTold = false)
    {
        try
        {
            string[] kept = DocxSetAside.KeptFilesOf(documentPath);
            if (kept.Length == 0 || withTold) return kept;
            HashSet<string> told = new(Read(), StringComparer.OrdinalIgnoreCase);
            return kept.Where(path => !told.Contains(Path.GetFileName(path))).ToArray();
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { return []; }      // told at the next opening
    }

    private static void Add(IReadOnlyCollection<string> paths)
    {
        if (paths.Count == 0) return;
        lock (Gate)
            try
            {
                string[] names = [.. Read().Concat(paths.Select(path => Path.GetFileName(path))).Distinct(StringComparer.OrdinalIgnoreCase).TakeLast(MostNames)];
                string made = ListPath + ".new";
                File.WriteAllLines(made, names);
                File.Move(made, ListPath, overwrite: true);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                Console.Error.WriteLine("[FastDocView] the kept versions told not written, told again next time: " + exception.Message);
            }
    }

    private static string[] Read()
    {
        try { return File.ReadAllLines(ListPath); }
        catch (Exception exception) when (exception is FileNotFoundException or DirectoryNotFoundException) { return []; }
    }
}
