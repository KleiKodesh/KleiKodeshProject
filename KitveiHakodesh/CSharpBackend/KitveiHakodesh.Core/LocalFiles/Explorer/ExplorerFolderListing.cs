#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

public sealed class ExplorerEntry
{
    public string Name { get; set; } = "";
    public bool IsFolder { get; set; }
    public long Size { get; set; }
    /// <summary>Last modified, Unix milliseconds.</summary>
    public long ModifiedMs { get; set; }
    public long CreatedMs { get; set; }
    public string TypeName { get; set; } = "";
}

/// <summary>What became of one name in a folder.</summary>
public sealed class ExplorerChanged
{
    public string Name { get; set; } = "";
    /// <summary>The item as it is now; null: it is not shown (gone, hidden, or <see cref="IsOther"/>).</summary>
    public ExplorerEntry? Entry { get; set; }
    /// <summary>A file the app cannot open: counted, not listed.</summary>
    public bool IsOther { get; set; }
    /// <summary>It came, went or was renamed; false: only what is in it changed.</summary>
    public bool CameOrWent { get; set; }
}

public sealed class ExplorerListing
{
    public List<ExplorerEntry> Entries { get; set; } = new();
    /// <summary>"notFound", "noAccess", "unavailable" (the drive does not answer), or null.</summary>
    public string? Error { get; set; }
}

/// <summary>
/// One folder for the file explorer page: its subfolders, then the files the app can open, in Explorer's order. Names on disk as they
/// are (the personal area's LocalFolderListing shows Torat Emet titles). One level only: a subfolder is read when it opens.
/// </summary>
public static unsafe class ExplorerFolderListing
{
    [DllImport("shlwapi.dll")] private static extern int StrCmpLogicalW(char* a, char* b);

    private static readonly Lazy<HashSet<string>> LeftOut = new(FindLeftOut);

    public static ExplorerListing List(string folder)
    {
        var result = new ExplorerListing();
        try
        {
            var directory = new DirectoryInfo(folder);
            if (!directory.Exists)
            {
                result.Error = directory.Root.Exists ? "notFound" : "unavailable";
                return result;
            }
            foreach (var entry in directory.EnumerateFileSystemInfos())
            {
                if (Shown(entry, out _) is { } shown) result.Entries.Add(shown);
            }
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException) { result.Error = "noAccess"; }
        catch (DirectoryNotFoundException) { result.Error = "notFound"; }
        catch (IOException) { result.Error = "unavailable"; }
        catch (ArgumentException) { result.Error = "notFound"; }       // not a path at all
        catch (NotSupportedException) { result.Error = "notFound"; }
        result.Entries.Sort((a, b) => a.IsFolder != b.IsFolder ? (a.IsFolder ? -1 : 1) : Compare(a.Name, b.Name));
        return result;
    }

    /// <summary>The entry as the page shows it, or null when it does not.</summary>
    private static ExplorerEntry? Shown(FileSystemInfo entry, out bool isOther)
    {
        isOther = false;
        if ((entry.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0) return null;
        if (entry is FileInfo file)
        {
            if (!Opens(file)) { isOther = true; return null; }
            return new ExplorerEntry { Name = file.Name, Size = file.Length, ModifiedMs = Ms(file.LastWriteTimeUtc), CreatedMs = Ms(file.CreationTimeUtc), TypeName = ShellFileInfo.TypeName(file.Extension, false) };
        }
        return IsLeftOut(entry.FullName) ? null : new ExplorerEntry { Name = entry.Name, IsFolder = true, ModifiedMs = Ms(entry.LastWriteTimeUtc), CreatedMs = Ms(entry.CreationTimeUtc), TypeName = ShellFileInfo.TypeName("", true) };
    }

    /// <summary>These names in the folder as they are now: only they are read.</summary>
    public static List<ExplorerChanged> Now(string folder, IEnumerable<KeyValuePair<string, bool>> names)
    {
        var now = new List<ExplorerChanged>();
        foreach (var (name, cameOrWent) in names.Select(n => (n.Key, n.Value)))
        {
            var changed = new ExplorerChanged { Name = name, CameOrWent = cameOrWent };
            try
            {
                string path = Path.Combine(folder, name);
                FileSystemInfo entry = Directory.Exists(path) ? new DirectoryInfo(path) : new FileInfo(path);
                // A path from the file index is in small letters: the name is asked as it is on the disk.
                if (entry.Exists && Path.IsPathRooted(name) && Path.GetDirectoryName(path) is { } parent)
                    entry = new DirectoryInfo(parent).EnumerateFileSystemInfos(entry.Name).FirstOrDefault(e => e.Name.Equals(entry.Name, StringComparison.OrdinalIgnoreCase)) ?? entry;
                if (entry.Exists) { changed.Entry = Shown(entry, out bool isOther); changed.IsOther = isOther; }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) { }   // gone, or going, while it is read; or no name at all (net48 throws)
            now.Add(changed);
        }
        return now;
    }

    private static long Ms(DateTime utc) => new DateTimeOffset(utc).ToUnixTimeMilliseconds();

    /// <summary>An .xml is told apart by reading it - not one that is only in the cloud: reading would download it.</summary>
    private static bool Opens(FileInfo file)
    {
        const FileAttributes OnlyInCloud = FileAttributes.Offline | (FileAttributes)0x00400000 | (FileAttributes)0x00040000;
        if ((file.Attributes & OnlyInCloud) != 0 && file.Extension.Equals(".xml", StringComparison.OrdinalIgnoreCase)) return false;
        return LocalFileOpenRules.IsSupported(file.FullName, out _);
    }

    /// <summary>Explorer's own order: "2" before "10".</summary>
    private static int Compare(string a, string b)
    {
        fixed (char* x = a) fixed (char* y = b)
        {
            int order = StrCmpLogicalW(x, y);
            return order != 0 ? order : string.CompareOrdinal(a, b);
        }
    }

    /// <summary>A folder of Windows, of programs, or for pictures, music, videos and the like (user, 2026-12-30: the page is for documents).
    /// By its place, not by its name: a user's own folder called "Music" is shown.</summary>
    public static bool IsLeftOut(string fullPath) => LeftOut.Value.Contains(fullPath.TrimEnd('\\', '/'));

    private static HashSet<string> FindLeftOut()
    {
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void Add(string? path) { if (!string.IsNullOrEmpty(path)) folders.Add(path!.TrimEnd('\\', '/')); }
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        Add(windows);
        Add(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
        Add(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86));
        Add(Environment.GetEnvironmentVariable("ProgramW6432"));   // a 32-bit Word is told the x86 folder for both
        Add(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData));
        Add(Path.GetDirectoryName(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)));
        // The media folders wherever the user moved them (OneDrive too), and the ones Windows keeps in every profile.
        foreach (var media in new[]
        {
            Environment.SpecialFolder.MyPictures, Environment.SpecialFolder.MyMusic, Environment.SpecialFolder.MyVideos, Environment.SpecialFolder.Favorites,
            Environment.SpecialFolder.CommonPictures, Environment.SpecialFolder.CommonMusic, Environment.SpecialFolder.CommonVideos,
        }) Add(Environment.GetFolderPath(media));
        string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (profile.Length > 0)
            foreach (string name in new[] { "Pictures", "Music", "Videos", "Saved Games", "3D Objects", "Contacts", "Searches", "Links" }) Add(Path.Combine(profile, name));
        string? drive = Path.GetPathRoot(windows);
        if (!string.IsNullOrEmpty(drive)) foreach (string name in new[] { "Recovery", "PerfLogs", "Windows.old", "$WINDOWS.~BT", "$Windows.~WS" }) Add(Path.Combine(drive, name));
        return folders;
    }

    /// <summary>The folder itself, or its nearest parent that exists; "" (This PC) when even its drive is gone.</summary>
    public static string NearestExisting(string path)
    {
        try
        {
            for (string? at = path; !string.IsNullOrEmpty(at); at = Path.GetDirectoryName(at)) if (Directory.Exists(at)) return at!;
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or IOException) { }
        return "";
    }
}
