using System.Collections.Concurrent;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.PdfText;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The page texts of the PDFs a folder pass found new or changed (<see cref="UserSpaceFolderIndexMeta.PdfsWaitingForText"/>, the
/// queue that survives a restart): extracted in the background with PDFium (<see cref="PdfiumTextExtractor"/>), one engine line
/// per page (locator = 1-based page), then put into the folder's index. The text is NOT kept (postings and positions only): a
/// shown hit's page is read again with PDFium for its snippet (<see cref="UserSpaceFolderIndexSearch"/>).
/// <list type="bullet">
/// <item><b>Thread.</b> One below-normal thread (OS background mode): PDFium reads one document at a time per process.</item>
/// <item><b>Failures.</b> A PDF PDFium cannot open (corrupt, encrypted) is counted in <see cref="UserSpaceFolderIndexState.PdfsFailed"/>,
/// reported in full to <see cref="HandledErrorLog"/> and put with no pages under its stamp, so it is tried again only when the
/// file changes. A page PDFium cannot read is left out; the other pages are put.</item>
/// <item><b>Scans.</b> A PDF whose first pages have no text (a scan without a text layer) is not read further.</item>
/// <item><b>Segments.</b> PDFs are committed in batches (up to 32 PDFs or 5 s; a stop commits what is extracted); when an index's queue runs dry its segments
/// are merged into one and its FM sidecar rebuilt, as after a pass.</item>
/// </list>
/// </summary>
internal sealed class UserSpaceFolderIndexPdfText : IDisposable
{
    /// <summary>The newest PDF failures kept in full for the index tab (the console has every one).</summary>
    private const int MaxFailureDetailsChars = 32 * 1024;
    /// <summary>Pages read first: all blank = a scan without a text layer, the rest is skipped.</summary>
    private const int ScanProbePages = 3;
    /// <summary>Extracted PDFs of one index committed together (one writer, one commit, one meta write) once this many wait...</summary>
    private const int BatchMaxPdfs = 32;
    /// <summary>...or the oldest waits this long; the index's last PDF and shutdown commit what is left.</summary>
    private static readonly TimeSpan BatchMaxAge = TimeSpan.FromSeconds(5);

    /// <summary>Extracted PDFs not committed yet, per index. Still listed as waiting: after a stop they are extracted again.</summary>
    private readonly ConcurrentDictionary<UserSpaceFolderIndexEntry, Batch> _batches = new();

    private readonly BlockingCollection<(UserSpaceFolderIndexEntry Entry, string Path)> _queue = new();
    /// <summary>Paths queued or being extracted (a pass may report a waiting PDF again).</summary>
    private readonly ConcurrentDictionary<string, byte> _queued = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>PDFs of each index queued or being extracted: the last one done merges the index.</summary>
    private readonly ConcurrentDictionary<UserSpaceFolderIndexEntry, int> _pendingPerEntry = new();
    private readonly CancellationTokenSource _shutdown = new();
    private readonly Action _notifyStatus;
    private readonly object _gate = new();
    private Thread? _thread;
    private int _disposed;

    public UserSpaceFolderIndexPdfText(Action notifyStatus) => _notifyStatus = notifyStatus;

    /// <summary>Past a PDF's extraction and not yet through what follows it (the merge after an index's last PDF).</summary>
    private int _finishing;

    /// <summary>PDFs are queued or being extracted, or an index is being merged after its last one (the status stream keeps going meanwhile).</summary>
    public bool IsBusy => !_queued.IsEmpty || Volatile.Read(ref _finishing) > 0;

    /// <summary>Queues the waiting PDFs of <paramref name="entry"/> not queued yet; starts the thread on first use.</summary>
    public void QueueWaiting(UserSpaceFolderIndexEntry entry)
    {
        if (entry.IsRemoved || Volatile.Read(ref _disposed) == 1) return;
        List<string> waiting;
        lock (entry.State) waiting = entry.Meta.PdfsWaitingForText.ToList();
        if (waiting.Count == 0) return;
        StartThread();
        foreach (string path in waiting)
        {
            if (!_queued.TryAdd(path, 0)) continue;
            _pendingPerEntry.AddOrUpdate(entry, 1, (_, n) => n + 1);
            try { _queue.Add((entry, path)); }
            catch (InvalidOperationException) { return; }   // shutting down
        }
    }

    private void StartThread()
    {
        lock (_gate)
        {
            if (_thread is not null || Volatile.Read(ref _disposed) == 1) return;
            _thread = new Thread(Run) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "UserSpace PDF text" };
            _thread.Start();
        }
    }

    private void Run()
    {
        using BackgroundPriority background = BackgroundPriority.Enter();
        try
        {
            foreach (var item in _queue.GetConsumingEnumerable(_shutdown.Token))
            {
                try { Process(item.Entry, item.Path); }
                catch (OperationCanceledException) when (_shutdown.IsCancellationRequested || item.Entry.IsRemoved) { }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index {item.Entry.Folder}: the text of {item.Path} could not be put", exception);
                }
                finally
                {
                    Interlocked.Increment(ref _finishing);   // still busy through the merge below
                    try
                    {
                        _queued.TryRemove(item.Path, out _);
                        if (_pendingPerEntry.AddOrUpdate(item.Entry, 0, (_, n) => n - 1) <= 0)
                        {
                            _pendingPerEntry.TryRemove(item.Entry, out _);
                            if (!_shutdown.IsCancellationRequested)
                            {
                                FlushQuietly(item.Entry, _shutdown.Token);
                                MergeIndex(item.Entry);
                            }
                        }
                    }
                    finally
                    {
                        Interlocked.Decrement(ref _finishing);
                        _notifyStatus();   // after the count drops: the status stream reads IsBusy again and can end
                    }
                }
            }
        }
        catch (OperationCanceledException) { }
    }

    private void Process(UserSpaceFolderIndexEntry entry, string path)
    {
        if (entry.IsRemoved || !IsStillWaiting(entry, path)) return;
        var file = new FileInfo(path);
        if (!file.Exists)
        {
            RemoveFromWaiting(entry, path);   // gone: the next pass removes its document
            return;
        }
        string stamp = UserSpaceFolderIndexPass.StampOf(file);
        byte[] bytes = File.ReadAllBytes(path);

        using var stop = CancellationTokenSource.CreateLinkedTokenSource(entry.Cancellation.Token, _shutdown.Token);
        string?[]? pages = null;
        Exception? failure = null;
        try
        {
            // scan without a text layer: its first pages have no text, so the rest is not read (put with no pages, tried
            // again only when the file changes, like a failure); a short PDF is read whole by the probe itself
            pages = PdfiumTextExtractor.Extract(bytes, ScanProbePages, stop.Token);
            // a failed page (null) is not a blank one: read the whole PDF
            if (pages.Length >= ScanProbePages && !pages.All(p => p is not null && string.IsNullOrWhiteSpace(p)))
                pages = PdfiumTextExtractor.Extract(bytes, 0, stop.Token);
        }
        catch (InvalidDataException exception) { failure = exception; }
        if (entry.IsRemoved) return;

        var lines = new List<UserDocumentLine>();
        if (pages is not null)
        {
            for (int page = 0; page < pages.Length; page++)
            {
                string? text = pages[page];
                if (!string.IsNullOrWhiteSpace(text))
                    lines.Add(new UserDocumentLine(text!, UserSpaceFolderIndexLocator.PdfPage(page + 1), sectionId: page + 1));
            }
            int unreadable = pages.Count(p => p is null);
            if (unreadable > 0)
                HandledErrorLog.Report($"Folder index {entry.Folder}: {unreadable} pages of {path} have no text",
                    new InvalidDataException("PDFium could not read these pages"));
        }
        else
        {
            HandledErrorLog.Report($"Folder index {entry.Folder}: PDFium could not read {path} (indexed without text until the file changes)",
                failure ?? new InvalidDataException("no result"));
        }
        Put(entry, path, stamp, lines, failure: pages is null ? $"{path}\n{failure?.ToString() ?? "no result"}" : null);
    }

    private static bool IsStillWaiting(UserSpaceFolderIndexEntry entry, string path)
    {
        lock (entry.State) return entry.Meta.PdfsWaitingForText.Any(p => string.Equals(p, path, StringComparison.OrdinalIgnoreCase));
    }

    private void RemoveFromWaiting(UserSpaceFolderIndexEntry entry, string path)
    {
        entry.WriteGate.Wait(entry.Cancellation.Token);
        try
        {
            lock (entry.State)
            {
                entry.Meta.PdfsWaitingForText.RemoveAll(p => string.Equals(p, path, StringComparison.OrdinalIgnoreCase));
                entry.State.PdfsWaitingForText = entry.Meta.PdfsWaitingForText.Count;
            }
            entry.Meta.Write(entry.Directory);
        }
        finally { entry.WriteGate.Release(); }
        _notifyStatus();
    }

    /// <summary>Adds the pages, under the stamp read before the extraction (a file changed meanwhile is found by the next pass), to
    /// the index's batch; commits the batch once it is full or old enough.</summary>
    private void Put(UserSpaceFolderIndexEntry entry, string path, string stamp, List<UserDocumentLine> lines, string? failure)
    {
        Batch batch = _batches.GetOrAdd(entry, _ => new Batch());
        bool due;
        lock (batch)
        {
            if (batch.Items.Count == 0) batch.OldestUtc = DateTime.UtcNow;
            batch.Items.Add(new BatchItem(path, stamp, lines, failure));
            due = batch.Items.Count >= BatchMaxPdfs || DateTime.UtcNow - batch.OldestUtc >= BatchMaxAge;
        }
        if (due) Flush(entry, _shutdown.Token);
    }

    /// <summary>Commits the index's batch: one writer, one commit, one meta write for all its PDFs.</summary>
    private void Flush(UserSpaceFolderIndexEntry entry, CancellationToken stop)
    {
        if (!_batches.TryGetValue(entry, out Batch? batch)) return;
        List<BatchItem> items;
        lock (batch)
        {
            if (batch.Items.Count == 0) return;
            items = batch.Items;
            batch.Items = new List<BatchItem>();
        }
        if (entry.IsRemoved) return;
        try { Commit(entry, items, stop); }
        catch
        {
            // not committed (a stop while waiting for the gate, a writer error): back into the batch, so the shutdown
            // flush or the next one commits them
            lock (batch) batch.Items.InsertRange(0, items);
            throw;
        }
    }

    private void Commit(UserSpaceFolderIndexEntry entry, List<BatchItem> items, CancellationToken stop)
    {
        using var token = CancellationTokenSource.CreateLinkedTokenSource(entry.Cancellation.Token, stop);
        entry.WriteGate.Wait(token.Token);
        try
        {
            if (entry.IsRemoved) return;
            List<BatchItem> live = items.Where(item => IsStillWaiting(entry, item.Path)).ToList();
            if (live.Count == 0) return;
            using (SeforimIndexWriter writer = entry.Engine.Index.OpenWriter(0, threads: 1, lowPriority: true))
            {
                foreach (BatchItem item in live)
                    writer.PutDocument(UserSpaceFolderIndexPaths.EngineForm(item.Path), item.Stamp, item.Lines, storeText: false);
                writer.Commit();
            }
            lock (entry.State)
            {
                var done = new HashSet<string>(live.Select(item => item.Path), StringComparer.OrdinalIgnoreCase);
                entry.Meta.PdfsWaitingForText.RemoveAll(done.Contains);
                entry.State.PdfsWaitingForText = entry.Meta.PdfsWaitingForText.Count;
                // counted, not listed: Documents() walks every document of the index (per batch that grows quadratic); the pass
                // deleted a changed PDF's old document, and the merge after the queue counts them exactly
                entry.State.Documents += live.Count;
                foreach (BatchItem item in live)
                {
                    if (item.Failure is null) continue;
                    entry.State.PdfsFailed++;
                    string all = item.Failure + (entry.State.PdfFailures.Length > 0 ? "\n\n" + entry.State.PdfFailures : "");
                    entry.State.PdfFailures = all.Length > MaxFailureDetailsChars ? all[..MaxFailureDetailsChars] : all;
                }
            }
            entry.Meta.Write(entry.Directory);
        }
        finally { entry.WriteGate.Release(); }
        _notifyStatus();
    }

    /// <summary>One segment again and a fresh FM sidecar, once an index's PDFs are done (as after a pass).</summary>
    private void MergeIndex(UserSpaceFolderIndexEntry entry)
    {
        if (entry.IsRemoved) return;
        try
        {
            using var token = CancellationTokenSource.CreateLinkedTokenSource(entry.Cancellation.Token, _shutdown.Token);
            entry.WriteGate.Wait(token.Token);
            try
            {
                if (entry.IsRemoved) return;
                entry.Engine.Index.OpenWriter(0, threads: 1, lowPriority: true).MergeAndClose();
                UserSpaceFolderIndexPass.BuildFmSidecar(entry);
                int documents = entry.Engine.Index.Documents().Count;
                lock (entry.State) entry.State.Documents = documents;
            }
            finally { entry.WriteGate.Release(); }
            _notifyStatus();
        }
        catch (OperationCanceledException) { }
        catch (Exception exception)
        {
            HandledErrorLog.Report($"Folder index {entry.Folder}: merging after the PDF texts failed", exception);
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1) return;
        _shutdown.Cancel();
        _queue.CompleteAdding();
        Thread? thread;
        lock (_gate) thread = _thread;
        thread?.Join();
        // what was extracted before the stop is kept (else it is extracted again at the next start)
        foreach (UserSpaceFolderIndexEntry entry in _batches.Keys.ToList()) FlushQuietly(entry, CancellationToken.None);
    }

    private void FlushQuietly(UserSpaceFolderIndexEntry entry, CancellationToken stop)
    {
        try { Flush(entry, stop); }
        catch (OperationCanceledException) { }
        catch (Exception exception)
        {
            HandledErrorLog.Report($"Folder index {entry.Folder}: committing the PDF texts failed (they are extracted again)", exception);
        }
    }

    private sealed class Batch
    {
        public List<BatchItem> Items = new();
        public DateTime OldestUtc;
    }

    private sealed record BatchItem(string Path, string Stamp, List<UserDocumentLine> Lines, string? Failure);
}
