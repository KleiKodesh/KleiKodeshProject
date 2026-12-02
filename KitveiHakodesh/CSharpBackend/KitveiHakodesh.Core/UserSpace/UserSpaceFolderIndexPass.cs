using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.FastDocView;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// One pass that brings a folder index up to date with its folder: the first time (no change marker yet) the whole folder is
/// listed, later only the files the change scan reports (USN journal where it can be read, else size + write time,
/// <see cref="UserSpaceFolderChangeScan"/>). A file whose stamp (size + write time) equals the index's is skipped, so an
/// interrupted build resumes where it stopped. FastDocView files are opened with their full index (kept as a sidecar in the folder
/// index's directory, rebuilt on change) and indexed by block and note without their text; PDFs are only listed as waiting for
/// their page texts (extracted after the pass, in the background: <see cref="UserSpaceFolderIndexPdfText"/>). The caller holds the index's write gate and runs this on a background
/// thread; this thread enters the OS background mode for the pass.
/// </summary>
internal static class UserSpaceFolderIndexPass
{
    private const int CommitEveryFiles = 200;
    private static readonly TimeSpan CommitEvery = TimeSpan.FromSeconds(30);

    /// <summary>The files a folder index holds: every file FastDocView reads, and PDFs.</summary>
    internal static bool IsIndexedFile(string path) => FastDocViewFileTypes.IsSupported(path) || IsPdf(path);

    internal static bool IsPdf(string path) => string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase);

    /// <summary>Size and write time: what tells a changed file (the engine keeps it per document).</summary>
    internal static string StampOf(FileInfo file) => file.Length.ToString(System.Globalization.CultureInfo.InvariantCulture) + ":"
        + file.LastWriteTimeUtc.Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);

    /// <param name="skippedFolders">Indexed folders inside this one: their files are in their own index.</param>
    /// <param name="report">Called after each file and on each phase change.</param>
    internal static void Run(UserSpaceFolderIndexEntry entry, IReadOnlyList<string> skippedFolders, Action report, CancellationToken token)
    {
        using BackgroundPriority background = BackgroundPriority.Enter();
        UserSpaceFolderIndexMeta meta = entry.Meta;
        // an indexed folder inside this one was removed: list the whole folder so its files move in (the caller holds the write gate)
        if (Interlocked.Exchange(ref entry.RelistRequested, 0) == 1) meta.Marker = null;
        var stamps = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (UserDocumentInfo document in entry.Engine.Index.Documents()) stamps[document.Path] = document.Stamp;

        List<string> candidates;
        List<string> deleted;
        UserSpaceFolderChangeMarker nextMarker;
        var folders = new[] { entry.Folder };
        if (meta.Marker is null)
        {
            nextMarker = UserSpaceFolderChangeScan.Capture(folders);   // BEFORE the listing: a file written meanwhile is found next time
            candidates = UserSpaceFolderTextSearch.ListFiles(folders, skippedFolders, token, isListedFile: IsIndexedFile).ToList();
            var listed = new HashSet<string>(candidates.Select(UserSpaceFolderIndexPaths.EngineForm), StringComparer.Ordinal);
            deleted = stamps.Keys.Where(p => !listed.Contains(p)).Select(UserSpaceFolderIndexPaths.WindowsForm).ToList();
        }
        else
        {
            UserSpaceFolderChanges changes = UserSpaceFolderChangeScan.Scan(folders, skippedFolders, meta.Marker,
                stamps.Keys.Select(UserSpaceFolderIndexPaths.WindowsForm).ToList(), token, IsIndexedFile,
                (path, info) => stamps.TryGetValue(UserSpaceFolderIndexPaths.EngineForm(path), out string? stored) && stored != StampOf(info));
            candidates = changes.Changed;
            deleted = changes.Deleted;
            nextMarker = changes.Marker;
        }
        lock (entry.State) { entry.State.FilesToCheck = candidates.Count + deleted.Count; entry.State.FilesChecked = 0; }
        report();

        var waitingPdfs = new HashSet<string>(meta.PdfsWaitingForText, StringComparer.OrdinalIgnoreCase);
        bool wroteAnything = false;
        SeforimIndexWriter? writer = null;
        int sinceCommit = 0;
        DateTime lastCommit = DateTime.UtcNow;
        SeforimIndexWriter Writer() => writer ??= entry.Engine.Index.OpenWriter(0, threads: Math.Clamp(Environment.ProcessorCount / 2, 1, 2), lowPriority: true);
        void CommitIfDue(bool force)
        {
            if (writer is null || sinceCommit == 0) return;
            if (!force && sinceCommit < CommitEveryFiles && DateTime.UtcNow - lastCommit < CommitEvery) return;
            writer.Commit();
            sinceCommit = 0;
            lastCommit = DateTime.UtcNow;
            lock (entry.State) entry.State.Documents = entry.Engine.Index.Documents().Count;
        }

        try
        {
            if (deleted.Count > 0)
            {
                Writer().DeleteDocuments(deleted.Select(UserSpaceFolderIndexPaths.EngineForm));
                foreach (string path in deleted)
                {
                    DeleteSidecarDirectory(entry, path);
                    waitingPdfs.Remove(path);
                }
                sinceCommit += deleted.Count;
                wroteAnything = true;
                lock (entry.State) { entry.State.FilesChecked += deleted.Count; entry.State.FilesIndexed += deleted.Count; }
            }

            foreach (string path in candidates)
            {
                token.ThrowIfCancellationRequested();
                try
                {
                    if (IndexFile(entry, path, stamps, waitingPdfs, Writer, token))
                    {
                        sinceCommit++;
                        wroteAnything = true;
                        lock (entry.State) entry.State.FilesIndexed++;
                    }
                }
                catch (OperationCanceledException) { throw; }
                catch (Exception exception)
                {
                    // one unreadable file never stops the pass; it is tried again on the next pass that sees it changed
                    lock (entry.State) entry.State.FilesFailed++;
                    HandledErrorLog.Report($"Folder index {entry.Folder}: could not index {path}", exception);
                }
                lock (entry.State) entry.State.FilesChecked++;
                CommitIfDue(force: false);
                report();
            }

            CommitIfDue(force: true);
            if (writer is not null && wroteAnything)
            {
                // one segment again, so leading-* and fuzzy words expand through the FM sidecar instead of walking the dictionary
                SeforimIndexWriter closing = writer;
                writer = null;
                closing.MergeAndClose();
                BuildFmSidecar(entry);
            }
            meta.Marker = nextMarker;
            meta.LastPassUtcMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            meta.PdfsWaitingForText = waitingPdfs.ToList();
            meta.Write(entry.Directory);
            lock (entry.State)
            {
                entry.State.LastPassUtcMs = meta.LastPassUtcMs;
                entry.State.PdfsWaitingForText = meta.PdfsWaitingForText.Count;
                entry.State.Documents = entry.Engine.Index.Documents().Count;
            }
        }
        finally
        {
            writer?.Dispose();   // a cancelled pass: what was committed stays, the rest is rolled back and found again next pass
            if (meta.PdfsWaitingForText.Count != waitingPdfs.Count || !waitingPdfs.SetEquals(meta.PdfsWaitingForText))
            {
                meta.PdfsWaitingForText = waitingPdfs.ToList();
                lock (entry.State) entry.State.PdfsWaitingForText = waitingPdfs.Count;
            }
        }
    }

    /// <summary>Indexes one new or changed file; false when it is unchanged (or gone).</summary>
    private static bool IndexFile(UserSpaceFolderIndexEntry entry, string path, Dictionary<string, string> stamps, HashSet<string> waitingPdfs,
        Func<SeforimIndexWriter> writer, CancellationToken token)
    {
        var file = new FileInfo(path);
        if (!file.Exists) return false;
        string enginePath = UserSpaceFolderIndexPaths.EngineForm(path);
        string stamp = StampOf(file);
        if (stamps.TryGetValue(enginePath, out string? known) && known == stamp) return false;

        if (IsPdf(path))
        {
            // the old pages are dropped at once (they no longer match the file); the background extraction puts the new ones
            if (known is not null) writer().DeleteDocuments(new[] { enginePath });
            waitingPdfs.Add(path);
            return known is not null;
        }

        // FastDocView: the kept sidecar is rebuilt for the file as it is now, then every block and note is indexed without its text
        DeleteSidecarDirectory(entry, path);
        using global::FastDocView.IWordWindowedDocument document = UserSpaceFolderIndexFastDocViewText.OpenWithKeptIndex(
            path, UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(entry.Directory, path), token);
        List<UserDocumentLine> lines = UserSpaceFolderIndexFastDocViewText.ReadAllLines(document, token);
        writer().PutDocument(enginePath, stamp, lines, storeText: false);
        return true;
    }

    internal static void BuildFmSidecar(UserSpaceFolderIndexEntry entry)
    {
        string problem = "";
        try { entry.Engine.Index.BuildFmSidecar(); }
        catch (SeforimEngineException exception)
        {
            problem = exception.Message;
            HandledErrorLog.Report($"Folder index {entry.Folder}: the FM sidecar could not be built (leading-* and fuzzy words walk the dictionary)", exception);
        }
        lock (entry.State) entry.State.FmSidecarProblem = problem.Length > 0 ? problem : entry.Engine.Index.FmSidecarProblem ?? "";
    }

    internal static void DeleteSidecarDirectory(UserSpaceFolderIndexEntry entry, string path)
    {
        string directory = UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(entry.Directory, path);
        if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
    }
}
