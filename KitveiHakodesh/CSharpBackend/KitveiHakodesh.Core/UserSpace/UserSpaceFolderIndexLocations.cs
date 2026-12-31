using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// Where the folder indexes are kept: two places the user chooses, one for the HebrewBooks folder's index
/// (<see cref="HebrewBooks"/>) and one for every other folder index (<see cref="UserSpace"/>). No choice = beside the app
/// (<see cref="DefaultRoot"/>, where every index lived before).
///
/// The choice is kept in the registry (HKCU\Software\VB and VBA Program Settings\KitveiHakodesh\&lt;section&gt;, value "Folder"),
/// like the library index's (<see cref="SeforimDbFtsIndexFolder"/>), so the uninstaller reads it and asks whether to delete the
/// indexes there. A chosen folder holds a subfolder of a fixed name, so nothing else in it is ever touched. Section and
/// subfolder names are the installer's too (Build/installer-rs, install/state.rs): change them together.
/// </summary>
public static class UserSpaceFolderIndexLocations
{
    public const string UserSpace = "userSpace";
    public const string HebrewBooks = "hebrewBooks";

    private const string RegistryApp = "KitveiHakodesh";
    private const string RegistryValueName = "Folder";

    /// <summary>Suffix of the temporary sibling a move to another drive copies into before it is renamed into place.</summary>
    public const string MovingSuffix = ".moving";

    /// <summary>Beside the app: the place of every index with no chosen folder.</summary>
    public static string DefaultRoot => UserSpaceFolderIndexPaths.IndexesRoot;

    public static bool IsKnown(string? location) => location is UserSpace or HebrewBooks;

    private static string Section(string location) => location == HebrewBooks ? "HebrewBooksIndex" : "UserSpaceIndex";

    /// <summary>The subfolder made inside a chosen folder.</summary>
    public static string SubfolderName(string location) => location == HebrewBooks ? "HebrewBooksIndexes" : "UserSpaceIndexes";

    /// <summary>The chosen folder as stored; null when none was chosen (beside the app).</summary>
    public static string? SavedFolder(string location)
    {
        if (UserSpaceFolderIndexPaths.TestIndexesRoot is not null) return null;   // selftests: everything in their folder
        string value = AppSettingsRegistry.Get(RegistryApp, Section(location), RegistryValueName, "");
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    /// <summary>The directory the location's index directories are in.</summary>
    public static string Root(string location) =>
        SavedFolder(location) is { } saved ? Path.Combine(saved, SubfolderName(location)) : DefaultRoot;

    /// <summary>Every directory that may hold index directories: beside the app, both chosen ones, and the ones chosen before
    /// that still hold an index a move could not take along.</summary>
    public static IReadOnlyList<string> AllRoots()
    {
        var roots = new List<string> { DefaultRoot };
        foreach (string location in new[] { UserSpace, HebrewBooks })
            foreach (string root in PreviousFolders(location).Select(f => Path.Combine(f, SubfolderName(location))).Prepend(Root(location)))
                if (!roots.Any(r => SamePath(r, root))) roots.Add(root);
        return roots;
    }

    // ── folders chosen before: an index that could not be moved out of one is still opened from it ──
    private const string PreviousValueName = "Previous";

    private static List<string> PreviousFolders(string location)
    {
        if (UserSpaceFolderIndexPaths.TestIndexesRoot is not null) return [];
        return AppSettingsRegistry.Get(RegistryApp, Section(location), PreviousValueName, "")
            .Split('|', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
    }

    private static void SavePrevious(string location, IEnumerable<string> folders) =>
        AppSettingsRegistry.Set(RegistryApp, Section(location), PreviousValueName, string.Join("|", folders));

    /// <summary>Saves the choice (null or "" = beside the app). The caller moves the indexes; the folder chosen until now is kept
    /// in the list of earlier ones until nothing is left in it (<see cref="ForgetEmptyPreviousFolders"/>).</summary>
    public static void Save(string location, string? folder)
    {
        string? old = SavedFolder(location);
        AppSettingsRegistry.Set(RegistryApp, Section(location), RegistryValueName, folder ?? "");
        List<string> previous = PreviousFolders(location);
        if (old is not null && !SamePath(old, folder ?? "") && !previous.Any(p => SamePath(p, old))) previous.Add(old);
        previous.RemoveAll(p => folder is { Length: > 0 } && SamePath(p, folder));
        SavePrevious(location, previous);
    }

    /// <summary>Drops the earlier folders whose index subfolder holds no index any more (a drive not connected now is kept).</summary>
    public static void ForgetEmptyPreviousFolders()
    {
        foreach (string location in new[] { UserSpace, HebrewBooks })
        {
            List<string> previous = PreviousFolders(location);
            int count = previous.Count;
            previous.RemoveAll(folder =>
            {
                try
                {
                    if (Path.GetPathRoot(folder) is not { Length: > 0 } drive || !Directory.Exists(drive)) return false;
                    string root = Path.Combine(folder, SubfolderName(location));
                    if (!Directory.Exists(root)) return true;
                    if (Directory.EnumerateFileSystemEntries(root).Any()) return false;
                    Directory.Delete(root);
                    return true;
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
            });
            if (previous.Count != count) SavePrevious(location, previous);
        }
    }

    /// <summary>The location an index belongs to: the one it was added for, else (an index added before locations existed)
    /// HebrewBooks when it indexes the HebrewBooks folder.</summary>
    internal static string Of(UserSpaceFolderIndexMeta meta)
    {
        if (IsKnown(meta.Location)) return meta.Location;
        string hebrewBooksFolder = AppSettingsRegistry.GetHebrewBooksLocalFolder();
        return hebrewBooksFolder.Length > 0 && SamePath(hebrewBooksFolder, meta.LastMountPath.Length > 0 ? meta.LastMountPath : meta.Folder)
            ? HebrewBooks : UserSpace;
    }

    public static bool SamePath(string a, string b)
    {
        try
        {
            return string.Equals(Path.GetFullPath(a).TrimEnd('\\', '/'), Path.GetFullPath(b).TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception e) when (e is ArgumentException or NotSupportedException or PathTooLongException)
        {
            return false;
        }
    }

    /// <summary>Moves one index directory to <paramref name="to"/> (absent): a rename on the same drive; else a copy into
    /// "&lt;to&gt;.moving", renamed into place, then the original deleted - an interrupted copy never looks like an index, and the
    /// original goes only once the copy is complete. Throws when it could not move (the original is then untouched).</summary>
    internal static void MoveDirectory(string from, string to)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(to))!);
        if (Directory.Exists(to)) Directory.Delete(to, recursive: true);   // a leftover of an earlier failed move
        bool sameDrive = string.Equals(Path.GetPathRoot(Path.GetFullPath(from)), Path.GetPathRoot(Path.GetFullPath(to)), StringComparison.OrdinalIgnoreCase);
        if (sameDrive)
        {
            Directory.Move(from, to);
            return;
        }
        string temp = to.TrimEnd('\\', '/') + MovingSuffix;
        try
        {
            if (Directory.Exists(temp)) Directory.Delete(temp, recursive: true);
            CopyDirectory(from, temp);
            Directory.Move(temp, to);
        }
        catch
        {
            try { if (Directory.Exists(temp)) Directory.Delete(temp, recursive: true); }
            catch (Exception cleanup) { HandledErrorLog.Report($"Folder index: could not remove the partial copy {temp}", cleanup); }
            throw;
        }
        try { Directory.Delete(from, recursive: true); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            HandledErrorLog.Report($"Folder index: moved to {to}, but the old copy {from} could not be deleted", e);
        }
    }

    internal static void CopyDirectory(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (string file in Directory.EnumerateFiles(from)) File.Copy(file, Path.Combine(to, Path.GetFileName(file)));
        foreach (string dir in Directory.EnumerateDirectories(from)) CopyDirectory(dir, Path.Combine(to, Path.GetFileName(dir)));
    }
}
