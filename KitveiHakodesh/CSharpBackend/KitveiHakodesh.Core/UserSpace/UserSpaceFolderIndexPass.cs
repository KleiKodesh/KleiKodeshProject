using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.LocalFiles;
using global::FastDocView;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// One pass that brings a folder index up to date with its folder: the first time (no change marker yet) the whole folder is
/// listed, later only the files the change scan reports (USN journal where it can be read, else size + write time,
/// <see cref="UserSpaceFolderChangeScan"/>). A file whose stamp (size + write time) equals the index's is skipped, so an
/// interrupted build resumes where it stopped. FastDocView files are opened with their full index (kept as a sidecar in the folder
/// index's directory, reused while it is of the file as it is, else rebuilt) and indexed by block and note without their text; PDFs
/// are listed as waiting for their page texts and handed to the background extraction as they are found, so it runs beside the
/// pass (<see cref="UserSpaceFolderIndexPdfText"/>). The index is merged once per change, after the pass and its PDFs' texts. The caller holds the index's write gate and runs this on a background
/// thread; this thread enters the OS background mode for the pass.
/// </summary>
internal static class UserSpaceFolderIndexPass
{
    private const int CommitEveryFiles = 200;
    private static readonly TimeSpan CommitEvery = TimeSpan.FromSeconds(30);

    /// <summary>The files a folder index holds: every file FastDocView reads, and PDFs.</summary>
    internal static bool IsIndexedFile(string path) => FastDocViewFileTypes.IsSupported(path) || IsPdf(path);

    internal static bool IsPdf(string path) => string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase);

    /// <summary>Size and write time: what tells a changed file (the engine keeps it per document). With FastDocView's text version of the
    /// file's type once that is not 0 (<see cref="WordDocumentIndexing.TextVersionOf"/>): the hits are kept by block number, and a file read
    /// with other blocks now is indexed again. The other types' stamps stay as they were, so nothing else of the folder is.</summary>
    internal static string StampOf(FileInfo file) => file.Length.ToString(System.Globalization.CultureInfo.InvariantCulture) + ":"
        + file.LastWriteTimeUtc.Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture)
        + (WordDocumentIndexing.TextVersionOf(file.Name) is > 0 and var version ? ":" + version.ToString(System.Globalization.CultureInfo.InvariantCulture) : "");

    /// <param name="skippedFolders">Indexed folders inside this one: their files are in their own index.</param>
    /// <param name="report">Called after each file and on each phase change.</param>
    /// <param name="queuePdf">Hands a PDF found new or changed (already listed as waiting) to the background extraction at once, so
    /// its text is extracted beside the pass, not after it; false when it cannot (shutting down).</param>
    /// <returns>Whether the pass changed the index (its merge then follows, once, after the pass and its PDFs: the caller's
    /// <see cref="UserSpaceFolderIndexPdfText.HoldForPass"/>).</returns>
    /// <param name="stillThere">False once the folder's drive (kept by identity) is gone: a listing cut short by an unplug must not
    /// read as files deleted.</param>
    internal static bool Run(UserSpaceFolderIndexEntry entry, IReadOnlyList<string> skippedFolders, Action report, Func<string, bool> queuePdf, CancellationToken token,
        Func<bool>? stillThere = null)
    {
        using BackgroundPriority background = BackgroundPriority.Enter();
        UserSpaceFolderIndexMeta meta = entry.Meta;
        // an indexed folder inside this one was removed: list the whole folder so its files move in (the caller holds the write gate)
        if (Interlocked.Exchange(ref entry.RelistRequested, 0) == 1) meta.Marker = null;
        var stamps = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (UserDocumentInfo document in entry.Engine.Documents()) stamps[document.Path] = document.Stamp;

        List<string> candidates;
        List<string> deleted;
        UserSpaceFolderChangeMarker nextMarker;
        var folders = new[] { entry.Folder };
        // the folder is listed (no USN journal, or the first pass) on the drive the file index may be walking: one walk per drive
        // (the gate is keyed by the drive's volume GUID: a folder kept by identity uses its own, one kept by its path its letter's)
        char drive = entry.Folder.Length >= 2 && entry.Folder[1] == ':' && char.IsAsciiLetter(entry.Folder[0]) ? entry.Folder[0] : '\0';
        string? gateKey = !string.IsNullOrEmpty(meta.VolumeId) ? meta.VolumeId
            : drive != '\0' ? LocalDriveWalkGate.KeyOf(drive) : null;
        using LocalDriveWalkGate.Hold? walkGate = gateKey is not null ? LocalDriveWalkGate.EnterShort(gateKey, token) : null;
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
                // listed by file times: a file the index does not hold is new to it even with old times (moved or renamed in
                // keeps its times); a PDF waiting for its text has no document yet and is already queued
                (path, info) => stamps.TryGetValue(UserSpaceFolderIndexPaths.EngineForm(path), out string? stored)
                    ? stored != StampOf(info)
                    : !IsWaitingPdf(entry, path) && !(meta.FailedFiles.TryGetValue(path, out string? failedStamp) && failedStamp == StampOf(info)));
            candidates = changes.Changed;
            deleted = changes.Deleted;
            nextMarker = changes.Marker;
        }
        walkGate?.Dispose();   // listed: the reading of the files below is not a walk
        // unplugged while listing: the files not listed are not deleted; the next connect lists again
        if (stillThere is not null && !stillThere()) throw new OperationCanceledException("the folder's drive was disconnected");
        lock (entry.State) { entry.State.FilesToCheck = candidates.Count + deleted.Count; entry.State.FilesChecked = 0; }
        report();

        var waitingPdfs = new HashSet<string>(meta.PdfsWaitingForText, StringComparer.OrdinalIgnoreCase);
        var failedFiles = new Dictionary<string, string>(meta.FailedFiles, StringComparer.OrdinalIgnoreCase);
        bool wroteAnything = false;
        // counted as files go in and out, not listed: Documents() returns every document (per commit that grows quadratic)
        int documents = stamps.Count;
        UserSpaceWriter? writer = null;
        int sinceCommit = 0;
        DateTime lastCommit = DateTime.UtcNow;
        UserSpaceWriter Writer() => writer ??= entry.Engine.OpenWriter(0, threads: Math.Clamp(Environment.ProcessorCount / 2, 1, 2), lowPriority: true);
        void CommitIfDue(bool force)
        {
            if (writer is null || sinceCommit == 0) return;
            if (!force && sinceCommit < CommitEveryFiles && DateTime.UtcNow - lastCommit < CommitEvery) return;
            writer.Commit();
            sinceCommit = 0;
            lastCommit = DateTime.UtcNow;
            lock (entry.State) entry.State.Documents = documents;
        }

        try
        {
            if (deleted.Count > 0)
            {
                Writer().DeleteDocuments(deleted.Select(UserSpaceFolderIndexPaths.EngineForm));
                documents -= deleted.Count;
                foreach (string path in deleted)
                {
                    DeleteSidecarDirectory(entry, path);
                    waitingPdfs.Remove(path);
                    failedFiles.Remove(path);
                }
                sinceCommit += deleted.Count;
                wroteAnything = true;
                lock (entry.State) { entry.State.FilesChecked += deleted.Count; entry.State.FilesIndexed += deleted.Count; }
            }

            foreach (string path in candidates)
            {
                token.ThrowIfCancellationRequested();
                bool isNew = true;
                try
                {
                    isNew = !stamps.ContainsKey(UserSpaceFolderIndexPaths.EngineForm(path));
                    failedFiles.Remove(path);
                    if (IndexFile(entry, path, stamps, waitingPdfs, Writer, token))
                    {
                        // a PDF is counted when its text is put: a changed one's old document was deleted here
                        if (IsPdf(path)) documents--;
                        else if (isNew) documents++;
                        sinceCommit++;
                        wroteAnything = true;
                        lock (entry.State) entry.State.FilesIndexed++;
                    }
                }
                catch (OperationCanceledException) { throw; }
                catch (Exception exception)
                {
                    // the drive is going (unplugged, "Safely remove"): an I/O error then is no failure of the file and no deletion
                    // (asked here, once per failed file, never inside an exception filter)
                    bool gone = stillThere is not null && !stillThere();
                    if (gone) throw new OperationCanceledException("the folder's drive was disconnected", exception);
                    // one unreadable file never stops the pass; it is tried again on the next pass that sees it changed. A changed
                    // FastDocView file's old document went with its failed put (IndexFile takes the partial one out)
                    if (!isNew && !IsPdf(path)) { documents--; wroteAnything = true; }
                    lock (entry.State) entry.State.FilesFailed++;
                    try { failedFiles[path] = StampOf(new FileInfo(path)); }
                    catch (Exception stampError) when (stampError is IOException or UnauthorizedAccessException) { }
                    HandledErrorLog.Report($"Folder index {entry.Folder}: could not index {path}", exception);
                }
                if (IsPdf(path) && waitingPdfs.Contains(path))
                {
                    // listed as waiting first (the extraction asks the meta), then queued
                    lock (entry.State) { meta.PdfsWaitingForText.Add(path); entry.State.PdfsWaitingForText = meta.PdfsWaitingForText.Count; }
                    queuePdf(path);
                }
                lock (entry.State) entry.State.FilesChecked++;
                // a dying drive is noticed per batch, before what was read from it is committed as the folder's state
                if (sinceCommit > 0 && (sinceCommit % 50 == 0) && stillThere is not null && !stillThere())
                    throw new OperationCanceledException("the folder's drive was disconnected");
                CommitIfDue(force: false);
                report();
            }

            CommitIfDue(force: true);
            if (writer is not null)
            {
                UserSpaceWriter closing = writer;
                writer = null;
                closing.Dispose();
            }
            // the merge to one segment and the FM sidecar (leading-* and fuzzy words) come ONCE per change, after the pass and
            // its PDFs, from the PDF thread (the caller's HoldForPass): never in the middle of a pass and again after it
            meta.Marker = nextMarker;
            foreach (string gone in failedFiles.Keys.Where(p => !File.Exists(p)).ToList()) failedFiles.Remove(gone);
            meta.FailedFiles = failedFiles;
            meta.LastPassUtcMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            lock (entry.State)
            {
                meta.PdfsWaitingForText = waitingPdfs;
                entry.State.LastPassUtcMs = meta.LastPassUtcMs;
                entry.State.PdfsWaitingForText = meta.PdfsWaitingForText.Count;
                entry.State.Documents = documents;
            }
            meta.Write(entry.Directory);
            return wroteAnything;
        }
        finally
        {
            writer?.Dispose();   // a cancelled pass: what was committed stays, the rest is rolled back and found again next pass
            lock (entry.State)
            {
                if (!waitingPdfs.SetEquals(meta.PdfsWaitingForText))
                {
                    meta.PdfsWaitingForText = waitingPdfs;
                    entry.State.PdfsWaitingForText = waitingPdfs.Count;
                }
            }
        }
    }

    /// <summary>Indexes one new or changed file; false when it is unchanged (or gone).</summary>
    private static bool IndexFile(UserSpaceFolderIndexEntry entry, string path, Dictionary<string, string> stamps, HashSet<string> waitingPdfs,
        Func<UserSpaceWriter> writer, CancellationToken token)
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

        // FastDocView: one pass builds the kept sidecar (reused when it is of the file as it is now, e.g. an interrupted build's;
        // FastDocView checks its size and write time) and streams every block and note into the index, without its text
        UserSpaceFolderIndexFastDocViewText.IndexFile(writer(), path, enginePath, stamp,
            UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(entry.Directory, path), token);
        return true;
    }

    private static bool IsWaitingPdf(UserSpaceFolderIndexEntry entry, string path)
    {
        lock (entry.State) return entry.Meta.PdfsWaitingForText.Contains(path);
    }

    internal static void BuildFmSidecar(UserSpaceFolderIndexEntry entry, CancellationToken token)
    {
        string problem = "";
        try { entry.Engine.Index.BuildFmSidecar(token); }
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
