#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using KitveiHakodesh.Core.Common;
using Microsoft.Win32.SafeHandles;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// The rules for serving a local HTML page's folder (the WebView2 host's LocalFileHandler runs them).
///
/// ONE ORIGIN PER FOLDER. Each opened folder is shown on an origin of its own, http://kitvei-pages-&lt;n&gt;, taken
/// from a fixed pool (<see cref="HtmlPageHostPool"/>) and kept for that folder across runs. So localStorage,
/// IndexedDB, cookies, caches and the frame's DOM are the browser's own and apart per folder: a page cannot
/// reach another folder's data or frames, nor the app (a different origin again).
///
/// A page's origin serves only its folder: the pages' service worker (vue-frontend/public/khs-pages) passes each
/// request of http://kitvei-pages-&lt;n&gt;/&lt;path&gt; to http://kitvei-localhtml-&lt;n&gt;/&lt;path&gt;, which the host answers from
/// the folder that holds slot n - and only for the Origin http://kitvei-pages-&lt;n&gt;. No address names a folder.
/// </summary>
public static class LocalHtmlPages
{
    /// <summary>A page origin's host name: kitvei-pages-&lt;slot&gt;.</summary>
    public const string PagesHostPrefix = "kitvei-pages-";

    /// <summary>The host the service worker of slot n reads its folder from: kitvei-localhtml-&lt;slot&gt;.</summary>
    public const string ServedHostPrefix = "kitvei-localhtml-";

    public static string PagesHost(int slot) => PagesHostPrefix + slot;
    public static string PagesOrigin(int slot) => "http://" + PagesHost(slot);
    public static string ServedHost(int slot) => ServedHostPrefix + slot;

    /// <summary>The slot of a host name with <paramref name="prefix"/> ("kitvei-pages-7" -> 7), or -1.</summary>
    public static int SlotOf(string host, string prefix, int poolSize)
    {
        if (host == null || !host.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return -1;
        string digits = host.Substring(prefix.Length);
        if (digits.Length == 0 || digits.Length > 4 || (digits.Length > 1 && digits[0] == '0')) return -1;
        foreach (char c in digits) if (c < '0' || c > '9') return -1;
        int slot = int.Parse(digits, System.Globalization.CultureInfo.InvariantCulture);
        return slot < poolSize ? slot : -1;
    }

    /// <summary>
    /// The Content-Security-Policy of every response a page origin gets (documents and subresources, set by the
    /// host and kept by the service worker). Reasons:
    /// - 'self' is the page's own origin only: every kitvei-* host, the app (http://kitveihakodesh-app) and plain
    ///   http: sites are left out, so a page cannot frame, fetch or post to them.
    /// - frame-src / child-src 'self': nested frames of the page's own files only. No https: - local pages are
    ///   documents and addins; an outside embed would open a hole (https://kiwix-app is an app host on https:).
    /// - Scripts, styles, images, fonts, media may still come from https: (CDN links in exported pages); inline
    ///   and eval stay allowed because local pages use them freely.
    /// - object-src 'none', base-uri 'self', form-action 'self'.
    /// </summary>
    public const string ContentSecurityPolicy =
        "default-src 'self' https: data: blob: 'unsafe-inline' 'unsafe-eval'; " +
        "connect-src 'self' https:; " +
        "frame-src 'self'; child-src 'self'; worker-src 'self' blob:; " +
        "object-src 'none'; base-uri 'self'; form-action 'self'";

    /// <summary>
    /// The full path of the file <paramref name="localPath"/> (a URL's decoded path) means in
    /// <paramref name="folder"/>, or null when it is outside the folder or is not a file there (a lexical check;
    /// <see cref="OpenContained"/> also checks the real target).
    /// </summary>
    public static string? Resolve(string folder, string localPath)
    {
        if (string.IsNullOrEmpty(folder) || localPath == null) return null;
        string relative = localPath.TrimStart('/', '\\').Replace('/', '\\');
        if (relative.Length == 0) return null;
        // ':' would make Path.Combine take a drive or a stream (C:..., file.txt:stream).
        if (relative.IndexOf(':') >= 0) return null;
        string full, root;
        try
        {
            full = Path.GetFullPath(Path.Combine(folder, relative));
            root = Path.GetFullPath(folder);
        }
        catch { return null; }
        if (!IsUnder(full, root)) return null;
        return File.Exists(full) ? full : null;
    }

    /// <summary>
    /// Opens the file <paramref name="localPath"/> means in <paramref name="folder"/> for reading, or null when it
    /// is outside the folder, missing, or - through a symbolic link or junction anywhere on its path - really lies
    /// outside the folder's own real location. The check runs on the OPENED handle's final path, so the file
    /// cannot be swapped between the check and the read.
    /// </summary>
    public static FileStream? OpenContained(string folder, string localPath, out string? full)
    {
        full = Resolve(folder, localPath);
        if (full == null) return null;
        string? realRoot = FinalPath(folder, directory: true);
        if (realRoot == null) { full = null; return null; }
        FileStream? stream = null;
        try
        {
            stream = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 64 * 1024, FileOptions.SequentialScan);
            string? real = FinalPath(stream.SafeFileHandle);
            if (real != null && IsUnder(real, realRoot)) return stream;
        }
        catch (Exception swallowed) { HandledErrorLog.Report("LocalHtmlPages.OpenContained", swallowed); }
        stream?.Dispose();
        full = null;
        return null;
    }

    private static bool IsUnder(string path, string root)
    {
        if (!root.EndsWith("\\", StringComparison.Ordinal)) root += "\\";
        return path.StartsWith(root, StringComparison.OrdinalIgnoreCase);
    }

    // ── The real (final) path of a file or folder, links resolved ──────────────────────────────────────

    private const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    private const uint OPEN_EXISTING = 3;
    private const uint FILE_SHARE_ALL = 7;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    // A char[] buffer (blittable with CharSet.Unicode), not a StringBuilder: no marshalling stub, fine under AOT.
    // DllImport rather than LibraryImport: this file is also compiled into the net48 host (KitveiHakodeshLib).
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, [Out] char[] path, uint size, uint flags);

    /// <summary>The final path of a file or folder (every link on the way followed), or null.</summary>
    public static string? FinalPath(string path, bool directory)
    {
        using (SafeFileHandle handle = CreateFileW(path, 0, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, directory ? FILE_FLAG_BACKUP_SEMANTICS : 0, IntPtr.Zero))
            return handle.IsInvalid ? null : FinalPath(handle);
    }

    private static string? FinalPath(SafeFileHandle handle)
    {
        var buffer = new char[1024];
        uint n = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Length, 0);
        if (n == 0) return null;
        if (n >= buffer.Length)
        {
            buffer = new char[n + 1];
            n = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Length, 0);
            if (n == 0 || n >= buffer.Length) return null;
        }
        string s = new string(buffer, 0, (int)n);
        if (s.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + s.Substring(8);
        if (s.StartsWith(@"\\?\", StringComparison.Ordinal)) return s.Substring(4);
        return s;
    }

    /// <summary>
    /// Can a folder be shown by a plain folder mapping (the browser decides the charset itself)? Yes when the opened
    /// file's head is UTF-8 (BOM, or valid UTF-8 - a sequence cut at the end of the head is fine) or declares its
    /// charset. An old page in a legacy code page (windows-1255) with no declaration needs the host's charset
    /// detection, so that folder stays on the service-worker route.
    /// </summary>
    public static bool CanServeNatively(byte[] head, bool truncated)
    {
        if (head.Length >= 3 && head[0] == 0xEF && head[1] == 0xBB && head[2] == 0xBF) return true;
        if (head.Length >= 2 && ((head[0] == 0xFF && head[1] == 0xFE) || (head[0] == 0xFE && head[1] == 0xFF))) return true;
        bool ascii = true;
        foreach (byte b in head) if (b >= 0x80) { ascii = false; break; }
        if (ascii) return true; // nothing the charset could change
        string latin = Encoding.ASCII.GetString(head); // non-ASCII bytes become ?, "charset=" is ASCII
        if (System.Text.RegularExpressions.Regex.IsMatch(latin, @"charset\s*=", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return true;
        // Valid UTF-8, allowing an incomplete sequence at the very end (the head is cut).
        int i = 0, n = head.Length;
        while (i < n)
        {
            byte b = head[i];
            int len = b < 0x80 ? 1 : b >= 0xC2 && b <= 0xDF ? 2 : b >= 0xE0 && b <= 0xEF ? 3 : b >= 0xF0 && b <= 0xF4 ? 4 : 0;
            if (len == 0) return false;
            if (i + len > n) return truncated; // a sequence cut by the end of a head, not by the end of the file
            for (int k = 1; k < len; k++) if ((head[i + k] & 0xC0) != 0x80) return false;
            i += len;
        }
        return true;
    }

    public static bool IsHtml(string path)
    {
        string ext = Path.GetExtension(path);
        return ext.Equals(".html", StringComparison.OrdinalIgnoreCase) || ext.Equals(".htm", StringComparison.OrdinalIgnoreCase)
            || ext.Equals(".xhtml", StringComparison.OrdinalIgnoreCase);
    }
}

/// <summary>
/// The fixed pool of page origins (http://kitvei-pages-0 .. -&lt;size-1&gt;) and which folder holds each, saved beside
/// the app (html-page-hosts.json, in the app root folder). A folder keeps its slot across runs, so its storage
/// stays its own; never do two folders share one.
///
/// Every slot is in one of three states:
/// - assigned: a folder holds it (and its browser data);
/// - free: no folder, and its origin's data is known to be cleared;
/// - dirty: no folder, but its origin may still hold data (a folder gave it up, or the file was missing or
///   unreadable). A dirty slot is given out only after the host clears its data and checks it (<see cref="MarkFree"/>).
///
/// Every change re-reads and re-writes the file under a named mutex, so two app processes on one app folder
/// never give one slot to two folders.
/// </summary>
public sealed class HtmlPageHostPool
{
    /// <summary>
    /// How many page origins exist. Each is one exact host in the browser's secure-origin list (wildcards are
    /// not accepted there) and one folder mapping per view, so it is fixed at startup. 64 folders open or
    /// recently used is far beyond what a reader keeps (addins plus a few exported books); past it, the least
    /// recently used folder gives its origin up (and its data). Cost: ~1.4 KB of browser arguments and 64 cheap
    /// mapping calls per window.
    /// </summary>
    public const int DefaultSize = 64;

    public const string FileName = "html-page-hosts.json";

    // Lease: the process that has the slot's folder open now (pid + process start time, so a reused pid of a dead
    // process is not taken for the owner). Another process never clears a slot a live process holds.
    private sealed class Slot { public string? Folder; public long LastUsed; public bool Dirty; public int LeasePid; public long LeaseStart; }

    private static readonly int OwnPid = System.Diagnostics.Process.GetCurrentProcess().Id;
    private static readonly long OwnStart = ProcessStart(OwnPid);

    /// <summary>The start time of a running process, or 0 when it is not running (or cannot be read).</summary>
    private static long ProcessStart(int pid)
    {
        try { using (var p = System.Diagnostics.Process.GetProcessById(pid)) return p.StartTime.ToUniversalTime().Ticks; }
        catch (Exception) { return 0; }
    }

    private static bool LeasedByOtherLiveProcess(Slot s) =>
        s.LeasePid != 0 && !(s.LeasePid == OwnPid && s.LeaseStart == OwnStart) && ProcessStart(s.LeasePid) == s.LeaseStart && s.LeaseStart != 0;

    private readonly string _file;
    private readonly string _mutexName;

    public int Size { get; }

    public HtmlPageHostPool(string file, int size)
    {
        if (size < 1 || size > 1000) throw new ArgumentOutOfRangeException(nameof(size));
        _file = file;
        Size = size;
        _mutexName = "KitveiHakodesh.HtmlPageHosts." + Hash(Path.GetFullPath(file).ToUpperInvariant());
    }

    /// <summary>The pool of this app folder (beside the app, never in TEMP / AppData).</summary>
    /// <summary>
    /// The pool of one browser profile (<paramref name="profile"/>: the WebView2 user data folder's name) in this app
    /// folder. Per profile because the data a slot holds lives in a profile: the desktop app and the Word pane use
    /// different ones, and a clear in one never clears the other. Beside the app (AppRootFolder = AppFileLocator.AppRoot,
    /// which is not linked into the net48 host), never in TEMP / AppData.
    /// </summary>
    public static HtmlPageHostPool ForApp(int size, string profile)
    {
        var safe = new StringBuilder();
        foreach (char c in profile ?? "") safe.Append(char.IsLetterOrDigit(c) || c == '-' || c == '_' ? c : '_');
        string name = safe.Length == 0 ? FileName : "html-page-hosts-" + safe + ".json";
        return new HtmlPageHostPool(Path.Combine(AppRootFolder.Path, name), size);
    }

    /// <summary>The key a folder is known by: its full path, no trailing separator, case-insensitive.</summary>
    public static string FolderKey(string folder) => Path.GetFullPath(folder).TrimEnd('\\', '/');

    /// <summary>
    /// The slot of <paramref name="folder"/>: the one it holds, else a free one now given to it. -1 when no slot
    /// is free (the host then clears one: <see cref="PickToClear"/>, <see cref="MarkFree"/>).
    /// </summary>
    public int Acquire(string folder)
    {
        string key = FolderKey(folder);
        return Update(slots =>
        {
            int found = -1;
            for (int i = 0; i < slots.Length; i++)
                if (string.Equals(slots[i].Folder, key, StringComparison.OrdinalIgnoreCase)) { found = i; break; }
            if (found < 0)
                for (int i = 0; i < slots.Length; i++)
                    if (slots[i].Folder == null && !slots[i].Dirty) { found = i; slots[i].Folder = key; break; }
            if (found >= 0) { slots[found].LastUsed = DateTime.UtcNow.Ticks; slots[found].LeasePid = OwnPid; slots[found].LeaseStart = OwnStart; }
            return found;
        });
    }

    /// <summary>The number of free (cleared, unassigned) slots.</summary>
    public int FreeCount() => Update(slots => { int n = 0; foreach (var s in slots) if (s.Folder == null && !s.Dirty) n++; return n; }, save: false);

    /// <summary>
    /// A slot whose data must be cleared next, made dirty now (its folder, if any, gives it up): a dirty slot
    /// first, else the least recently used folder that <paramref name="inUse"/> does not hold open. -1: none.
    /// </summary>
    public int PickToClear(Func<int, bool> inUse)
    {
        return Update(slots =>
        {
            for (int i = 0; i < slots.Length; i++) if (slots[i].Folder == null && slots[i].Dirty && !inUse(i) && !LeasedByOtherLiveProcess(slots[i])) return i;
            int oldest = -1;
            for (int i = 0; i < slots.Length; i++)
                if (slots[i].Folder != null && !inUse(i) && !LeasedByOtherLiveProcess(slots[i]) && (oldest < 0 || slots[i].LastUsed < slots[oldest].LastUsed)) oldest = i;
            if (oldest >= 0) { slots[oldest].Folder = null; slots[oldest].Dirty = true; slots[oldest].LeasePid = 0; slots[oldest].LeaseStart = 0; }
            return oldest;
        });
    }

    /// <summary>This process closed the slot's folder: its lease ends (the folder keeps the slot).</summary>
    public void EndLease(int slot) => Update(slots =>
    {
        if (slot >= 0 && slot < slots.Length && slots[slot].LeasePid == OwnPid && slots[slot].LeaseStart == OwnStart)
        { slots[slot].LeasePid = 0; slots[slot].LeaseStart = 0; }
        return 0;
    });

    /// <summary>The slot's data was cleared and checked: it may be given out.</summary>
    public void MarkFree(int slot) => Update(slots =>
    {
        if (slot >= 0 && slot < slots.Length && slots[slot].Folder == null) slots[slot].Dirty = false;
        return 0;
    });

    /// <summary>The folder slot <paramref name="slot"/> holds, or null.</summary>
    public string? FolderOf(int slot) => Update(slots => slot >= 0 && slot < slots.Length ? slots[slot].Folder : null, save: false);

    // ── File ───────────────────────────────────────────────────────────────────────────────────────────

    private T Update<T>(Func<Slot[], T> change, bool save = true)
    {
        using (var mutex = new Mutex(false, _mutexName))
        {
            bool owned = false;
            try
            {
                try { owned = mutex.WaitOne(TimeSpan.FromSeconds(10)); }
                catch (AbandonedMutexException) { owned = true; }
                if (!owned) throw new IOException("html page hosts file is locked");
                Slot[] slots = Load();
                T result = change(slots);
                if (save) Save(slots);
                return result;
            }
            finally { if (owned) mutex.ReleaseMutex(); }
        }
    }

    /// <summary>
    /// The saved slots. A missing or unreadable file makes EVERY slot dirty (an origin may hold an earlier
    /// folder's data); a folder listed twice keeps only its most recent slot, the other turns dirty.
    /// </summary>
    private Slot[] Load()
    {
        var slots = new Slot[Size];
        for (int i = 0; i < Size; i++) slots[i] = new Slot { Dirty = true };
        try
        {
            if (!File.Exists(_file)) return slots;
            using (var doc = JsonDocument.Parse(File.ReadAllText(_file, Encoding.UTF8)))
            {
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("slots", out var list) || list.ValueKind != JsonValueKind.Array)
                    return slots;
                var parsed = new Slot[Size];
                int n = 0;
                foreach (var item in list.EnumerateArray())
                {
                    if (n >= Size) break;
                    var s = new Slot { Dirty = true };
                    if (item.ValueKind == JsonValueKind.Object)
                    {
                        if (item.TryGetProperty("folder", out var f) && f.ValueKind == JsonValueKind.String && f.GetString()!.Length > 0)
                        { s.Folder = f.GetString(); s.Dirty = false; }
                        else if (item.TryGetProperty("dirty", out var d) && d.ValueKind == JsonValueKind.False) s.Dirty = false;
                        if (item.TryGetProperty("used", out var u) && u.ValueKind == JsonValueKind.Number && u.TryGetInt64(out long used)) s.LastUsed = used;
                        if (item.TryGetProperty("pid", out var lp) && lp.ValueKind == JsonValueKind.Number && lp.TryGetInt32(out int pid)
                            && item.TryGetProperty("pidStart", out var ls) && ls.ValueKind == JsonValueKind.Number && ls.TryGetInt64(out long start))
                        { s.LeasePid = pid; s.LeaseStart = start; }
                    }
                    parsed[n++] = s;
                }
                for (int i = 0; i < n; i++) slots[i] = parsed[i];
                // A folder in two slots: the most recent keeps it.
                var byFolder = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                for (int i = 0; i < Size; i++)
                {
                    string? folder = slots[i].Folder;
                    if (folder == null) continue;
                    if (byFolder.TryGetValue(folder, out int other))
                    {
                        int loser = slots[other].LastUsed >= slots[i].LastUsed ? i : other;
                        slots[loser].Folder = null; slots[loser].Dirty = true;
                        if (loser == other) byFolder[folder] = i;
                    }
                    else byFolder[folder] = i;
                }
            }
        }
        catch (Exception)
        {
            for (int i = 0; i < Size; i++) slots[i] = new Slot { Dirty = true };
        }
        return slots;
    }

    private void Save(Slot[] slots)
    {
        string? dir = Path.GetDirectoryName(_file);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        string json;
        using (var stream = new MemoryStream())
        {
            using (var w = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = true }))
            {
                w.WriteStartObject();
                w.WriteStartArray("slots");
                foreach (var s in slots)
                {
                    w.WriteStartObject();
                    if (s.Folder != null) w.WriteString("folder", s.Folder);
                    else w.WriteBoolean("dirty", s.Dirty);
                    w.WriteNumber("used", s.LastUsed);
                    if (s.LeasePid != 0) { w.WriteNumber("pid", s.LeasePid); w.WriteNumber("pidStart", s.LeaseStart); }
                    w.WriteEndObject();
                }
                w.WriteEndArray();
                w.WriteEndObject();
            }
            json = Encoding.UTF8.GetString(stream.ToArray());
        }
        string temp = _file + ".tmp";
        File.WriteAllText(temp, json, new UTF8Encoding(false));
        if (File.Exists(_file)) File.Replace(temp, _file, null);
        else File.Move(temp, _file);
    }

    private static string Hash(string text)
    {
        using (var sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(text));
            var hex = new StringBuilder(16);
            for (int i = 0; i < 8; i++) hex.Append(hash[i].ToString("x2"));
            return hex.ToString();
        }
    }
}
