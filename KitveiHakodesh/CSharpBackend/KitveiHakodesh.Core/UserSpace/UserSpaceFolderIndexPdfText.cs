using System.Collections.Concurrent;
using KitveiHakodesh.Core.Common;
using PdfTextQuickJs;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The page texts of the PDFs a folder pass found new or changed (<see cref="UserSpaceFolderIndexMeta.PdfsWaitingForText"/>, the
/// queue that survives a restart): extracted in the background with the app's own pdf.js (the files the page uses, run in QuickJS
/// through PdfTextQuickJs), one engine line per page (locator = 1-based page, text stored: a PDF's text is not read back from the
/// file), then put into the folder's index.
/// <list type="bullet">
/// <item><b>Threads.</b> min(cores / 2, 4) below-normal threads (OS background mode), each with its own QuickJS extractor (64 MB
/// stack: pdf.js recurses deeply on some files). An idle thread frees its extractor.</item>
/// <item><b>Failures.</b> A PDF pdf.js cannot read (corrupt, encrypted) is counted in <see cref="UserSpaceFolderIndexState.PdfsFailed"/>,
/// reported in full to <see cref="HandledErrorLog"/> and put with no pages under its stamp, so it is tried again only when the
/// file changes. A failed page is reported and left out; the other pages are put.</item>
/// <item><b>Segments.</b> Each PDF is committed on its own (progress survives a stop); when an index's queue runs dry its segments
/// are merged into one and its FM sidecar rebuilt, as after a pass.</item>
/// </list>
/// </summary>
internal sealed class UserSpaceFolderIndexPdfText : IDisposable
{
    private const long ExtractorMemoryLimitBytes = 1024L * 1024 * 1024;
    private const int ExtractorThreadStackBytes = 64 * 1024 * 1024;
    /// <summary>The newest PDF failures kept in full for the index tab (the console has every one).</summary>
    private const int MaxFailureDetailsChars = 32 * 1024;
    private const long ExtractorMaxStackBytes = 48L * 1024 * 1024;
    private static readonly TimeSpan IdleBeforeFreeingExtractor = TimeSpan.FromSeconds(30);

    private readonly BlockingCollection<(UserSpaceFolderIndexEntry Entry, string Path)> _queue = new();
    /// <summary>Paths queued or being extracted (a pass may report a waiting PDF again).</summary>
    private readonly ConcurrentDictionary<string, byte> _queued = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>PDFs of each index queued or being extracted: the last one done merges the index.</summary>
    private readonly ConcurrentDictionary<UserSpaceFolderIndexEntry, int> _pendingPerEntry = new();
    private readonly List<Worker> _workers = new();
    private readonly CancellationTokenSource _shutdown = new();
    private readonly Action _notifyStatus;
    private readonly object _gate = new();
    private (string Main, string Worker)? _pdfJs;
    private bool _pdfJsMissingReported;
    private int _disposed;

    public UserSpaceFolderIndexPdfText(Action notifyStatus) => _notifyStatus = notifyStatus;

    /// <summary>Workers past a PDF's extraction and not yet through what follows it (the merge after an index's last PDF).</summary>
    private int _finishing;

    /// <summary>PDFs are queued or being extracted, or an index is being merged after its last one (the status stream keeps going meanwhile).</summary>
    public bool IsBusy => !_queued.IsEmpty || Volatile.Read(ref _finishing) > 0;

    /// <summary>Queues the waiting PDFs of <paramref name="entry"/> not queued yet; starts the threads on first use.</summary>
    public void QueueWaiting(UserSpaceFolderIndexEntry entry)
    {
        if (entry.IsRemoved || Volatile.Read(ref _disposed) == 1) return;
        List<string> waiting;
        lock (entry.State) waiting = entry.Meta.PdfsWaitingForText.ToList();
        if (waiting.Count == 0) return;
        if (!PdfJsFiles())
        {
            return;   // reported once; the PDFs stay waiting
        }
        StartWorkers();
        foreach (string path in waiting)
        {
            if (!_queued.TryAdd(path, 0)) continue;
            _pendingPerEntry.AddOrUpdate(entry, 1, (_, n) => n + 1);
            try { _queue.Add((entry, path)); }
            catch (InvalidOperationException) { return; }   // shutting down
        }
    }

    /// <summary>Stops an extraction running for <paramref name="entry"/> (its folder is being removed).</summary>
    public void CancelFor(UserSpaceFolderIndexEntry entry)
    {
        lock (_gate)
            foreach (Worker worker in _workers)
                if (worker.Current == entry) worker.Extractor?.Cancel();
    }

    private bool PdfJsFiles()
    {
        lock (_gate)
        {
            _pdfJs ??= FindPdfJs();
            if (_pdfJs is null && !_pdfJsMissingReported)
            {
                _pdfJsMissingReported = true;
                HandledErrorLog.Report("Folder index: PDFs wait for their text",
                    new FileNotFoundException("The app's pdf.js (KitveiHakodesh\\pdfjs-dist-res\\build\\pdf.min.mjs and pdf.worker.min.mjs) was not found beside the app; PDF text is not extracted."));
            }
            return _pdfJs is not null;
        }
    }

    /// <summary>The page's pdf.js files: the app's frontend folder (installed, portable), else a source checkout's vite build or
    /// its installed pdfjs-dist (dev; the same version).</summary>
    private static (string Main, string Worker)? FindPdfJs()
    {
        var buildFolders = new List<string>
        {
            Path.Combine(AppFileLocator.AppRoot, "KitveiHakodesh", "pdfjs-dist-res", "build"),
            // the host app's frontend beside the service's own folder (installed, portable, and a dev app's bin folder)
            Path.Combine(AppContext.BaseDirectory, "..", "KitveiHakodesh", "pdfjs-dist-res", "build"),
        };
        string? located = AppFileLocator.FindDirectory(Path.Combine("KitveiHakodesh", "pdfjs-dist-res", "build"));
        if (located is not null) buildFolders.Add(located);
        for (DirectoryInfo? d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            if (!d.Name.Equals("CSharpBackend", StringComparison.OrdinalIgnoreCase) || d.Parent is null) continue;
            string vue = Path.Combine(d.Parent.FullName, "vue-frontend");
            buildFolders.Add(Path.Combine(vue, "dist", "pdfjs-dist-res", "build"));
            buildFolders.Add(Path.Combine(vue, "node_modules", "pdfjs-dist", "build"));
            break;
        }
        foreach (string folder in buildFolders)
        {
            string main = Path.Combine(folder, "pdf.min.mjs"), worker = Path.Combine(folder, "pdf.worker.min.mjs");
            if (File.Exists(main) && File.Exists(worker)) return (main, worker);
        }
        return null;
    }

    private void StartWorkers()
    {
        lock (_gate)
        {
            if (_workers.Count > 0 || Volatile.Read(ref _disposed) == 1) return;
            int count = Math.Clamp(Environment.ProcessorCount / 2, 1, 4);
            for (int i = 0; i < count; i++)
            {
                var worker = new Worker();
                worker.Thread = new Thread(() => Run(worker), ExtractorThreadStackBytes)
                {
                    IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = $"UserSpace PDF text {i + 1}",
                };
                _workers.Add(worker);
                worker.Thread.Start();
            }
        }
    }

    private void Run(Worker worker)
    {
        using BackgroundPriority background = BackgroundPriority.Enter();
        try
        {
            while (!_shutdown.IsCancellationRequested)
            {
                if (!_queue.TryTake(out var item, (int)IdleBeforeFreeingExtractor.TotalMilliseconds, _shutdown.Token))
                {
                    FreeExtractor(worker);
                    continue;
                }
                try { Process(worker, item.Entry, item.Path); }
                catch (OperationCanceledException) when (_shutdown.IsCancellationRequested || item.Entry.IsRemoved) { }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index {item.Entry.Folder}: the text of {item.Path} could not be put", exception);
                }
                finally
                {
                    worker.Current = null;
                    Interlocked.Increment(ref _finishing);   // still busy through the merge below
                    try
                    {
                        _queued.TryRemove(item.Path, out _);
                        if (_pendingPerEntry.AddOrUpdate(item.Entry, 0, (_, n) => n - 1) <= 0)
                        {
                            _pendingPerEntry.TryRemove(item.Entry, out _);
                            if (!_shutdown.IsCancellationRequested) MergeIndex(item.Entry);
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
        finally { FreeExtractor(worker); }
    }

    private void Process(Worker worker, UserSpaceFolderIndexEntry entry, string path)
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

        // a pdf.js that does not load is not this PDF's failure: it throws here and the PDF stays waiting
        PdfTextExtractor extractor = Extractor(worker);
        worker.Current = entry;
        PdfTextResult? result = null;
        Exception? failure = null;
        try
        {
            result = extractor.Extract(bytes);
        }
        catch (PdfTextException exception)
        {
            if (worker.Extractor?.IsBroken == true) FreeExtractor(worker);
            if (exception.Status == PdfTextStatus.Cancelled && (entry.IsRemoved || _shutdown.IsCancellationRequested)) return;
            failure = exception;
        }
        finally { worker.Current = null; }
        if (entry.IsRemoved) return;

        var lines = new List<UserDocumentLine>();
        if (result is not null)
        {
            if (result.PageError is not null)
                HandledErrorLog.Report($"Folder index {entry.Folder}: some pages of {path} have no text",
                    new InvalidDataException(result.PageError));
            for (int page = 0; page < result.Pages.Length; page++)
            {
                string? text = result.Pages[page];
                if (!string.IsNullOrWhiteSpace(text))
                    lines.Add(new UserDocumentLine(text!, UserSpaceFolderIndexLocator.PdfPage(page + 1), sectionId: page + 1));
            }
        }
        else
        {
            HandledErrorLog.Report($"Folder index {entry.Folder}: pdf.js could not read {path} (indexed without text until the file changes)",
                failure ?? new InvalidDataException("no result"));
        }
        Put(entry, path, stamp, lines, failure: result is null ? $"{path}\n{failure?.ToString() ?? "no result"}" : null);
    }

    private PdfTextExtractor Extractor(Worker worker)
    {
        if (worker.Extractor is { IsBroken: false } existing) return existing;
        FreeExtractor(worker);
        (string main, string pdfWorker) = _pdfJs!.Value;
        var created = new PdfTextExtractor(main, pdfWorker, ExtractorMemoryLimitBytes, ExtractorMaxStackBytes);
        lock (_gate) worker.Extractor = created;
        return created;
    }

    private void FreeExtractor(Worker worker)
    {
        PdfTextExtractor? extractor;
        lock (_gate)
        {
            extractor = worker.Extractor;
            worker.Extractor = null;
        }
        extractor?.Dispose();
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

    /// <summary>Puts the pages under the stamp read before the extraction (a file changed meanwhile is found by the next pass).</summary>
    private void Put(UserSpaceFolderIndexEntry entry, string path, string stamp, List<UserDocumentLine> lines, string? failure)
    {
        using var token = CancellationTokenSource.CreateLinkedTokenSource(entry.Cancellation.Token, _shutdown.Token);
        entry.WriteGate.Wait(token.Token);
        try
        {
            if (entry.IsRemoved || !IsStillWaiting(entry, path)) return;
            using (SeforimIndexWriter writer = entry.Engine.Index.OpenWriter(0, threads: 1, lowPriority: true))
            {
                writer.PutDocument(UserSpaceFolderIndexPaths.EngineForm(path), stamp, lines, storeText: true);
                writer.Commit();
            }
            lock (entry.State)
            {
                entry.Meta.PdfsWaitingForText.RemoveAll(p => string.Equals(p, path, StringComparison.OrdinalIgnoreCase));
                entry.State.PdfsWaitingForText = entry.Meta.PdfsWaitingForText.Count;
                // counted, not listed: Documents() walks every document of the index (per PDF that grows quadratic); the pass
                // deleted a changed PDF's old document, and the merge after the queue counts them exactly
                entry.State.Documents++;
                if (failure is not null)
                {
                    entry.State.PdfsFailed++;
                    string all = failure + (entry.State.PdfFailures.Length > 0 ? "\n\n" + entry.State.PdfFailures : "");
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
        List<Worker> workers;
        lock (_gate)
        {
            workers = _workers.ToList();
            foreach (Worker worker in workers) worker.Extractor?.Cancel();
        }
        foreach (Worker worker in workers) worker.Thread?.Join();
    }

    private sealed class Worker
    {
        public Thread? Thread;
        /// <summary>Guarded by the owner's gate when set; used by its own thread.</summary>
        public PdfTextExtractor? Extractor;
        public volatile UserSpaceFolderIndexEntry? Current;
    }
}
