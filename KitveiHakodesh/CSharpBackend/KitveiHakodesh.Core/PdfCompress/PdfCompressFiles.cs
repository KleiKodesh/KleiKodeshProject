using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>File handling around <see cref="PdfCompressor"/>: the result goes to a temp file beside
/// the original; checked (<see cref="PdfCompressVerifier"/>), <see cref="Commit"/> moves the original to
/// a backup folder beside the app and puts the result in its place. Nothing is written outside
/// the original's folder and the app folder (AppFileLocator). Paths are .NET strings (UTF-16),
/// so Hebrew names work; qpdf receives them as UTF-8 and opens them wide.</summary>
public static class PdfCompressFiles
{
    public const double MinSavedPercent = 5;
    public const string BackupFolder = "pdf-compress-backup";

    public static string NativeDirectory => AppFileLocator.FindDirectory("PdfCompress")
        ?? Path.Combine(AppContext.BaseDirectory, "PdfCompress");

    public static string BackupDirectory => AppFileLocator.ResolveWritablePath(BackupFolder);

    public static string TempPathFor(string original) =>
        Path.Combine(Path.GetDirectoryName(original)!, "." + Path.GetFileNameWithoutExtension(original) + ".kkcompress-" + Guid.NewGuid().ToString("N")[..8] + ".pdf");

    /// <summary>Compresses into <paramref name="temp"/> and checks it against the original (in the helper process). Only a result at least
    /// <see cref="MinSavedPercent"/> smaller that shows no difference is left there; any other is deleted, and its status says why.</summary>
    public static PdfCompressResult Prepare(string original, string temp, Action<PdfCompressPhase, int, int> progress)
    {
        var watch = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            PdfCompressNativeLoader.Use(NativeDirectory);
            var r = PdfCompressor.Compress(original, temp, (page, pages) => progress(pages == 0 ? PdfCompressPhase.Writing : PdfCompressPhase.Compressing, page, pages));
            if (r.Status != PdfCompressStatus.Compressed) return r;
            if (r.SavedPercent < MinSavedPercent)
            {
                Discard(temp);
                return r with { Status = PdfCompressStatus.SkippedSmallGain, OutputPath = null };
            }
            string? difference = PdfCompressVerifier.FirstDifference(original, temp, (page, pages) => progress(PdfCompressPhase.Checking, page, pages));
            if (difference is null) return r with { ElapsedMs = watch.ElapsedMilliseconds };
            Discard(temp);
            return r with { Status = PdfCompressStatus.VerifyFailed, OutputPath = null, Error = difference };
        }
        catch (Exception exception)
        {
            Discard(temp);
            return new(PdfCompressStatus.Failed, 0, 0, 0, 0, watch.ElapsedMilliseconds, null, exception.ToString());
        }
    }

    /// <summary>Remembers a temp file beside the app until <see cref="Discard"/> or <see cref="Commit"/>: one left by a service that was ended is
    /// deleted by the next (<see cref="DeleteLeftTemps"/>).</summary>
    public static void NoteTemp(string temp)
    {
        Directory.CreateDirectory(BackupDirectory);
        File.WriteAllText(NoteOf(temp), temp);
    }

    private static string NoteOf(string temp) => Path.Combine(BackupDirectory, Path.GetFileNameWithoutExtension(temp)[^8..] + ".temp");

    public static void DeleteLeftTemps()
    {
        if (!Directory.Exists(BackupDirectory)) return;
        foreach (string note in Directory.GetFiles(BackupDirectory, "*.temp"))
        {
            try
            {
                string temp = File.ReadAllText(note);
                if (Path.GetFileName(temp).Contains(".kkcompress-", StringComparison.Ordinal)) File.Delete(temp);
                File.Delete(note);
            }
            catch (DirectoryNotFoundException) { File.Delete(note); }   // its folder is gone
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                HandledErrorLog.Report($"PDF compression: a temporary file left behind ({note})", exception);
            }
        }
    }

    public static void Discard(string temp)
    {
        if (File.Exists(temp)) File.Delete(temp);
        // the helper deletes the file, the service its note
        if (File.Exists(NoteOf(temp))) File.Delete(NoteOf(temp));
    }

    /// <summary>Verified: original -> backup folder, temp -> original's name. Returns the backup path.
    /// The original must be unchanged since <see cref="Prepare"/> (same length and write time).</summary>
    public static string Commit(string original, string temp, long expectedOriginalLength, DateTime expectedWriteUtc)
    {
        var fi = new FileInfo(original);
        if (!fi.Exists || fi.Length != expectedOriginalLength || fi.LastWriteTimeUtc != expectedWriteUtc)
            throw new IOException($"'{original}' changed since it was compressed; nothing replaced.");
        if (!File.Exists(temp)) throw new FileNotFoundException("compressed file missing", temp);
        Directory.CreateDirectory(BackupDirectory);
        string backup = Path.Combine(BackupDirectory, DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N")[..6] + "-" + fi.Name);
        File.Copy(original, backup);                       // backup first, original still in place
        try { Swap(temp, original); }
        catch
        {
            File.Delete(backup); // original untouched: drop the copy, keep the temp for Discard
            throw;
        }
        Discard(temp);           // its note (the file itself was moved)
        return backup;
    }

    /// <summary>Same volume: atomic. The viewer may still be reading the file (range requests): a sharing violation gets a few short
    /// retries, then the error goes back whole.</summary>
    private static void Swap(string from, string to)
    {
        for (int attempt = 1; ; attempt++)
        {
            try { File.Replace(from, to, null, ignoreMetadataErrors: true); return; }
            catch (IOException) when (attempt < 5) { Thread.Sleep(300 * attempt); }
        }
    }

    /// <summary>The user confirmed the result: delete its backup.</summary>
    public static void ConfirmBackup(string backup)
    {
        if (!Path.GetFullPath(backup).StartsWith(Path.GetFullPath(BackupDirectory), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("not a compression backup", nameof(backup));
        if (File.Exists(backup)) File.Delete(backup);
    }

    /// <summary>Undo: put the backup back in place of the compressed file, which must be as <see cref="Commit"/> left it.</summary>
    public static void RestoreBackup(string backup, string original, long expectedLength, DateTime expectedWriteUtc)
    {
        if (!File.Exists(backup)) throw new FileNotFoundException("backup missing", backup);
        var file = new FileInfo(original);
        if (!file.Exists || file.Length != expectedLength || file.LastWriteTimeUtc != expectedWriteUtc)
            throw new IOException($"'{original}' changed since it was compressed; the original stays in '{backup}'.");
        string temp = TempPathFor(original);
        try
        {
            NoteTemp(temp);
            File.Copy(backup, temp);
            Swap(temp, original);
        }
        finally { Discard(temp); }
        File.Delete(backup);
    }
}
