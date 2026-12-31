#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

public sealed class ExplorerPlace
{
    public string Path { get; set; } = "";
    public string Name { get; set; } = "";
    /// <summary>"folder" or "drive".</summary>
    public string Kind { get; set; } = "";
}

/// <summary>The user's Desktop, Downloads and Documents (wherever they were moved to), and the drives. On a <see cref="ShellStaThread"/>.</summary>
public static unsafe class ExplorerPlaces
{
    [DllImport("shell32.dll")] private static extern int SHGetKnownFolderPath(Guid* folder, uint flags, nint user, nint* path);
    [DllImport("ole32.dll")] private static extern void CoTaskMemFree(nint pointer);
    private static readonly Guid Downloads = new("374de290-123f-4565-9164-39c4925e467b");

    public static List<ExplorerPlace> List()
    {
        var places = new List<ExplorerPlace>();
        foreach (string path in new[] { Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), DownloadsPath(), Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments) })
        {
            if (path.Length == 0) continue;
            string shown = ShellFileInfo.DisplayName(path);
            // No name: it is not there.
            if (shown.Length > 0) places.Add(new ExplorerPlace { Path = path, Name = shown, Kind = "folder" });
        }
        foreach (var drive in DriveInfo.GetDrives())
        {
            // A card reader with no card in it: Explorer leaves it out too.
            if (drive.DriveType == DriveType.Removable && !drive.IsReady) continue;
            string letter = drive.Name.TrimEnd('\\');
            // A network drive is not asked for its name: one that is off would hold everything up.
            string name = drive.DriveType == DriveType.Network ? "" : ShellFileInfo.DisplayName(drive.Name);
            places.Add(new ExplorerPlace { Path = drive.Name, Name = name.Length > 0 ? name : letter, Kind = "drive" });
        }
        return places;
    }

    private static string DownloadsPath()
    {
        Guid folder = Downloads;
        nint path = 0;
        try { return SHGetKnownFolderPath(&folder, 0, 0, &path) >= 0 && path != 0 ? new string((char*)path) : ""; }
        finally { CoTaskMemFree(path); }
    }
}
