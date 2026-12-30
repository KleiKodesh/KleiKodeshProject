using System.Collections.Concurrent;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>What the page hears of one file while it is compressed. Wire type: the property names are payload keys.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfCompressFrame
{
    /// <summary><see cref="PdfCompressPhase"/> by name; <see cref="Page"/> of <see cref="Pages"/> in it (0: not known).</summary>
    public string Phase { get; set; } = "";
    public int Page { get; set; }
    public int Pages { get; set; }
    /// <summary>The last frame: what follows is set.</summary>
    public bool Done { get; set; }
    /// <summary><see cref="PdfCompressStatus"/> by name.</summary>
    public string? Status { get; set; }
    /// <summary>With Compressed: what commit, discard, confirm and undo are asked with.</summary>
    public string? JobId { get; set; }
    public long OriginalBytes { get; set; }
    public long ResultBytes { get; set; }
    public double SavedPercent { get; set; }
    public string? Error { get; set; }
}

/// <summary>Lossless compression for the page. <see cref="RunAsync"/> compresses and checks one file in a helper process
/// (<see cref="PdfCompressHelper"/>) and tells how far it is; when the page is gone or stops it, the helper is ended and its file deleted.
/// A good result then waits for <see cref="Commit"/> (the original kept as a backup until <see cref="Confirm"/> or <see cref="Undo"/>)
/// or <see cref="Discard"/>. One file at a time, so a folder never floods the disk or the processor.</summary>
public sealed class PdfCompressJobs
{
    private sealed class Job
    {
        public required string Original { get; init; }
        public required string Temp { get; init; }
        public required long OriginalLength { get; init; }
        public required DateTime OriginalWriteUtc { get; init; }
        public string? Backup;
        /// <summary>The compressed file as it was put in place.</summary>
        public long CommittedLength;
        public DateTime CommittedWriteUtc;
    }

    /// <summary>The page is asked how it goes this often: writing to it is also how a page that is gone, or a Stop, is noticed.</summary>
    private const int FrameMs = 250;
    /// <summary>The page answers a result at once (commit or discard); one that never does is gone.</summary>
    private static readonly TimeSpan AnswerWithin = TimeSpan.FromMinutes(1);

    private readonly ConcurrentDictionary<string, Job> _jobs = new();
    private readonly SemaphoreSlim _oneAtATime = new(0, 1);

    /// <summary>First, before any file is taken: what a service that was ended left beside the user's files.</summary>
    public PdfCompressJobs() => Task.Run(() =>
    {
        try { PdfCompressFiles.DeleteLeftTemps(); }
        catch (Exception exception) { HandledErrorLog.Report("PDF compression: looking for files left behind", exception); }
        finally { _oneAtATime.Release(); }
    });

    public async Task RunAsync(string original, Func<PdfCompressFrame, Task> write, CancellationToken cancel)
    {
        while (!await _oneAtATime.WaitAsync(FrameMs, cancel).ConfigureAwait(false))
            await write(new PdfCompressFrame { Phase = nameof(PdfCompressPhase.Waiting) }).ConfigureAwait(false);
        try
        {
            await RunOneAsync(original, write, cancel).ConfigureAwait(false);
        }
        finally { _oneAtATime.Release(); }
    }

    private async Task RunOneAsync(string original, Func<PdfCompressFrame, Task> write, CancellationToken cancel)
    {
        var file = new FileInfo(original);
        var job = new Job { Original = file.FullName, OriginalLength = file.Length, OriginalWriteUtc = file.LastWriteTimeUtc, Temp = PdfCompressFiles.TempPathFor(file.FullName) };
        string id = Guid.NewGuid().ToString("N");
        bool isKept = false;
        PdfCompressFiles.NoteTemp(job.Temp);
        try
        {
            PdfCompressResult result;
            using (var helper = new PdfCompressHelper(job.Original, job.Temp))
            {
                while (await Task.WhenAny(helper.Result, Task.Delay(FrameMs, cancel)).ConfigureAwait(false) != helper.Result)
                {
                    cancel.ThrowIfCancellationRequested();
                    var (phase, page, pages) = helper.Progress;
                    await write(new PdfCompressFrame { Phase = phase.ToString(), Page = page, Pages = pages, OriginalBytes = job.OriginalLength }).ConfigureAwait(false);
                }
                result = await helper.Result.ConfigureAwait(false);
            }
            bool isGood = result.Status == PdfCompressStatus.Compressed;
            if (isGood) _jobs[id] = job;
            await write(new PdfCompressFrame
            {
                Done = true, Status = result.Status.ToString(), JobId = isGood ? id : null, OriginalBytes = result.OriginalBytes, ResultBytes = result.ResultBytes,
                SavedPercent = result.SavedPercent, Error = result.Error,
            }).ConfigureAwait(false);
            isKept = isGood;
            if (isGood) _ = DiscardUnansweredAsync(id);
        }
        finally
        {
            if (!isKept)
            {
                _jobs.TryRemove(id, out _);
                PdfCompressFiles.Discard(job.Temp);
            }
        }
    }

    private async Task DiscardUnansweredAsync(string id)
    {
        await Task.Delay(AnswerWithin).ConfigureAwait(false);
        if (!_jobs.TryGetValue(id, out Job? job)) return;
        lock (job)
        {
            if (job.Backup is not null) return;
            try { PdfCompressFiles.Discard(job.Temp); }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { HandledErrorLog.Report($"PDF compression: deleting {job.Temp}", exception); }
            _jobs.TryRemove(id, out _);
        }
    }

    private Job Get(string id) => _jobs.TryGetValue(id, out Job? job) ? job : throw new KeyNotFoundException($"no compression job '{id}'");

    public void Commit(string id)
    {
        Job job = Get(id);
        lock (job)
        {
            if (job.Backup is not null) throw new InvalidOperationException("already in place");
            job.Backup = PdfCompressFiles.Commit(job.Original, job.Temp, job.OriginalLength, job.OriginalWriteUtc);
            var file = new FileInfo(job.Original);
            job.CommittedLength = file.Length;
            job.CommittedWriteUtc = file.LastWriteTimeUtc;
        }
    }

    public void Discard(string id)
    {
        Job job = Get(id);
        lock (job)
        {
            if (job.Backup is not null) throw new InvalidOperationException("already in place");
            PdfCompressFiles.Discard(job.Temp);
            _jobs.TryRemove(id, out _);
        }
    }

    public void Confirm(string id)
    {
        Job job = Get(id);
        lock (job)
        {
            PdfCompressFiles.ConfirmBackup(job.Backup ?? throw new InvalidOperationException("nothing to confirm"));
            _jobs.TryRemove(id, out _);
        }
    }

    /// <summary>Puts the original back. Refused when the file was saved since: that would throw the later edits away.</summary>
    public void Undo(string id)
    {
        Job job = Get(id);
        lock (job)
        {
            PdfCompressFiles.RestoreBackup(job.Backup ?? throw new InvalidOperationException("nothing to undo"), job.Original, job.CommittedLength, job.CommittedWriteUtc);
            _jobs.TryRemove(id, out _);
        }
    }

    /// <summary>PDFs in a folder (and its subfolders), for the batch option.</summary>
    public static List<string> ListFolder(string folder) =>
        Directory.EnumerateFiles(folder, "*.pdf", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, MatchCasing = MatchCasing.CaseInsensitive })
            .Where(p => !Path.GetFileName(p).StartsWith('.')).OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList();
}
