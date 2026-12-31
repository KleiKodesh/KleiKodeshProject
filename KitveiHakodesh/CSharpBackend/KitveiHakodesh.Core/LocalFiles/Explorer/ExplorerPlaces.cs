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
    /// <summary>"quick" or "drive".</summary>
    public string Kind { get; set; } = "";
}

/// <summary>The top of the side tree: Explorer's own quick access folders, and the drives. On a <see cref="ShellStaThread"/>.</summary>
public static unsafe class ExplorerPlaces
{
    [DllImport("shell32.dll")] private static extern int SHCreateItemFromParsingName(char* name, nint bindContext, Guid* iid, nint* result);
    [DllImport("ole32.dll")] private static extern void CoTaskMemFree(nint pointer);

    private const string QuickAccess = "shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}";
    private const uint NormalName = 0, FileSystemPath = 0x80058000;
    private const uint IsFolder = 0x20000000, IsStream = 0x00400000;   // both: a .zip

    private static nint Vtbl(nint obj, int slot) => (*(nint**)obj)[slot];
    private static void Release(nint obj) { if (obj != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Vtbl(obj, 2))(obj); }

    public static List<ExplorerPlace> List()
    {
        var places = Quick();
        if (places.Count == 0)
        {
            string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            foreach (string path in new[] { Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), System.IO.Path.Combine(profile, "Downloads") })
                if (Directory.Exists(path)) places.Add(new ExplorerPlace { Path = path, Name = Named(path, System.IO.Path.GetFileName(path)), Kind = "quick" });
        }
        foreach (var drive in DriveInfo.GetDrives())
        {
            string letter = drive.Name.TrimEnd('\\');
            // A network drive is not asked for its name: one that is off would hold everything up.
            places.Add(new ExplorerPlace { Path = drive.Name, Name = drive.DriveType == DriveType.Network ? letter : Named(drive.Name, letter), Kind = "drive" });
        }
        return places;
    }

    private static string Named(string path, string otherwise) { string name = ShellFileInfo.DisplayName(path); return name.Length > 0 ? name : otherwise; }

    private static List<ExplorerPlace> Quick()
    {
        var found = new List<ExplorerPlace>();
        Guid itemIid = new("43826d1e-e718-42ee-bc55-a1e261c37bfe"), enumHandler = new("94f60519-2850-4924-aa5a-d15e84868039"), enumIid = new("70629033-e363-4a28-a567-0db78006e6d7");
        nint home = 0, items = 0;
        try
        {
            fixed (char* name = QuickAccess) if (SHCreateItemFromParsingName(name, 0, &itemIid, &home) < 0) return found;
            if (((delegate* unmanaged[Stdcall]<nint, nint, Guid*, Guid*, nint*, int>)Vtbl(home, 3))(home, 0, &enumHandler, &enumIid, &items) < 0) return found;
            while (true)
            {
                nint item = 0; uint got = 0;
                if (((delegate* unmanaged[Stdcall]<nint, uint, nint*, uint*, int>)Vtbl(items, 3))(items, 1, &item, &got) != 0 || got == 0) break;
                try
                {
                    uint attributes = 0;
                    ((delegate* unmanaged[Stdcall]<nint, uint, uint*, int>)Vtbl(item, 6))(item, IsFolder | IsStream, &attributes);
                    if ((attributes & (IsFolder | IsStream)) != IsFolder) continue;   // Quick access lists recent files too
                    string path = NameOf(item, FileSystemPath);
                    if (path.Length > 0 && !ExplorerFolderListing.IsLeftOut(path)) found.Add(new ExplorerPlace { Path = path, Name = NameOf(item, NormalName), Kind = "quick" });
                }
                finally { Release(item); }
            }
        }
        finally { Release(items); Release(home); }
        return found;
    }

    private static string NameOf(nint item, uint kind)
    {
        nint text = 0;
        if (((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Vtbl(item, 5))(item, kind, &text) < 0 || text == 0) return "";
        try { return new string((char*)text); } finally { CoTaskMemFree(text); }
    }
}
