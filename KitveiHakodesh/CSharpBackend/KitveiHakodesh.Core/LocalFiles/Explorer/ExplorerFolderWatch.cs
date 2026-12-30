#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>Tells the page that the open folder changed. The page asks and the answer waits for a change; the watching goes on between
/// two questions, so nothing is missed. A folder nobody asks about is let go.</summary>
public static class ExplorerFolderWatch
{
    private const int WaitMs = 20_000, SettleMs = 250, KeepMs = 60_000;

    private sealed class Watched
    {
        public FileSystemWatcher? Watcher;
        public int Version = 1;
        public DateTime Asked;
        public TaskCompletionSource<bool> Changed = New();
        public static TaskCompletionSource<bool> New() => new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private static readonly Dictionary<string, Watched> Folders = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The folder's version: at once when it is not <paramref name="known"/> (0 = the first question), else after a change or 20 seconds.</summary>
    public static async Task<int> Next(string folder, int known)
    {
        Watched watched;
        Task change;
        lock (Folders)
        {
            foreach (var old in new List<string>(Folders.Keys))
                if (!old.Equals(folder, StringComparison.OrdinalIgnoreCase) && (DateTime.UtcNow - Folders[old].Asked).TotalMilliseconds > KeepMs) { Folders[old].Watcher?.Dispose(); Folders.Remove(old); }
            if (!Folders.TryGetValue(folder, out watched!)) Folders[folder] = watched = Start(folder);
            watched.Asked = DateTime.UtcNow;
            if (watched.Version != known) return watched.Version;
            change = watched.Changed.Task;
        }
        if (await Task.WhenAny(change, Task.Delay(WaitMs)).ConfigureAwait(false) == change) await Task.Delay(SettleMs).ConfigureAwait(false);   // a copy of many files: once
        lock (Folders) { watched.Asked = DateTime.UtcNow; return watched.Version; }
    }

    private static Watched Start(string folder)
    {
        var watched = new Watched();
        void Bump()
        {
            lock (Folders) { watched.Version++; watched.Changed.TrySetResult(true); watched.Changed = Watched.New(); }
        }
        try
        {
            var watcher = new FileSystemWatcher(folder) { NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size };
            watcher.Created += (_, _) => Bump();
            watcher.Deleted += (_, _) => Bump();
            watcher.Renamed += (_, _) => Bump();
            watcher.Changed += (_, _) => Bump();
            watcher.Error += (_, _) => Bump();
            watcher.EnableRaisingEvents = true;
            watched.Watcher = watcher;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException) { }   // a drive that cannot tell: refreshed by hand
        return watched;
    }
}
