#nullable enable
using System;
using System.Collections.Generic;
using System.IO;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// One level of a folder on disk, for UserSpace's tree: its subfolders and the files
/// the app can open (<see cref="LocalFileOpenRules.IsSupported"/>). One level only - the tree
/// asks again when the user unfolds a subfolder, so a huge drive costs nothing until opened.
/// </summary>
public static class LocalFolderListing
{
    public sealed class Listing
    {
        public List<string> Folders { get; } = new();
        public List<string> Files { get; } = new();
        /// <summary>Hebrew names parallel to <see cref="Folders"/> / <see cref="Files"/> ("" = show the name itself): Torat Emet folders under an install's Books folder.</summary>
        public List<string> FolderTitles { get; } = new();
        public List<string> FileTitles { get; } = new();
        /// <summary>Set when the folder itself could not be read (missing, no access).</summary>
        public string? Error { get; set; }
    }

    /// <summary>Torat Emet program folders that are not books (tools, groups, notebooks, its own "my books"), by their Hebrew
    /// name (ToratEmetNames, known only under an install's Books folder): never listed.</summary>
    private static readonly HashSet<string> HiddenToratEmetFolders = new(StringComparer.Ordinal)
    {
        "עזרים שונים", "קבוצות", "פנקסי ההערות שלי", "הספרים שלי",
    };

    public static Listing List(string folder)
    {
        var result = new Listing();
        try
        {
            var dir = new DirectoryInfo(folder);
            if (!dir.Exists)
            {
                result.Error = "notFound";
                return result;
            }
            foreach (var entry in dir.EnumerateFileSystemInfos())
            {
                // Hidden and system entries ($Recycle.Bin, desktop.ini...) are not the user's books.
                if ((entry.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                if (entry is DirectoryInfo) result.Folders.Add(entry.Name);
                else if (LocalFileOpenRules.IsSupported(entry.FullName, out _)) result.Files.Add(entry.Name);   // full path: .xml is told apart by content
            }
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or System.Security.SecurityException)
        {
            result.Error = ex.Message;
        }
        FillTitlesAndSort(folder, result.Folders, result.FolderTitles, isFolder: true);
        for (int i = result.Folders.Count - 1; i >= 0; i--)
            if (HiddenToratEmetFolders.Contains(result.FolderTitles[i])) { result.Folders.RemoveAt(i); result.FolderTitles.RemoveAt(i); }
        FillTitlesAndSort(folder, result.Files, result.FileTitles, isFolder: false);
        return result;
    }

    /// <summary>
    /// Names the Hebrew title of each entry (ToratEmetNames) and orders by the REAL on-disk name, exactly as before the titles
    /// existed: the shown title is display only and never influences the order. <paramref name="names"/> and
    /// <paramref name="titles"/> stay parallel.
    /// </summary>
    internal static void FillTitlesAndSort(string folder, List<string> names, List<string> titles, bool isFolder)
    {
        var entries = new List<(string Name, string Title)>(names.Count);
        foreach (var name in names)
            entries.Add((name, ToratEmet.ToratEmetNames.Title(Path.Combine(folder, name), isFolder) ?? ""));
        entries.Sort((x, y) => StringComparer.CurrentCultureIgnoreCase.Compare(x.Name, y.Name));
        names.Clear(); titles.Clear();
        foreach (var (name, title) in entries) { names.Add(name); titles.Add(title); }
    }
}
