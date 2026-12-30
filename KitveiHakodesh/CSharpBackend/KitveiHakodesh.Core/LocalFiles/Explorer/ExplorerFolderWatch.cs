#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>Tells the page that the open folder changed. The page asks and the answer waits for a change; the watching goes on for a moment
/// between two questions, so nothing is missed. A folder nobody asks about is let go: while it is watched, Windows can neither rename or
/// delete a folder above it nor eject its drive.</summary>
public static class ExplorerFolderWatch
{
    private const int WaitMs = 20_000, SettleMs = 250, KeepMs = 3_000;

    private sealed class Watched
    {
        public FileSystemWatcher? Watcher;
        public int Version, Waiting;
        public DateTime Asked;
        public TaskCompletionSource<bool> Changed = New();
        public static TaskCompletionSource<bool> New() => new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Bump() { Version = ++_lastVersion; Changed.TrySetResult(true); Changed = New(); }
    }

    private static readonly Dictionary<string, Watched> Folders = new(StringComparer.OrdinalIgnoreCase);
    private static int _lastVersion;   // one count for all: a folder watched anew never repeats a version the page knows

    /// <summary>The folder's version: at once when it is not <paramref name="known"/> (0 = the first question), else after a change or 20 seconds.
    /// Never on the caller's thread: a network folder that is off can hold up its opening.</summary>
    public static Task<int> Next(string folder, int known) => Task.Run(() => Wait(folder, known));

    private static async Task<int> Wait(string folder, int known)
    {
        Watched? watched;
        lock (Folders) Folders.TryGetValue(folder, out watched);
        if (watched == null)
        {
            var started = Start(folder);
            lock (Folders)
            {
                if (Folders.TryGetValue(folder, out watched)) started.Watcher?.Dispose();
                else Folders[folder] = watched = started;
            }
        }
        Task change;
        lock (Folders) { watched.Waiting++; change = watched.Version == known ? watched.Changed.Task : Task.CompletedTask; }
        try
        {
            if (!change.IsCompleted && await Task.WhenAny(change, Task.Delay(WaitMs)).ConfigureAwait(false) == change) await Task.Delay(SettleMs).ConfigureAwait(false);   // a copy of many files: once
            lock (Folders) return watched.Version;
        }
        finally
        {
            lock (Folders) { watched.Waiting--; watched.Asked = DateTime.UtcNow; }
            _ = LetGoLater(folder, watched);
        }
    }

    private static async Task LetGoLater(string folder, Watched watched)
    {
        await Task.Delay(KeepMs + 100).ConfigureAwait(false);
        lock (Folders)
        {
            if (watched.Waiting > 0 || (DateTime.UtcNow - watched.Asked).TotalMilliseconds < KeepMs || !Folders.TryGetValue(folder, out var now) || now != watched) return;
            Folders.Remove(folder);
        }
        watched.Watcher?.Dispose();
    }

    /// <summary>Before something is done to these: they, and what is in them, are no longer watched. Who asked is told, and asks again.</summary>
    public static void Release(IEnumerable<string> paths)
    {
        var released = new List<Watched>();
        lock (Folders)
        {
            foreach (string path in paths)
            {
                string inside = path.TrimEnd('\\') + "\\";
                foreach (string folder in new List<string>(Folders.Keys))
                    if ((folder.TrimEnd('\\') + "\\").StartsWith(inside, StringComparison.OrdinalIgnoreCase)) { released.Add(Folders[folder]); Folders[folder].Bump(); Folders.Remove(folder); }
            }
        }
        foreach (var watched in released) watched.Watcher?.Dispose();
    }

    private static Watched Start(string folder)
    {
        var watched = new Watched();
        void Bump() { lock (Folders) watched.Bump(); }
        lock (Folders) watched.Version = ++_lastVersion;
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
