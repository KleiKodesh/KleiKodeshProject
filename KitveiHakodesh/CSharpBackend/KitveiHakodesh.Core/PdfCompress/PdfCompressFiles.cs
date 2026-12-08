using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>File handling around <see cref="PdfCompressor"/>: the result goes to a temp file beside
/// the original; after the caller's pdf.js verification, <see cref="Commit"/> moves the original to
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

    /// <summary>Compresses into a temp file beside <paramref name="original"/>. A result that is
    /// not at least <see cref="MinSavedPercent"/> smaller is deleted and reported as skipped.</summary>
    public static PdfCompressResult Prepare(string original)
    {
        PdfCompressNativeLoader.Use(NativeDirectory);
        string temp = TempPathFor(original);
        var r = PdfCompressor.Compress(original, temp);
        if (r.Status == PdfCompressStatus.Compressed && r.SavedPercent < MinSavedPercent)
        {
            Discard(temp);
            return r with { Status = PdfCompressStatus.SkippedSmallGain, OutputPath = null };
        }
        return r;
    }

    public static void Discard(string? temp)
    {
        if (!string.IsNullOrEmpty(temp) && File.Exists(temp)) File.Delete(temp);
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
        // Same volume: atomic swap. The viewer may still be reading the file (range requests):
        // a sharing violation gets a few short retries, then the error goes back whole.
        for (int attempt = 1; ; attempt++)
        {
            try { File.Replace(temp, original, null, ignoreMetadataErrors: true); return backup; }
            catch (IOException) when (attempt < 5) { Thread.Sleep(300 * attempt); }
            catch
            {
                File.Delete(backup); // original untouched: drop the copy, keep the temp for Discard
                throw;
            }
        }
    }

    /// <summary>The user confirmed the result: delete its backup.</summary>
    public static void ConfirmBackup(string backup)
    {
        if (!Path.GetFullPath(backup).StartsWith(Path.GetFullPath(BackupDirectory), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("not a compression backup", nameof(backup));
        if (File.Exists(backup)) File.Delete(backup);
    }

    /// <summary>Undo: put the backup back in place of the compressed file.</summary>
    public static void RestoreBackup(string backup, string original)
    {
        if (!File.Exists(backup)) throw new FileNotFoundException("backup missing", backup);
        File.Copy(backup, original, overwrite: true);
        File.Delete(backup);
    }
}
