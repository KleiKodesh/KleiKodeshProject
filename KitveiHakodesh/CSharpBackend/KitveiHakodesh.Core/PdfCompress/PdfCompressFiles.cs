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
        if (!IsAs(original, expectedOriginalLength, expectedWriteUtc)) throw Changed(original);
        if (!File.Exists(temp)) throw new FileNotFoundException("compressed file missing", temp);
        Directory.CreateDirectory(BackupDirectory);
        string backup = Path.Combine(BackupDirectory, DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N")[..6] + "-" + Path.GetFileName(original));
        try
        {
            File.Copy(original, backup);                       // backup first, original still in place
            SwapIfUnchanged(temp, original, expectedOriginalLength, expectedWriteUtc);
        }
        catch
        {
            // the backup goes only where the file itself is there
            if (!File.Exists(original) && File.Exists(backup)) File.Copy(backup, original);
            if (File.Exists(backup)) File.Delete(backup);
            throw;
        }
        AfterSwap(() => Discard(temp));      // its note (the file itself was moved)
        return backup;
    }

    private static bool IsAs(string path, long length, DateTime writeUtc)
    {
        var file = new FileInfo(path);
        return file.Exists && file.Length == length && file.LastWriteTimeUtc == writeUtc;
    }

    private static IOException Changed(string path) => new($"'{path}' changed since it was compressed; nothing replaced.");

    /// <summary>Puts <paramref name="from"/> in the place of <paramref name="to"/>, on the same volume, when that is still as expected. The file replaced is
    /// set aside under a name of its own, never dropped: a save that came at the last moment is seen in it and put back, and when Windows
    /// fails half way (ERROR_UNABLE_TO_MOVE_REPLACEMENT_2) it gets its name back. The viewer may still be reading the file (range requests): a sharing violation gets
    /// a few short retries, then the error goes back whole.</summary>
    private static void SwapIfUnchanged(string from, string to, long length, DateTime writeUtc)
    {
        string aside = TempPathFor(to);
        for (int attempt = 1; ; attempt++)
        {
            if (!IsAs(to, length, writeUtc)) throw Changed(to);
            try { File.Replace(from, to, aside, ignoreMetadataErrors: true); break; }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                if (!File.Exists(to) && File.Exists(aside)) File.Move(aside, to);
                if (attempt == 5 || exception is UnauthorizedAccessException) throw;
                Thread.Sleep(300 * attempt);
            }
        }
        if (!IsAs(aside, length, writeUtc))
        {
            File.Replace(aside, to, from, ignoreMetadataErrors: true);
            throw Changed(to);
        }
        AfterSwap(() => File.Delete(aside));
    }

    /// <summary>The files are in place: what is left to tidy up is reported when it fails, and undoes nothing.</summary>
    private static void AfterSwap(Action tidy)
    {
        try { tidy(); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { HandledErrorLog.Report("PDF compression: tidying up", exception); }
    }

    /// <summary>The user confirmed the result: delete its backup.</summary>
    public static void ConfirmBackup(string backup)
    {
        if (!Path.GetFullPath(backup).StartsWith(Path.GetFullPath(BackupDirectory), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("not a compression backup", nameof(backup));
        if (File.Exists(backup)) File.Delete(backup);
    }

    /// <summary>Undo: put the backup back in place of the compressed file, which must be as <see cref="Commit"/> left it (or gone).</summary>
    public static void RestoreBackup(string backup, string original, long expectedLength, DateTime expectedWriteUtc)
    {
        if (!File.Exists(backup)) throw new FileNotFoundException("backup missing", backup);
        bool isMissing = !File.Exists(original);
        if (!isMissing && !IsAs(original, expectedLength, expectedWriteUtc)) throw Changed(original);
        string temp = TempPathFor(original);
        NoteTemp(temp);
        try
        {
            File.Copy(backup, temp);
            if (isMissing) File.Move(temp, original);
            else SwapIfUnchanged(temp, original, expectedLength, expectedWriteUtc);
        }
        finally { AfterSwap(() => Discard(temp)); }
        AfterSwap(() => File.Delete(backup));
    }
}
