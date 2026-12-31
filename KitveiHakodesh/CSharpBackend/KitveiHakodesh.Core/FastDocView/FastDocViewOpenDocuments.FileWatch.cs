using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.LocalFiles.Explorer;
using global::FastDocView;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// Tells the page that the file of a document it shows was changed by another program. The page asks and the answer waits for the change, as the
/// file explorer's folder does (<see cref="ExplorerFolderWatch"/>, whose watcher this uses).
/// VS Code does: a file shown that is outside its folders is watched (editorService.ts handleVisibleEditorsChange; those in them always are), and one with nothing unsaved is loaded again
/// (textFileEditorModelManager.ts onDidFilesChange: "never reload dirty models"). A document with unsaved edits is not told of here either.
/// </summary>
public sealed partial class FastDocViewOpenDocuments
{
    private const int WatchWaitMs = 20_000;
    /// <summary>The file stays the same this long before it is told of: a program may still be writing it.</summary>
    private const int WatchSettleMs = 300;
    /// <summary>A drive that can be pulled out is looked at this often and not watched: Windows does not eject a drive with a watched folder.</summary>
    private const int WatchUnpluggableMs = 2_000;
    /// <summary>Longer than a page leaves between two questions.</summary>
    private static readonly TimeSpan WatchForgetAfter = TimeSpan.FromMinutes(10);

    /// <summary>The file as the open copy has it. Kept when the copy is closed for idling (the page still shows it), and asking does not keep the copy from that.</summary>
    private sealed class WatchedFile
    {
        public required string Path { get; init; }
        /// <summary>Null: the file already differs from the copy.</summary>
        public (long Length, long Ticks)? Stamp { get; set; }
        public DateTime Asked { get; set; }
        public volatile bool IsClosed;
    }

    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, WatchedFile> _watchedFiles = new(StringComparer.Ordinal);

    /// <summary>True once the file is another than the open copy's, whole and readable, and the copy holds no unsaved edits; also when the copy is
    /// not known here (the service started again). False after 20 seconds without that: the page asks again. A file that is gone is not told of.</summary>
    /// <param name="seen">The <see cref="FastDocViewWatchResult.Stamp"/> of a change told already, whose file did not open: not told again, the next one is.
    /// Kept by the page, not here: an answer the page gave up on tells it nothing.</param>
    public Task<FastDocViewWatchResult> WatchFile(string documentId, string? seen = null, CancellationToken cancellation = default) =>
        Task.Run(() => WatchFileCore(documentId, seen, cancellation), cancellation);      // never on the caller's thread: a drive that is off can hold it up

    /// <summary>The page closed the copy: who still waits for its file ends, and the folder is let go at once (other documents in it are watched anew).</summary>
    private void StopWatching(string documentId)
    {
        if (!_watchedFiles.TryRemove(documentId, out WatchedFile? file)) return;
        file.IsClosed = true;
        if (Path.GetDirectoryName(file.Path) is { } folder) ExplorerFolderWatch.Release([folder]);
    }

    private async Task<FastDocViewWatchResult> WatchFileCore(string documentId, string? seen, CancellationToken cancellation)
    {
        DateTime now = DateTime.UtcNow;
        foreach (var (id, old) in _watchedFiles) if (now - old.Asked > WatchForgetAfter) _watchedFiles.TryRemove(id, out _);
        if (!_watchedFiles.TryGetValue(documentId, out WatchedFile? file))
        {
            try
            {
                file = Use(documentId, document =>
                {
                    var stamp = StampOf(document.FilePath);      // before the comparison: a change after it is seen by the stamp
                    return new WatchedFile { Path = document.FilePath, Stamp = document.HasSourceChanged ? null : stamp };
                });
            }
            catch (FastDocViewSourceChangedException) { return new FastDocViewWatchResult { Changed = true }; }
            _watchedFiles[documentId] = file;
        }
        file.Asked = now;

        string? folder = Path.GetDirectoryName(file.Path);
        bool isWatched = folder is not null && !LocalVolumes.IsHotPluggable(Path.GetPathRoot(file.Path) ?? "");
        long end = Environment.TickCount64 + WatchWaitMs;
        for (int version = 0; ;)
        {
            if (file.IsClosed) return new FastDocViewWatchResult();
            bool? changed = await IsChanged(documentId, file, seen, cancellation).ConfigureAwait(false);
            if (changed == true)
            {
                return new FastDocViewWatchResult { Changed = true, Stamp = TextOf(StampOf(file.Path)) };
            }
            int left = (int)(end - Environment.TickCount64);
            if (left <= 0) return new FastDocViewWatchResult();
            if (changed is null) await Task.Delay(Math.Min(left, WatchSettleMs), cancellation).ConfigureAwait(false);
            else if (!isWatched) await Task.Delay(Math.Min(left, WatchUnpluggableMs), cancellation).ConfigureAwait(false);
            else
            {
                Task<int> change = ExplorerFolderWatch.NextVersion(folder!, version);
                if (await Task.WhenAny(change, Task.Delay(left, cancellation)).ConfigureAwait(false) == change) version = await change.ConfigureAwait(false);
                cancellation.ThrowIfCancellationRequested();
            }
        }
    }

    /// <summary>Null: being written, look again soon.</summary>
    private async Task<bool?> IsChanged(string documentId, WatchedFile file, string? seen, CancellationToken cancellation)
    {
        if (StampOf(file.Path) is not { } stamp || stamp == file.Stamp || TextOf(stamp) == seen) return false;
        await Task.Delay(WatchSettleMs, cancellation).ConfigureAwait(false);
        if (StampOf(file.Path) != stamp || !CanRead(file.Path)) return null;
        try
        {
            return Use<bool>(documentId, document =>
            {
                if (document is global::FastDocView.Docx.DocxWindowedDocument { HasEdits: true }) return false;
                if (document.HasSourceChanged) return true;
                file.Stamp = stamp;      // written again as it was
                return false;
            });
        }
        catch (FastDocViewSourceChangedException) { return true; }
    }

    private static string TextOf((long Length, long Ticks)? stamp) => stamp is { } one ? $"{one.Length}|{one.Ticks}" : "";

    private static (long Length, long Ticks)? StampOf(string path)
    {
        try
        {
            var info = new FileInfo(path);
            return info.Exists ? (info.Length, info.LastWriteTimeUtc.Ticks) : null;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { return null; }
    }

    private static bool CanRead(string path)
    {
        try { using (WordDocumentFileStream.OpenShared(path)) return true; }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { return false; }
    }
}
