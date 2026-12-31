#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

public sealed class ExplorerFolderChange
{
    public int Version;
    /// <summary>What changed is not known: read the folder.</summary>
    public bool IsWhole;
    public List<ExplorerChanged> Names = new();
}

/// <summary>Tells the page that the open folder changed, and which names in it. The page asks and the answer waits for a change; the watching goes on for a moment
/// between two questions, so nothing is missed. A folder nobody asks about is let go: while it is watched, Windows can neither rename or
/// delete a folder above it nor eject its drive.</summary>
public static class ExplorerFolderWatch
{
    /// <summary>More names than this at once: the folder is read whole.</summary>
    private const int NamesKept = 200;
    private const int WaitMs = 20_000, SettleMs = 250, KeepMs = 3_000, RemovalMs = 10_000;

    private sealed class Watched
    {
        public FileSystemWatcher? Watcher;
        /// <summary>Told before the folder's drive is removed.</summary>
        public IDisposable? Removal;
        public void Stop() { Watcher?.Dispose(); Removal?.Dispose(); }
        public int Version, Waiting;
        /// <summary>For a page that knows an older version than this, which names changed is not known.</summary>
        public int KnownSince;
        public readonly Dictionary<string, (int Version, bool CameOrWent)> Names = new(StringComparer.OrdinalIgnoreCase);
        public DateTime Asked;
        public TaskCompletionSource<bool> Changed = New();
        public static TaskCompletionSource<bool> New() => new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Bump(string? name, bool cameOrWent)
        {
            Bump();
            if (string.IsNullOrEmpty(name) || Names.Count >= NamesKept && !Names.ContainsKey(name!)) { Names.Clear(); KnownSince = Version; }
            else Names[name!] = (Version, cameOrWent || Names.TryGetValue(name!, out var before) && before.CameOrWent);
        }
        public void Bump() { Version = ++_lastVersion; Changed.TrySetResult(true); Changed = New(); }
    }

    private static readonly Dictionary<string, Watched> Folders = new(StringComparer.OrdinalIgnoreCase);
    private static int _lastVersion;   // one count for all: a folder watched anew never repeats a version the page knows

    /// <summary>The folder's version: at once when it is not <paramref name="known"/> (0 = the first question), else after a change or 20 seconds.
    /// Never on the caller's thread: a network folder that is off can hold up its opening.</summary>
    public static Task<ExplorerFolderChange> Next(string folder, int known) => Task.Run(() => Wait(folder, known, watched =>
    {
        var answer = new ExplorerFolderChange();
        var names = new List<KeyValuePair<string, bool>>();
        lock (Folders)
        {
            answer.Version = watched.Version;
            answer.IsWhole = known < watched.KnownSince;
            if (!answer.IsWhole) foreach (var name in watched.Names) if (name.Value.Version > known) names.Add(new(name.Key, name.Value.CameOrWent));
        }
        answer.Names = ExplorerFolderListing.Now(folder, names);
        return answer;
    }));

    /// <summary>As <see cref="Next"/>, for who looks at the folder's files itself: the version alone, nothing is read.</summary>
    public static Task<int> NextVersion(string folder, int known) => Task.Run(() => Wait(folder, known, watched => { lock (Folders) return watched.Version; }));

    private static async Task<T> Wait<T>(string folder, int known, Func<Watched, T> answer)
    {
        Watched? watched;
        lock (Folders) Folders.TryGetValue(folder, out watched);
        if (watched == null)
        {
            var started = Start(folder);
            lock (Folders)
            {
                if (Folders.TryGetValue(folder, out watched)) started.Stop();
                else Folders[folder] = watched = started;
            }
        }
        Task change;
        lock (Folders) { watched.Waiting++; change = watched.Version == known ? watched.Changed.Task : Task.CompletedTask; }
        try
        {
            if (!change.IsCompleted && await Task.WhenAny(change, Task.Delay(WaitMs)).ConfigureAwait(false) == change) await Task.Delay(SettleMs).ConfigureAwait(false);   // a copy of many files: once
            return answer(watched);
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
        watched.Stop();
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
        foreach (var watched in released) watched.Stop();
    }

    /// <summary>Windows is about to remove the drive: the watching stops at once, and nobody is told, for a question asked now would take hold of the
    /// drive again. A while later the page is told: it reads the folder, or sees that the drive is gone.</summary>
    private static void PauseForRemoval(string folder, Watched watched)
    {
        watched.Watcher?.Dispose();
        _ = Task.Delay(RemovalMs).ContinueWith(_ =>
        {
            lock (Folders)
            {
                watched.Bump(null, true);
                if (Folders.TryGetValue(folder, out var now) && now == watched) Folders.Remove(folder);
            }
        }, TaskScheduler.Default);
    }

    private static Watched Start(string folder)
    {
        var watched = new Watched();
        void Bump(string? name, bool cameOrWent) { lock (Folders) watched.Bump(name, cameOrWent); }
        lock (Folders) watched.Version = watched.KnownSince = ++_lastVersion;
        try
        {
            var watcher = new FileSystemWatcher(folder) { NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size };
            watcher.Created += (_, e) => Bump(e.Name, true);
            watcher.Deleted += (_, e) => Bump(e.Name, true);
            watcher.Renamed += (_, e) => { Bump(e.OldName, true); Bump(e.Name, true); };
            watcher.Changed += (_, e) => Bump(e.Name, false);
            watcher.Error += (_, _) => Bump(null, true);
            watcher.EnableRaisingEvents = true;
            watched.Watcher = watcher;
            watched.Removal = ExplorerDriveWatch.BeforeRemoval(folder, () => PauseForRemoval(folder, watched));
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException) { }   // a drive that cannot tell: refreshed by hand
        return watched;
    }
}
