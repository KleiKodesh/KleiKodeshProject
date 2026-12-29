using System.Runtime.ExceptionServices;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The files FastDocView reads (Word, RTF, text, OpenDocument), read ahead of the index: several readers fill a queue of
/// texts while the pass's thread puts the files read before into the index's one writer. Reading is nearly all of the time (200
/// files: 25 s read by one thread, 8 s by four; putting them adds next to nothing).
/// <list type="bullet">
/// <item><b>Readers.</b> Threads in the OS background mode, started as files come; how many read at once is shared with the PDFs
/// (<see cref="UserSpaceFolderIndexReaders"/>).</item>
/// <item><b>Order.</b> The writer holds one open document, so a file is put once it is read whole, whatever the order.</item>
/// <item><b>Memory.</b> The texts waiting are at most <see cref="MaxWaitingChars"/>. When readers wait for room and no file is read
/// whole, the one with the most text is put while the rest of it is read, a batch at a time.</item>
/// <item><b>Stop.</b> <see cref="Dispose"/> stops the reads and returns once every reader let go of its file.</item>
/// </list>
/// </summary>
internal sealed class UserSpaceFolderIndexReadChain : IDisposable
{
    /// <summary>UTF-16 characters of text read and not put yet, over all files (64 MB), each line's own cost included.</summary>
    private const long MaxWaitingChars = 32 * 1024 * 1024;
    /// <summary>What a line takes beside its characters (the string's header, the line's fields), in characters.</summary>
    private const int LineOverheadChars = 40;

    /// <summary>A file of the chain: what the pass knows of it, and its text as it is read.</summary>
    internal sealed class ReadFile(string path, string enginePath, string stamp, bool isNew)
    {
        public readonly string Path = path;
        public readonly string EnginePath = enginePath;
        public readonly string Stamp = stamp;
        /// <summary>The index holds no document of it yet.</summary>
        public readonly bool IsNew = isNew;
        internal readonly Queue<(List<UserDocumentLine> Lines, long Chars)> Batches = new();
        internal long Chars;
        internal bool Done, Putting, Dropped;
        internal ExceptionDispatchInfo? Failure;
    }

    private readonly object _lock = new();
    private readonly Queue<ReadFile> _toRead = new();
    private readonly List<ReadFile> _files = new();
    private readonly List<Thread> _threads = new();
    private readonly CancellationTokenSource _stop;
    private readonly CancellationTokenRegistration _wake;
    private readonly Func<string, string> _sidecarDirectory;
    private long _waitingChars;
    private int _idle, _blocked;

    public UserSpaceFolderIndexReadChain(Func<string, string> sidecarDirectory, CancellationToken token)
    {
        _sidecarDirectory = sidecarDirectory;
        _stop = CancellationTokenSource.CreateLinkedTokenSource(token);
        _wake = _stop.Token.Register(() => { lock (_lock) Monitor.PulseAll(_lock); });
    }

    /// <summary>Files handed in and not taken yet; more are handed in below <see cref="HasRoom"/>.</summary>
    public int Count { get { lock (_lock) return _files.Count; } }

    /// <summary>One more file may be handed in: two per reader are read or wait for their put.</summary>
    public bool HasRoom => Count < UserSpaceFolderIndexReaders.Count * 2;

    public void Add(ReadFile file)
    {
        lock (_lock)
        {
            _files.Add(file);
            _toRead.Enqueue(file);
            if (_idle < _toRead.Count && _threads.Count < UserSpaceFolderIndexReaders.Count)
            {
                var thread = new Thread(ReadFiles) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "UserSpace folder file reader" };
                _threads.Add(thread);
                thread.Start();
            }
            Monitor.PulseAll(_lock);
        }
    }

    /// <summary>The next file to put: one read whole (the first handed in of those), else, once the readers wait for room, the one with
    /// the most text. Waits for it. The caller puts it (<see cref="Put"/>) before it takes another.</summary>
    public ReadFile Take()
    {
        lock (_lock)
        {
            while (true)
            {
                _stop.Token.ThrowIfCancellationRequested();
                ReadFile? file = _files.Find(f => f.Done);
                if (file is null && _blocked > 0) file = _files.MaxBy(f => f.Chars);
                if (file is not null)
                {
                    file.Putting = true;
                    _files.Remove(file);
                    Monitor.PulseAll(_lock);
                    return file;
                }
                Monitor.Wait(_lock);
            }
        }
    }

    /// <summary>Puts the file into the index as one document. Throws what its read threw; its document is then not in the index,
    /// neither a part of it nor the one from before.</summary>
    public void Put(ReadFile file, Func<UserSpaceWriter> openWriter)
    {
        bool begun = false, ended = false;
        UserSpaceWriter? writer = null;
        try
        {
            writer = openWriter();   // in here: when it cannot open, the file's text still gives its room back
            while (NextBatch(file) is { } lines)
            {
                if (!begun) { writer.BeginDocument(file.EnginePath, file.Stamp, storeText: false); begun = true; }
                writer.AddDocumentLines(lines);
            }
            if (!begun) { writer.BeginDocument(file.EnginePath, file.Stamp, storeText: false); begun = true; }   // no text: known, not read again
            writer.EndDocument();
            ended = true;
        }
        finally
        {
            if (!ended)
            {
                Drop(file);
                // closed and taken out again: a document left open refuses the writer's commit, and a partial one would
                // stand under the file's stamp (never indexed again until it changes)
                if (begun) try { writer!.EndDocument(); } catch (Exception exception) when (exception is SeforimEngineException or InvalidOperationException) { }
                // never hides the error that got here (a read error, a cancel): this one is reported on its own
                if (writer is not null && (begun || !file.IsNew))
                    try { writer.DeleteDocuments(new[] { file.EnginePath }); }
                    catch (Exception exception) { Common.HandledErrorLog.Report($"Folder index: the partial document of {file.Path} could not be taken out", exception); }
            }
        }
    }

    /// <summary>The file's next lines, waiting for them while it is read; null at its end.</summary>
    private List<UserDocumentLine>? NextBatch(ReadFile file)
    {
        lock (_lock)
        {
            while (true)
            {
                _stop.Token.ThrowIfCancellationRequested();
                file.Failure?.Throw();   // nothing more of it is put
                if (file.Batches.TryDequeue(out var next))
                {
                    file.Chars -= next.Chars;
                    _waitingChars -= next.Chars;
                    Monitor.PulseAll(_lock);
                    return next.Lines;
                }
                if (file.Done) return null;
                Monitor.Wait(_lock);
            }
        }
    }

    /// <summary>A file whose put failed: its text gives its room back, and what is still read of it is not kept.</summary>
    private void Drop(ReadFile file)
    {
        lock (_lock)
        {
            file.Dropped = true;
            file.Batches.Clear();
            _waitingChars -= file.Chars;
            file.Chars = 0;
            Monitor.PulseAll(_lock);
        }
    }

    // ── the readers ────────────────────────────────────────────────────────

    private void ReadFiles()
    {
        using BackgroundPriority background = BackgroundPriority.Enter();
        while (true)
        {
            ReadFile file;
            lock (_lock)
            {
                _idle++;
                while (_toRead.Count == 0 && !_stop.IsCancellationRequested) Monitor.Wait(_lock);
                _idle--;
                if (_stop.IsCancellationRequested) return;
                file = _toRead.Dequeue();
            }
            ExceptionDispatchInfo? failure = null;
            try
            {
                UserSpaceFolderIndexReaders.Free.Wait(_stop.Token);
                try { UserSpaceFolderIndexFastDocViewText.ReadFile(file.Path, _sidecarDirectory(file.Path), lines => AddBatch(file, lines), _stop.Token); }
                finally { UserSpaceFolderIndexReaders.Free.Release(); }
            }
            catch (Exception exception) { failure = ExceptionDispatchInfo.Capture(exception); }
            lock (_lock)
            {
                file.Failure = failure;
                file.Done = true;
                Monitor.PulseAll(_lock);
            }
        }
    }

    /// <summary>Queues lines a reader read, once there is room. The file being put needs none but its own: at most one batch of it waits
    /// while the queue is full, so it always goes on.</summary>
    private void AddBatch(ReadFile file, List<UserDocumentLine> lines)
    {
        long chars = 0;
        foreach (UserDocumentLine line in lines) chars += line.Text.Length + LineOverheadChars;
        lock (_lock)
        {
            while (!file.Dropped && _waitingChars > 0 && _waitingChars + chars > MaxWaitingChars && !(file.Putting && file.Batches.Count == 0))
            {
                _stop.Token.ThrowIfCancellationRequested();
                _blocked++;
                Monitor.PulseAll(_lock);
                Monitor.Wait(_lock);
                _blocked--;
            }
            _stop.Token.ThrowIfCancellationRequested();
            if (file.Dropped) return;
            file.Batches.Enqueue((lines, chars));
            file.Chars += chars;
            _waitingChars += chars;
            Monitor.PulseAll(_lock);
        }
    }

    public void Dispose()
    {
        _stop.Cancel();   // after the last file the readers are idle; before it, what they read is not wanted any more
        foreach (Thread thread in _threads) thread.Join();
        _wake.Dispose();
        _stop.Dispose();
    }
}
