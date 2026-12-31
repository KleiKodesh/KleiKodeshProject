#nullable enable
using System.Collections.Generic;
using System.IO;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

public sealed class ExplorerPlace
{
    public string Path { get; set; } = "";
    public string Name { get; set; } = "";
}

/// <summary>What is in This PC: the drives. On a <see cref="ShellStaThread"/>.</summary>
public static class ExplorerPlaces
{
    public static List<ExplorerPlace> List()
    {
        var places = new List<ExplorerPlace>();
        foreach (var drive in DriveInfo.GetDrives())
        {
            string letter = drive.Name.TrimEnd('\\');
            // A network drive is not asked for its name: one that is off would hold everything up.
            string name = drive.DriveType == DriveType.Network ? "" : ShellFileInfo.DisplayName(drive.Name);
            places.Add(new ExplorerPlace { Path = drive.Name, Name = name.Length > 0 ? name : letter });
        }
        return places;
    }
}
