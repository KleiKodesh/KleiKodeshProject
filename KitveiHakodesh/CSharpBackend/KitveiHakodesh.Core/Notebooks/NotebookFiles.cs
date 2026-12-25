using FastDocView.Docx;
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

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebooksMoveArgs
{
    public string From { get; set; } = "";
    public string To { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebooksMoveResult
{
    public int Moved { get; set; }
    /// <summary>Already in the new folder, or could not be moved (open in Word, no access): left in the old folder.</summary>
    public int Skipped { get; set; }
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
        // a notebook missing because a save was cut short comes back first, and one that a save of another window is just swapping is
        // waited for: an empty one made in its place would keep it away for good
        return DocxSetAside.InPlace(path, () =>
        {
            if (args.Create && !File.Exists(path))
            {
                Directory.CreateDirectory(directory);
                NotebookTemplate.Write(path);
            }
            return new NotebookFileResult { Path = path, Exists = File.Exists(path) };
        });
    }

    /// <summary>
    /// notebooksMoveTo: the user changed the notebooks folder and chose to take the notebooks along. Every .docx under
    /// <c>From</c> moves to the same place under <c>To</c>; one already there, or open elsewhere, stays where it was
    /// (counted in <c>Skipped</c>). Folders left empty are removed. Other files in the old folder are not touched.
    /// </summary>
    public static NotebooksMoveResult MoveTo(NotebooksMoveArgs args)
    {
        string from = CheckedFolder(args.From), to = CheckedFolder(args.To);
        var result = new NotebooksMoveResult();
        if (!Directory.Exists(from) || string.Equals(from.TrimEnd('\\'), to.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) return result;
        if (to.StartsWith(from.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("The new notebooks folder is inside the old one.", nameof(args));
        foreach (string file in Directory.EnumerateFiles(from, "*.docx", SearchOption.AllDirectories))
        {
            if (DocxSetAside.IsKept(file)) continue;      // goes with its notebook, or stays with it, below
            string target = Path.Combine(to, Path.GetRelativePath(from, file));
            try
            {
                if (File.Exists(target)) { result.Skipped++; continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                DocxSetAside.InPlace(file, () => { File.Move(file, target); return true; });      // not between the two moves of a save
                result.Moved++;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                Console.Error.WriteLine($"[Notebooks] move failed: {file} -> {target}: {e}");
                result.Skipped++;
            }
        }
        // a notebook missing because a save was cut short: what stands for it goes along, and is put back at its next opening there
        foreach (string left in DocxSetAside.MoveAll(from, to))
        {
            Console.Error.WriteLine($"[Notebooks] move failed: {left}");
            result.Skipped++;
        }
        foreach (string dir in Directory.EnumerateDirectories(from, "*", SearchOption.AllDirectories).OrderByDescending(d => d.Length))
            try { if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Console.Error.WriteLine($"[Notebooks] empty folder left: {dir}: {e.Message}"); }
        return result;
    }

    private static string CheckedFolder(string? folder)
    {
        folder = (folder ?? "").Trim();
        if (!Path.IsPathFullyQualified(folder) || folder.StartsWith(@"\\", StringComparison.Ordinal))
            throw new ArgumentException("The notebooks folder must be a local absolute path.", nameof(folder));
        return Path.GetFullPath(folder);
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
