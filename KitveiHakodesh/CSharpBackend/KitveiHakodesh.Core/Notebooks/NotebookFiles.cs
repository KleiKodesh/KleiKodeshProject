using MessagePack;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>notebookFile: where a book's notebook lives under the user's notebooks folder; <see cref="Create"/> makes it.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookFileArgs
{
    /// <summary>The folder the user chose for notebooks.</summary>
    public string Folder { get; set; } = "";
    /// <summary>The book's catalog categories, outermost first: the notebook's folders.</summary>
    public string[] CategoryPath { get; set; } = [];
    public string Title { get; set; } = "";
    /// <summary>Make the notebook (folders + an empty notebook) when it does not exist: the user typed its first character.</summary>
    public bool Create { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookFileResult
{
    public string Path { get; set; } = "";
    public bool Exists { get; set; }
}

/// <summary>
/// Notebooks: one .docx per catalog book, in the catalog's folder structure under the folder the user chose, so they
/// open from disk and in Word as well. Nothing is written until the user types: <see cref="Locate"/> with
/// <c>Create</c> makes the folders and the notebook then.
/// </summary>
public static class NotebookFiles
{
    public static NotebookFileResult Locate(NotebookFileArgs args)
    {
        string folder = (args.Folder ?? "").Trim();
        if (!Path.IsPathFullyQualified(folder) || folder.StartsWith(@"\\", StringComparison.Ordinal))
            throw new ArgumentException("The notebooks folder must be a local absolute path.", nameof(args));
        string directory = (args.CategoryPath ?? []).Select(FileNamePart).Where(part => part.Length > 0)
                                                    .Aggregate(Path.GetFullPath(folder), Path.Combine);
        string title = FileNamePart(args.Title ?? "");
        if (title.Length == 0) throw new ArgumentException("A notebook needs its book's title.", nameof(args));
        string path = Path.Combine(directory, title + ".docx");
        // Word opens no file whose full path is MAX_PATH (260) or longer.
        if (path.Length >= MaxPathForWord)
            throw new PathTooLongException($"The notebook's path is {path.Length} characters long; Word opens only paths shorter than {MaxPathForWord}. Choose a notebooks folder closer to the drive's root.");
        if (args.Create && !File.Exists(path))
        {
            Directory.CreateDirectory(directory);
            NotebookTemplate.Write(path);
        }
        return new NotebookFileResult { Path = path, Exists = File.Exists(path) };
    }

    private const int MaxPathForWord = 260;
    /// <summary>A catalog name longer than this is cut (a long title alone would pass Word's path limit).</summary>
    private const int MaxNamePartLength = 100;

    /// <summary>
    /// A catalog name as one file-name part (at most 100 characters): characters Windows does not allow in a name become '-', trailing dots and
    /// spaces go (Windows drops them), and a reserved device name (CON, NUL, COM1, ...) gets a '_' after it.
    /// </summary>
    internal static string FileNamePart(string name)
    {
        if (name.Length > MaxNamePartLength) name = name.Substring(0, MaxNamePartLength);
        char[] invalid = Path.GetInvalidFileNameChars();
        string cleaned = new string(name.Select(c => Array.IndexOf(invalid, c) >= 0 ? '-' : c).ToArray()).Trim().TrimEnd('.', ' ');
        string stem = cleaned.Split('.')[0].ToUpperInvariant();
        bool reserved = stem is "CON" or "PRN" or "AUX" or "NUL"
                        || (stem.Length == 4 && (stem.StartsWith("COM", StringComparison.Ordinal) || stem.StartsWith("LPT", StringComparison.Ordinal)) && char.IsDigit(stem[3]));
        return reserved ? cleaned + "_" : cleaned;
    }
}
