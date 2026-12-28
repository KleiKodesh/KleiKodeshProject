using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>One open folder index: its folder, directory, engine index, meta file and live state. Writes go through
/// <see cref="WriteGate"/> (the engine allows one writer per index); <see cref="State"/> is its own lock.</summary>
internal sealed class UserSpaceFolderIndexEntry
{
    public UserSpaceFolderIndexEntry(string folder, string directory, UserSpaceIndex engine, UserSpaceFolderIndexMeta meta)
    {
        Folder = folder;
        Directory = directory;
        Engine = engine;
        Meta = meta;
        State = new UserSpaceFolderIndexState { Folder = folder, LastPassUtcMs = meta.LastPassUtcMs, PdfsWaitingForText = meta.PdfsWaitingForText.Count };
    }

    /// <summary>Real casing, Windows form.</summary>
    public string Folder { get; }
    public string Directory { get; }
    public UserSpaceIndex Engine { get; }
    public UserSpaceFolderIndexMeta Meta { get; }
    public UserSpaceFolderIndexState State { get; }
    public SemaphoreSlim WriteGate { get; } = new(1, 1);

    private UserSpaceWriter? _writer;

    /// <summary>The index's ONE writer, kept open over the pass and all its PDFs' batches (call it and use it only under
    /// <see cref="WriteGate"/>): the engine merges segments in the background while its writer is open, and closing the writer
    /// throws away the merges it has not finished. A writer per batch therefore never merged anything: every batch started the
    /// merge of all segments again and the index grew to many times its size until the merge at the end.</summary>
    public UserSpaceWriter Writer()
    {
        if (_writer is not null) return _writer;
        // a new writer stops the merge the engine runs by itself since the open: it is made up when the work runs dry, also
        // when this writer ends up committing nothing
        if (Engine.Index.BackgroundMergePending) NeedsMerge = true;
        return _writer = Engine.OpenWriter(0, threads: Math.Clamp(Environment.ProcessorCount / 2, 1, 2), lowPriority: true);
    }

    /// <summary>Closes the kept writer, if open (under <see cref="WriteGate"/>): what was not committed is dropped, the merges
    /// running now are cancelled (the finished ones stay).</summary>
    public void CloseWriter()
    {
        UserSpaceWriter? writer = _writer;
        _writer = null;
        writer?.Dispose();
    }

    /// <summary>Closes the writer and stops the merge the engine runs by itself on an opened index of several segments (under
    /// <see cref="WriteGate"/>): nothing writes the index from here on, and it is merged when its work next runs dry.</summary>
    public void StopMerging()
    {
        CloseWriter();
        if (!Engine.Index.BackgroundMergePending) return;
        Engine.Index.StopBackgroundMerge();
        NeedsMerge = true;
    }

    /// <summary>The index changed since it was last one segment: it is merged when its work runs dry and it is not held
    /// (<see cref="IsHeld"/>). Also set for a merge of the engine's own (it finishes at the open what an exit cut off) that was stopped.</summary>
    public volatile bool NeedsMerge;

    /// <summary>Its work is stopped for now: paused by the user, or its folder's drive is not connected.</summary>
    public bool IsHeld => PauseStop.IsCancellationRequested || VolumeStop.IsCancellationRequested;
    /// <summary>Cancels this index's running or queued pass (removing the folder, service shutdown).</summary>
    public CancellationTokenSource Cancellation { get; } = new();
    /// <summary>Cancelled when the folder's drive goes ("Safely remove" asked, or unplugged): the running pass and PDF reading stop;
    /// what was committed stays and the next connect goes on. A new one is made when the drive is back.</summary>
    public CancellationTokenSource VolumeStop = new();
    /// <summary>Cancelled while the user has paused the index: the running pass and PDF reading stop; what was committed stays.
    /// A new one is made on resume.</summary>
    public CancellationTokenSource PauseStop = new();
    /// <summary>Set once the folder is being removed: no pass or put starts on it any more.</summary>
    public volatile bool IsRemoved;
    /// <summary>1 = the next pass lists the whole folder (an indexed folder inside it was removed: its files move in). Set by
    /// the remove, taken (Interlocked) by the pass under the write gate, so a pass already running never overwrites it.</summary>
    public int RelistRequested;
    /// <summary>Passes taken up so far, counted as the phase leaves "queued", and how many of them ended (under <see cref="State"/>'s
    /// lock): who queues a pass now waits for the number <see cref="PassesStarted"/> + 1 to end.</summary>
    public long PassesStarted, PassesEnded;

    public UserSpaceFolderIndexState Snapshot()
    {
        lock (State)
            return new UserSpaceFolderIndexState
            {
                Folder = State.Folder, Phase = State.Phase, FilesChecked = State.FilesChecked, FilesToCheck = State.FilesToCheck,
                FilesIndexed = State.FilesIndexed, FilesFailed = State.FilesFailed, Documents = State.Documents,
                PdfsWaitingForText = State.PdfsWaitingForText, PdfsFailed = State.PdfsFailed, PdfFailures = State.PdfFailures, LastPassUtcMs = State.LastPassUtcMs, Error = State.Error,
                FmSidecarProblem = State.FmSidecarProblem, Paused = State.Paused,
            };
    }
}
