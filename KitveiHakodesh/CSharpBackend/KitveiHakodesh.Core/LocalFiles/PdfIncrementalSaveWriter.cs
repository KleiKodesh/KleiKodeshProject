#nullable enable
using System;
using System.IO;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// Writes a PDF.js incremental save straight back into the open PDF file (the viewer's TOC
/// autosave). PDF.js's saveDocument() returns the bytes it LOADED followed by one incremental
/// section, so only that section travels: it is written at <c>offset</c> (= the loaded length)
/// and the file is cut right after it.
///
/// Why this shape:
///   • the bytes before <c>offset</c> never change, so the viewer that is still range-reading
///     the same file keeps getting the bytes it expects;
///   • every save in one viewer session REPLACES the previous section instead of stacking a
///     new one, so autosaving after each edit does not grow the file endlessly — a session adds
///     one section at most.
///
/// Guard: <c>anchor</c> is the last bytes the viewer loaded before <c>offset</c>. They must
/// still be on disk at the same place, or the file changed under the viewer (replaced,
/// re-downloaded) and writing would corrupt it. <c>expectedLength</c> (when given) is the length
/// the viewer loaded: the file must still be exactly that long, so bytes another tool appended
/// after the viewer loaded the file are never cut off.
/// </summary>
public static class PdfIncrementalSaveWriter
{
    /// <summary>Returns null on success, else an error message (nothing written).
    /// <paramref name="journal"/> false = the target is PdfFileWriter's own temp copy (.tmp), not the user's file.</summary>
    public static string? WriteTail(string? path, long offset, byte[]? tail, byte[]? anchor, long? expectedLength = null, bool journal = true)
    {
        // A drive-letter (C:\x.pdf) or UNC (\\server\share\x.pdf) path, as PdfFileWriter; relative
        // and device paths are refused. (No IsPathFullyQualified: also compiled into the net48 host.)
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path)) return "invalid path";
        try { path = Path.GetFullPath(path!); } catch { return "invalid path"; }
        bool driveLetter = path.Length >= 3 && path[1] == ':' && path[2] == '\\';
        bool unc = path.Length > 2 && path[0] == '\\' && path[1] == '\\' && path[2] != '?' && path[2] != '.';
        if (!driveLetter && !unc) return "invalid path";
        if (journal && !string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase)) return "not a pdf";
        if (tail is null || tail.Length == 0) return "nothing to write";
        if (anchor is null || anchor.Length == 0 || offset < anchor.Length) return "missing anchor";
        if (!File.Exists(path)) return "file not found";

        // A journal left by an earlier cut-short save is settled first (PdfSaveJournal): undone when it can be
        // undone exactly. One that no state of the file explains (the file was changed by another tool since)
        // does not stop this save: the checks below prove the file is what the viewer loaded, and the journal
        // is replaced by this save's own.
        bool doubted = journal && PdfSaveJournal.Recover(path) == PdfSaveRecoveryOutcome.Doubt;

        bool journaled = false;
        try
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
            if (fs.Length < offset) return "file changed on disk";
            if (expectedLength is long expected && (expected < offset || fs.Length != expected)) return "file changed on disk";

            byte[] onDisk = new byte[anchor.Length];
            fs.Seek(offset - anchor.Length, SeekOrigin.Begin);
            int read = 0;
            while (read < onDisk.Length)
            {
                int n = fs.Read(onDisk, read, onDisk.Length - read);
                if (n <= 0) return "file changed on disk";
                read += n;
            }
            for (int i = 0; i < onDisk.Length; i++)
                if (onDisk[i] != anchor[i]) return "file changed on disk";

            if (doubted) PdfSaveJournal.Discard(path);

            // Journal first (fsynced), then the write: a power cut in between leaves a journal that puts the original back.
            if (journal)
            {
                long original = fs.Length;
                if (original >= offset && original - offset <= PdfSaveJournal.MaxOldTailBytes)
                {
                    var oldTail = new byte[original - offset];
                    fs.Seek(offset, SeekOrigin.Begin);
                    int got = 0;
                    while (got < oldTail.Length)
                    {
                        int n = fs.Read(oldTail, got, oldTail.Length - got);
                        if (n <= 0) return "file changed on disk";
                        got += n;
                    }
                    journaled = PdfSaveJournal.Begin(path, offset, original, anchor, oldTail, tail);
                }
            }

            fs.Seek(offset, SeekOrigin.Begin);
            fs.Write(tail, 0, tail.Length);
            fs.SetLength(offset + tail.Length);
            fs.Flush(flushToDisk: true);
        }
        catch (Exception ex)
        {
            // The write failed part way: put the original back now, from the journal.
            if (journaled) PdfSaveJournal.RecoverOwn(path);
            return ex.Message;
        }

        // The file is closed and fsynced: the journal has done its job.
        if (journaled) PdfSaveJournal.Complete(path);
        return null;
    }
}
