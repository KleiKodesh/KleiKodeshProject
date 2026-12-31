#nullable enable
using System;
using System.Threading.Tasks;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>What the file explorer page asks, the same in the app and in dev's service. Never on the caller's thread, and with a
/// time limit: a drive or a shell extension that does not answer fails that one question only.</summary>
public static class ExplorerOperations
{
    private const int DiskLimitMs = 10_000, IconLimitMs = 3_000;
    private static readonly ShellStaThread Places = new("explorer-places"), Icons = new("explorer-icons");

    public static async Task<ExplorerListing> List(string folder)
    {
        var work = Task.Run(() => ExplorerFolderListing.List(folder));
        return await Task.WhenAny(work, Task.Delay(DiskLimitMs)).ConfigureAwait(false) == work ? await work.ConfigureAwait(false) : new ExplorerListing { Error = "unavailable" };
    }

    public static async Task<string> Nearest(string path)
    {
        var work = Task.Run(() => ExplorerFolderListing.NearestExisting(path));
        return await Task.WhenAny(work, Task.Delay(DiskLimitMs)).ConfigureAwait(false) == work ? await work.ConfigureAwait(false) : "";
    }

    public static Task<List<ExplorerPlace>> ListPlaces() => Places.Run(ExplorerPlaces.List, DiskLimitMs);

    /// <summary>The icon as base64 PNG. Null when Windows gives none or does not answer in time, and for a file type this app is the
    /// default program of: every such file would show the app's logo, so the page keeps its own icon for the type.</summary>
    public static async Task<(string Key, string? Png)> Icon(string path, bool isFolder, int pixels)
    {
        pixels = Math.Max(16, Math.Min(256, pixels));
        try
        {
            return await Icons.Run(() =>
            {
                var png = !isFolder && ShellFileInfo.OpensInOurApp(System.IO.Path.GetExtension(path)) ? null : ShellFileIcons.Png(path, pixels);
                return (ShellFileIcons.KeyOf(path, isFolder), png == null ? null : Convert.ToBase64String(png));
            }, IconLimitMs).ConfigureAwait(false);
        }
        catch (TimeoutException) { return ("", null); }
    }
}
