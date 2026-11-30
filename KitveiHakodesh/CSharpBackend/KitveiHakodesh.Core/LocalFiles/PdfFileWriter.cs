#nullable enable
using System;
using System.Globalization;
using System.IO;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// Writes a whole PDF to disk: the PDF viewer's Save / Save As and the page organizer's save.
///
/// Atomic: the bytes go to a temp file BESIDE the target (same folder, so the swap is a rename on
/// one volume and nothing is written outside the user's own folder), flushed, then swapped in
/// with File.Replace (or a move when the target does not exist yet). A crash or a full disk
/// mid-write leaves the original untouched. No .bak is kept: the swap already protects the
/// original, and a backup file next to every saved PDF would clutter the user's folders.
///
/// When the swap is refused because another reader holds the file without delete sharing
/// (e.g. the browser engine still streaming it), the temp file's bytes are copied over the
/// target in place instead - the same in-place write the outline autosave always did. If that
/// in-place write fails midway (the original may now be damaged), the complete temp copy is
/// kept under a visible "(unsaved ...)" name beside the target and the error names it.
///
/// Guards: a drive-letter or UNC path, a .pdf name, bytes that start with "%PDF-", and - for an
/// in-place save - a file that already exists. Callers (host / service) add their own
/// "this file was opened or picked by the user" check.
/// </summary>
public static class PdfFileWriter
{
    /// <summary>Returns null on success, else an error message.</summary>
    public static string? Write(string? path, byte[]? bytes, bool mustExist)
    {
        string? error = CheckTarget(ref path);
        if (error != null) return error;
        if (bytes is null || bytes.Length < 5 || bytes[0] != '%' || bytes[1] != 'P' || bytes[2] != 'D' || bytes[3] != 'F' || bytes[4] != '-')
            return "not a pdf";
        bool exists = File.Exists(path);
        if (mustExist && !exists) return "file not found";
        string temp = TempBeside(path!);
        // Deleted unless it became the only complete copy of the new bytes (failed in-place write).
        bool deleteTemp = true;
        try
        {
            using (var fs = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                fs.Write(bytes, 0, bytes.Length);
                fs.Flush(flushToDisk: true);
            }
            return SwapIn(temp, path!, exists, ref deleteTemp);
        }
        catch (Exception ex) { return ex.Message; }
        finally
        {
            if (deleteTemp)
                try { if (File.Exists(temp)) File.Delete(temp); } catch (Exception swallowed) { HandledErrorLog.Report("PdfFileWriter.Write", swallowed); /* best effort */ }
        }
    }

    /// <summary>
    /// Save As without the PDF's bytes travelling through the page: copy the open file
    /// (<paramref name="source"/>) on disk to <paramref name="path"/>, then write PDF.js's update
    /// section into the copy at <paramref name="offset"/> (PdfIncrementalSaveWriter rules; no tail =
    /// a plain copy). Atomic as <see cref="Write"/>: the copy is built in a temp file beside the
    /// target, then swapped in. Returns null on success, else an error message.
    /// </summary>
    public static string? CopyWithTail(string? source, string? path, long offset, byte[]? tail, byte[]? anchor, long? expectedLength)
    {
        string? error = CheckTarget(ref path);
        if (error != null) return error;
        string fullSource;
        try { fullSource = Path.GetFullPath(source ?? ""); } catch { return "invalid path"; }
        if (!File.Exists(fullSource)) return "file not found";
        bool hasTail = tail != null && tail.Length > 0;
        if (string.Equals(fullSource, path, StringComparison.OrdinalIgnoreCase))
            return hasTail ? PdfIncrementalSaveWriter.WriteTail(path, offset, tail, anchor, expectedLength) : null;
        bool exists = File.Exists(path);
        // Ends in .pdf: PdfIncrementalSaveWriter writes only into .pdf files.
        string temp = TempBeside(path!) + ".pdf";
        bool deleteTemp = true;
        try
        {
            File.Copy(fullSource, temp);
            if (hasTail)
            {
                string? tailError = PdfIncrementalSaveWriter.WriteTail(temp, offset, tail, anchor, expectedLength, journal: false);
                if (tailError != null) return tailError;
            }
            return SwapIn(temp, path!, exists, ref deleteTemp);
        }
        catch (Exception ex) { return ex.Message; }
        finally
        {
            if (deleteTemp)
                try { if (File.Exists(temp)) File.Delete(temp); } catch (Exception swallowed) { HandledErrorLog.Report("PdfFileWriter.CopyWithTail", swallowed); /* best effort */ }
        }
    }

    /// <summary>The target guards (a drive-letter or UNC path, a .pdf name, an existing folder);
    /// <paramref name="path"/> comes back in full form.</summary>
    private static string? CheckTarget(ref string? path)
    {
        // A drive-letter (C:\x.pdf) or UNC (\\server\share\x.pdf) path; relative and device
        // paths are refused. (No IsPathFullyQualified: this file is also compiled into the net48 host.)
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path)) return "invalid path";
        try { path = Path.GetFullPath(path!); } catch { return "invalid path"; }
        bool driveLetter = path.Length >= 3 && path[1] == ':' && path[2] == '\\';
        bool unc = path.Length > 2 && path[0] == '\\' && path[1] == '\\' && path[2] != '?' && path[2] != '.';
        if (!driveLetter && !unc) return "invalid path";
        if (!string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase)) return "not a pdf";
        string? folder = Path.GetDirectoryName(path);
        if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return "folder not found";
        return null;
    }

    /// <summary>A hidden temp name BESIDE the target (same folder: the swap is a rename on one volume).</summary>
    private static string TempBeside(string path) =>
        Path.Combine(Path.GetDirectoryName(path)!, "." + Path.GetFileName(path) + "." + Guid.NewGuid().ToString("N").Substring(0, 8) + ".saving");

    /// <summary>Swap the complete, flushed temp file in over (or as) the target.</summary>
    private static string? SwapIn(string temp, string path, bool exists, ref bool deleteTemp)
    {
        try { File.SetAttributes(temp, FileAttributes.Hidden); } catch (Exception swallowed) { HandledErrorLog.Report("PdfFileWriter.SwapIn", swallowed); /* cosmetic only */ }
        if (!exists)
        {
            File.Move(temp, path);
            File.SetAttributes(path, File.GetAttributes(path) & ~FileAttributes.Hidden);
            return null;
        }
        try
        {
            File.Replace(temp, path, null, ignoreMetadataErrors: true);
            return null;
        }
        catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
        {
            string? error = OverwriteInPlace(temp, path);
            if (error == null) return null;
            deleteTemp = false;
            return error + KeepRecoverableCopy(temp, path);
        }
    }

    /// <summary>The fallback when the target cannot be swapped: copy the (complete, flushed)
    /// temp file over it in place and cut it to the new length.</summary>
    private static string? OverwriteInPlace(string temp, string path)
    {
        try
        {
            byte[] bytes = File.ReadAllBytes(temp);
            using var fs = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
            fs.Seek(0, SeekOrigin.Begin);
            fs.Write(bytes, 0, bytes.Length);
            fs.SetLength(bytes.Length);
            fs.Flush(flushToDisk: true);
            return null;
        }
        catch (Exception ex) { return ex.Message; }
    }

    /// <summary>After a failed in-place write: give the complete temp copy a visible name next to
    /// the target and return the note that tells the user where it is.</summary>
    private static string KeepRecoverableCopy(string temp, string path)
    {
        try
        {
            string name = Path.GetFileNameWithoutExtension(path) + " (unsaved "
                + DateTime.Now.ToString("yyyy-MM-dd HHmmss", CultureInfo.InvariantCulture) + ").pdf";
            string kept = Path.Combine(Path.GetDirectoryName(path)!, name);
            File.Move(temp, kept);
            try { File.SetAttributes(kept, File.GetAttributes(kept) & ~FileAttributes.Hidden); } catch (Exception swallowed) { HandledErrorLog.Report("PdfFileWriter.KeepRecoverableCopy", swallowed); /* cosmetic only */ }
            return " - the new version is kept at: " + kept;
        }
        catch
        {
            return " - the new version is kept at: " + temp;
        }
    }
}
