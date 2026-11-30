#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>What a journal says about the file it guards, once the file is looked at.</summary>
public enum PdfSaveJournalVerdict
{
    /// <summary>The new section is fully on disk: the save completed; only the journal is left.</summary>
    Completed,
    /// <summary>The file is exactly as it was before the save began.</summary>
    Untouched,
    /// <summary>A half-written section: the original can be put back exactly.</summary>
    RollBack,
    /// <summary>The file is not in a state the journal explains: nothing is touched, the journal stays.</summary>
    Doubt,
}

/// <summary>What <see cref="PdfSaveJournal.Recover"/> did for one file.</summary>
public enum PdfSaveRecoveryOutcome
{
    /// <summary>No journal (or none for an existing file).</summary>
    None,
    /// <summary>The save had completed: the journal was deleted.</summary>
    Completed,
    /// <summary>The save never started writing: the journal was deleted.</summary>
    Untouched,
    /// <summary>A half-written save was undone: the file is as it was before.</summary>
    RolledBack,
    /// <summary>Not safe to decide: the file was not touched and the journal is kept.</summary>
    Doubt,
}

/// <summary>One journal: everything needed to put the file back exactly as it was.</summary>
public sealed class PdfSaveJournalEntry
{
    public string Path = "";
    /// <summary>Where the new section starts (the viewer's loaded length: bytes before it never change).</summary>
    public long Offset;
    public long OriginalLength;
    public long ExpectedNewLength;
    /// <summary>The bytes right before <see cref="Offset"/> (the writer's own anchor): proves the file is still the one saved into.</summary>
    public byte[] Anchor = new byte[0];
    /// <summary>The bytes from <see cref="Offset"/> to the original end (the app's previous section, which the save overwrites).</summary>
    public byte[] OldTail = new byte[0];
    /// <summary>SHA-256 of the new section.</summary>
    public byte[] NewTailSha = new byte[0];
}

/// <summary>
/// The in-place PDF save writes a section into the open file and cuts it after. A power cut in
/// the middle leaves a half-written section. Before it writes, the save records a small journal
/// beside the app (never beside the user's file, never in a temp or user folder): where the
/// section goes, the file's length, the bytes before that place and the bytes the write will
/// overwrite. The journal is fsynced first, deleted after the write is fsynced. When the app
/// next starts or opens that file, a journal still there means the save was cut short:
/// <see cref="Decide"/> says whether the save had completed, never began, can be undone exactly,
/// or is in doubt (then nothing is touched). Only the first three ever change or delete anything.
///
/// One file per target, named by a hash of the full path, under AppRootFolder's "pdf-save-journals":
/// AppRootFolder.Path is the app folder AppFileLocator.AppRoot returns, and the one resolver the
/// net48 host shares with Core (AppFileLocator itself is not compiled into the host).
/// </summary>
public static class PdfSaveJournal
{
    /// <summary>A previous section bigger than this is not journaled (the save still runs, unprotected).</summary>
    public const long MaxOldTailBytes = 64L * 1024 * 1024;

    // ── The decision (pure) ─────────────────────────────────────────────────

    /// <summary>
    /// What a journal means for the file as found: its length, the bytes before the section's
    /// place (null when they could not be read) and the SHA-256 of the bytes from that place to
    /// the end (null when not read). Never says RollBack unless the file is a state of this save.
    /// </summary>
    public static PdfSaveJournalVerdict Decide(PdfSaveJournalEntry e, long fileLength, byte[]? anchorOnDisk, byte[]? regionSha)
    {
        // Shorter than the section's place: not this file as it was.
        if (fileLength < e.Offset) return PdfSaveJournalVerdict.Doubt;
        // Longer than both the old and the new length: something else appended - never cut that off.
        if (fileLength > Math.Max(e.OriginalLength, e.ExpectedNewLength)) return PdfSaveJournalVerdict.Doubt;
        // The bytes before the section changed: another file or another tool.
        if (anchorOnDisk == null || !Same(anchorOnDisk, e.Anchor)) return PdfSaveJournalVerdict.Doubt;
        if (regionSha == null) return PdfSaveJournalVerdict.Doubt;
        if (fileLength == e.ExpectedNewLength && Same(regionSha, e.NewTailSha)) return PdfSaveJournalVerdict.Completed;
        if (fileLength == e.OriginalLength && Same(regionSha, Sha(e.OldTail))) return PdfSaveJournalVerdict.Untouched;
        return PdfSaveJournalVerdict.RollBack;
    }

    // ── Writing a journal (called by the save) ──────────────────────────────

    /// <summary>
    /// Records the journal before the write. True when it is on disk (fsynced); false when it could
    /// not be written (a read-only app folder): the caller then saves unprotected rather than not at all.
    /// </summary>
    public static bool Begin(string fullPath, long offset, long originalLength, byte[] anchor, byte[] oldTail, byte[] newTail)
    {
        if (oldTail.LongLength > MaxOldTailBytes) return false;
        // Held from here to Complete: a recovery of this file (another tab, window or app instance opening it)
        // finds the lock taken and leaves the journal alone instead of "undoing" a save that is still writing.
        FileStream? held = OpenLock(fullPath);
        if (held == null) return false;
        bool stored = false;
        try
        {
            var entry = new PdfSaveJournalEntry
            {
                Path = fullPath,
                Offset = offset,
                OriginalLength = originalLength,
                ExpectedNewLength = offset + newTail.LongLength,
                Anchor = anchor,
                OldTail = oldTail,
                NewTailSha = Sha(newTail),
            };
            string file = JournalFile(fullPath);
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(file)!);
            string tmp = file + ".tmp";
            using (var fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                byte[] text = Encoding.UTF8.GetBytes(Serialize(entry));
                fs.Write(text, 0, text.Length);
                fs.Flush(true);
            }
            if (File.Exists(file)) File.Delete(file);
            File.Move(tmp, file);
            lock (HeldGate) Held[fullPath] = held;
            stored = true;
            return true;
        }
        catch { return false; }
        finally { if (!stored) held.Dispose(); }
    }

    /// <summary>The write finished and was fsynced: the journal is not needed.</summary>
    public static void Complete(string fullPath)
    {
        try { File.Delete(JournalFile(fullPath)); } catch (Exception swallowed) { HandledErrorLog.Report("PdfSaveJournal.Complete", swallowed); /* a stale journal is resolved by Recover */ }
        ReleaseHeld(fullPath);
    }

    /// <summary>
    /// The save that wrote the journal failed part way: puts the original back now, from its own journal
    /// (the lock it holds is released at the end). Only for the saver's own failure path; every other
    /// caller uses <see cref="Recover"/>, which never touches a journal whose save is still running.
    /// </summary>
    public static PdfSaveRecoveryOutcome RecoverOwn(string fullPath)
    {
        try
        {
            string file = JournalFile(fullPath);
            if (!File.Exists(file)) return PdfSaveRecoveryOutcome.None;
            PdfSaveJournalEntry? entry = ReadEntry(file);
            return entry == null ? PdfSaveRecoveryOutcome.Doubt : Resolve(entry, file);
        }
        finally { ReleaseHeld(fullPath); }
    }

    /// <summary>
    /// A save is about to write into this file after its own checks passed (the bytes before the section
    /// are the ones the viewer loaded, the length is the one it saw): a journal that no state of the file
    /// explains (<see cref="PdfSaveRecoveryOutcome.Doubt"/>) belongs to a save that is long over, and the
    /// new save's own journal replaces it. Without this such a journal would refuse every later save.
    /// </summary>
    public static void Discard(string fullPath)
    {
        FileStream? lk = OpenLock(fullPath);
        if (lk == null) return; // another save of this file is running: its journal is not ours to remove
        try { File.Delete(JournalFile(fullPath)); } catch (Exception swallowed) { HandledErrorLog.Report("PdfSaveJournal.Discard", swallowed); /* the new save's journal replaces it */ }
        finally { lk.Dispose(); }
    }

    // ── Recovery (app start, every open of the file) ────────────────────────

    /// <summary>Checks and, where it is safe, resolves the journal of one file.</summary>
    public static PdfSaveRecoveryOutcome Recover(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return PdfSaveRecoveryOutcome.None;
        string full;
        try { full = System.IO.Path.GetFullPath(path!); } catch { return PdfSaveRecoveryOutcome.None; }
        string file = JournalFile(full);
        if (!File.Exists(file)) return PdfSaveRecoveryOutcome.None;
        // A save (this or another process, window or tab) holds the lock while it writes: that journal is alive.
        FileStream? lk = OpenLock(full);
        if (lk == null) return PdfSaveRecoveryOutcome.None;
        try
        {
            if (!File.Exists(file)) return PdfSaveRecoveryOutcome.None;
            PdfSaveJournalEntry? entry = ReadEntry(file);
            if (entry == null) return PdfSaveRecoveryOutcome.Doubt;
            return Resolve(entry, file);
        }
        finally { lk.Dispose(); }
    }

    /// <summary>Every journal on disk (app start): resolves each, returns what happened to the files that changed or need attention.</summary>
    public static List<KeyValuePair<string, PdfSaveRecoveryOutcome>> RecoverAll()
    {
        var results = new List<KeyValuePair<string, PdfSaveRecoveryOutcome>>();
        string folder;
        try { folder = JournalFolder(); if (!Directory.Exists(folder)) return results; } catch { return results; }
        foreach (string file in Directory.GetFiles(folder, "*.journal"))
        {
            PdfSaveJournalEntry? entry = ReadEntry(file);
            if (entry == null) continue; // unreadable: kept, reported when its file is opened
            FileStream? lk = OpenLock(entry.Path);
            if (lk == null) continue; // its save is running now
            PdfSaveRecoveryOutcome outcome;
            try { outcome = Resolve(entry, file); }
            finally { lk.Dispose(); }
            if (outcome == PdfSaveRecoveryOutcome.RolledBack || outcome == PdfSaveRecoveryOutcome.Doubt)
                results.Add(new KeyValuePair<string, PdfSaveRecoveryOutcome>(entry.Path, outcome));
        }
        return results;
    }

    /// <summary>Settles one journal against its file (the journal file is deleted unless the case is in doubt).</summary>
    public static PdfSaveRecoveryOutcome Resolve(PdfSaveJournalEntry e, string journalFile)
    {
        try
        {
            // The file is gone: nothing to protect.
            if (!File.Exists(e.Path)) { File.Delete(journalFile); return PdfSaveRecoveryOutcome.None; }
            using var fs = new FileStream(e.Path, FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
            long length = fs.Length;
            byte[]? anchorOnDisk = null;
            byte[]? regionSha = null;
            long regionBytes = length - e.Offset;
            if (length >= e.Offset && e.Offset >= e.Anchor.Length && regionBytes <= MaxOldTailBytes && length <= Math.Max(e.OriginalLength, e.ExpectedNewLength))
            {
                anchorOnDisk = ReadRange(fs, e.Offset - e.Anchor.Length, e.Anchor.Length);
                byte[]? region = ReadRange(fs, e.Offset, (int)regionBytes);
                if (region != null) regionSha = Sha(region);
            }
            switch (Decide(e, length, anchorOnDisk, regionSha))
            {
                case PdfSaveJournalVerdict.Completed:
                    File.Delete(journalFile);
                    return PdfSaveRecoveryOutcome.Completed;
                case PdfSaveJournalVerdict.Untouched:
                    File.Delete(journalFile);
                    return PdfSaveRecoveryOutcome.Untouched;
                case PdfSaveJournalVerdict.RollBack:
                    fs.Seek(e.Offset, SeekOrigin.Begin);
                    fs.Write(e.OldTail, 0, e.OldTail.Length);
                    fs.SetLength(e.Offset + e.OldTail.Length);
                    fs.Flush(true);
                    File.Delete(journalFile);
                    return PdfSaveRecoveryOutcome.RolledBack;
                default:
                    return PdfSaveRecoveryOutcome.Doubt;
            }
        }
        catch { return PdfSaveRecoveryOutcome.Doubt; }
    }

    // ── Storage ─────────────────────────────────────────────────────────────

    // ── The lock of a running save ──────────────────────────────────────────

    private static readonly object HeldGate = new object();
    private static readonly Dictionary<string, FileStream> Held = new Dictionary<string, FileStream>(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// An exclusive handle on the target's lock file, or null when another holder has it. The OS frees it
    /// when its holder ends, so a crash never leaves a lock behind; the file goes away when it is closed.
    /// </summary>
    private static FileStream? OpenLock(string fullPath)
    {
        try
        {
            Directory.CreateDirectory(JournalFolder());
            return new FileStream(JournalFile(fullPath) + ".lock", FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.DeleteOnClose);
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    private static void ReleaseHeld(string fullPath)
    {
        FileStream? lk;
        lock (HeldGate)
        {
            if (!Held.TryGetValue(fullPath, out lk)) return;
            Held.Remove(fullPath);
        }
        try { lk.Dispose(); } catch (Exception swallowed) { HandledErrorLog.Report("PdfSaveJournal.ReleaseHeld", swallowed); /* closing a lock file */ }
    }

    private static string JournalFolder() => System.IO.Path.Combine(AppRootFolder.Path, "pdf-save-journals");

    /// <summary>One file per target: a hash of the full path (case-insensitive, as Windows paths are).</summary>
    public static string JournalFile(string fullPath)
    {
        byte[] hash;
        using (var sha = SHA256.Create()) hash = sha.ComputeHash(Encoding.UTF8.GetBytes(fullPath.ToLowerInvariant()));
        var name = new StringBuilder();
        for (int i = 0; i < 16; i++) name.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
        return System.IO.Path.Combine(JournalFolder(), name + ".journal");
    }

    public static string Serialize(PdfSaveJournalEntry e)
    {
        var sb = new StringBuilder();
        sb.Append("v1\n");
        sb.Append("path=").Append(e.Path).Append('\n');
        sb.Append("offset=").Append(e.Offset.ToString(CultureInfo.InvariantCulture)).Append('\n');
        sb.Append("originalLength=").Append(e.OriginalLength.ToString(CultureInfo.InvariantCulture)).Append('\n');
        sb.Append("expectedNewLength=").Append(e.ExpectedNewLength.ToString(CultureInfo.InvariantCulture)).Append('\n');
        sb.Append("anchor=").Append(Convert.ToBase64String(e.Anchor)).Append('\n');
        sb.Append("newTailSha=").Append(Convert.ToBase64String(e.NewTailSha)).Append('\n');
        sb.Append("oldTail=").Append(Convert.ToBase64String(e.OldTail)).Append('\n');
        sb.Append("time=").Append(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)).Append('\n');
        sb.Append("end\n");
        return sb.ToString();
    }

    /// <summary>The journal as written, or null when it is not complete (never a half-read journal acted on).</summary>
    public static PdfSaveJournalEntry? Parse(string text)
    {
        try
        {
            var values = new Dictionary<string, string>();
            string[] lines = text.Split('\n');
            if (lines.Length == 0 || lines[0] != "v1") return null;
            bool ended = false;
            for (int i = 1; i < lines.Length; i++)
            {
                if (lines[i] == "end") { ended = true; break; }
                int eq = lines[i].IndexOf('=');
                if (eq > 0) values[lines[i].Substring(0, eq)] = lines[i].Substring(eq + 1);
            }
            if (!ended) return null;
            var e = new PdfSaveJournalEntry
            {
                Path = values["path"],
                Offset = long.Parse(values["offset"], CultureInfo.InvariantCulture),
                OriginalLength = long.Parse(values["originalLength"], CultureInfo.InvariantCulture),
                ExpectedNewLength = long.Parse(values["expectedNewLength"], CultureInfo.InvariantCulture),
                Anchor = Convert.FromBase64String(values["anchor"]),
                NewTailSha = Convert.FromBase64String(values["newTailSha"]),
                OldTail = Convert.FromBase64String(values["oldTail"]),
            };
            if (e.Path.Length == 0 || e.Offset < e.Anchor.Length || e.OriginalLength != e.Offset + e.OldTail.LongLength) return null;
            return e;
        }
        catch { return null; }
    }

    private static PdfSaveJournalEntry? ReadEntry(string file)
    {
        try { return Parse(File.ReadAllText(file, Encoding.UTF8)); } catch { return null; }
    }

    private static byte[]? ReadRange(FileStream fs, long start, int count)
    {
        if (start < 0 || count < 0) return null;
        var buffer = new byte[count];
        fs.Seek(start, SeekOrigin.Begin);
        int read = 0;
        while (read < count)
        {
            int n = fs.Read(buffer, read, count - read);
            if (n <= 0) return null;
            read += n;
        }
        return buffer;
    }

    private static byte[] Sha(byte[] data)
    {
        using var sha = SHA256.Create();
        return sha.ComputeHash(data);
    }

    private static bool Same(byte[] a, byte[] b)
    {
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
        return true;
    }
}
