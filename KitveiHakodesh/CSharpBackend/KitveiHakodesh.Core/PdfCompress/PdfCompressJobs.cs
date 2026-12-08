using System.Collections.Concurrent;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>Background compression jobs, polled by the page: Start -> Status (until Done) ->
/// the page reads both files, verifies with pdf.js -> Commit (or Discard) -> Confirm (or Undo).
/// One job per file; jobs run one at a time so a batch never floods the disk or CPU.</summary>
public sealed class PdfCompressJobs
{
    public sealed class Job
    {
        public required string Id { get; init; }
        public required string Original { get; init; }
        public long OriginalLength { get; init; }
        public DateTime OriginalWriteUtc { get; init; }
        public volatile bool Done;
        public PdfCompressResult? Result;
        public string? Backup;
        public string? Error;
    }

    readonly ConcurrentDictionary<string, Job> _jobs = new();
    readonly SemaphoreSlim _oneAtATime = new(1, 1);

    public Job Start(string original)
    {
        var fi = new FileInfo(original);
        var job = new Job { Id = Guid.NewGuid().ToString("N"), Original = fi.FullName, OriginalLength = fi.Length, OriginalWriteUtc = fi.LastWriteTimeUtc };
        _jobs[job.Id] = job;
        _ = Task.Run(async () =>
        {
            await _oneAtATime.WaitAsync().ConfigureAwait(false);
            try { job.Result = PdfCompressFiles.Prepare(job.Original); }
            catch (Exception ex) { job.Error = ex.ToString(); }
            finally { job.Done = true; _oneAtATime.Release(); }
        });
        return job;
    }

    public Job Get(string? id) =>
        id != null && _jobs.TryGetValue(id, out var j) ? j : throw new KeyNotFoundException($"no compression job '{id}'");

    /// <summary>Bytes of the original or of the compressed temp file, for the pdf.js check.</summary>
    public byte[] Read(string id, bool result)
    {
        var j = Get(id);
        string path = result ? j.Result?.OutputPath ?? throw new InvalidOperationException("no compressed file") : j.Original;
        return File.ReadAllBytes(path);
    }

    public string Commit(string id)
    {
        var j = Get(id);
        string temp = j.Result?.OutputPath ?? throw new InvalidOperationException("no compressed file");
        j.Backup = PdfCompressFiles.Commit(j.Original, temp, j.OriginalLength, j.OriginalWriteUtc);
        return j.Backup;
    }

    public void Discard(string id)
    {
        var j = Get(id);
        PdfCompressFiles.Discard(j.Result?.OutputPath);
        _jobs.TryRemove(id, out _);
    }

    public void Confirm(string id)
    {
        var j = Get(id);
        if (j.Backup != null) PdfCompressFiles.ConfirmBackup(j.Backup);
        _jobs.TryRemove(id, out _);
    }

    public void Undo(string id)
    {
        var j = Get(id);
        if (j.Backup == null) throw new InvalidOperationException("nothing to undo");
        PdfCompressFiles.RestoreBackup(j.Backup, j.Original);
        _jobs.TryRemove(id, out _);
    }

    /// <summary>PDFs in a folder (and its subfolders), for the batch option.</summary>
    public static List<string> ListFolder(string folder) =>
        Directory.EnumerateFiles(folder, "*.pdf", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, MatchCasing = MatchCasing.CaseInsensitive })
            .Where(p => !Path.GetFileName(p).StartsWith('.')).OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList();
}
