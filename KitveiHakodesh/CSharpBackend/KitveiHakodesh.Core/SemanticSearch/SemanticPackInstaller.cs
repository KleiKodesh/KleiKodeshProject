using System.Formats.Tar;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using MessagePack;
using ZstdSharp;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>Progress of a pack download / install.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticPackProgress
{
    /// <summary>idle, listing, downloading, verifying, unpacking, staged, installed, failed, cancelled, uptodate, none, removed, damaged (the installed pack's files were found so).</summary>
    public string Phase { get; set; } = "idle";
    public long Done { get; set; }
    public long Total { get; set; }
    public string Tag { get; set; } = "";
    public string? Error { get; set; }
    /// <summary>Why an install failed: the code the tab words (fullTextSearch.semantic.folder.error.*).</summary>
    public string? ErrorCode { get; set; }
    /// <summary>True when the new pack waits for the next start (the old one was in use).</summary>
    public bool NeedsRestart { get; set; }
}

/// <summary>
/// Downloads Pardes's pack (or a small update of the installed one) into a folder of the user's choice
/// (default <see cref="SemanticPackLocation.AppFolder"/>): resumable download, sha256 of the release, unpacked
/// into <c>.staging</c>, checked (every file against the checksum the pack carries), then swapped in. When the old
/// pack is in use the swap waits for the next start; a failed swap puts the old folders back, and one cut short (a
/// crash, a power cut) is finished or undone at the next start (<see cref="ApplyPending"/>).
/// </summary>
/// <param name="http">Downloads the pack.</param>
/// <param name="folder">The folder the pack goes to.</param>
/// <param name="automatic">Not asked for by the user: a small update that turns out damaged is not followed by the whole pack.</param>
/// <param name="cancelledByUser">True when the user cancelled: the half-done download is then deleted. Any other end (the
/// service stops, the network goes) keeps it, and the next install goes on from it.</param>
public sealed class SemanticPackInstaller(HttpClient http, string folder, Func<bool>? cancelledByUser = null, bool automatic = false)
{
    private const string StagingName = ".staging";
    private const string DownloadName = ".download";
    private const string OldName = ".old";
    private const string RemovedName = ".removed";
    private const string FailedName = ".failed-pack.json";
    private const string PendingMarker = "pending-swap";
    private const string UpdateInfoName = "pardes-update.json";
    private const string LockName = ".install.lock";
    private const int Buffer = 1 << 20;

    private readonly HttpClient _http = http;
    private readonly string _folder = folder;

    /// <summary>Called between the steps of a swap, with the step's name (a test ends the swap there, as a crash does).</summary>
    internal static Action<string>? SwapStep;

    /// <summary>Downloads and installs <paramref name="release"/>; an update asset is used when it fits the installed pack.</summary>
    public async Task InstallAsync(SemanticPackRelease release, SemanticPackStatus installed, bool swapNow,
        Action<SemanticPackProgress> report, CancellationToken ct)
    {
        try
        {
            await DownloadAndInstallAsync(release, installed, swapNow, report, ct).ConfigureAwait(false);
            ForgetFailed(_folder);
        }
        catch (Exception e) when (release.Folder == null && e is InvalidDataException or NotSupportedException)
        {
            RememberFailed(release);
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            if (cancelledByUser?.Invoke() == true) TryDelete(Path.Combine(_folder, DownloadName));
            throw;
        }
    }

    /// <summary>
    /// The release whose files did not pass their check here (or that this version does not read), kept beside the pack, so it
    /// is not downloaded again by itself every day: its tag and files' sha256, and the app's version (another one tries again).
    /// The user's own click tries it whenever they want.
    /// </summary>
    private void RememberFailed(SemanticPackRelease release)
    {
        try { File.WriteAllText(Path.Combine(_folder, FailedName), FailedKey(release)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { KitveiHakodesh.Core.Common.HandledErrorLog.Report("semantic pack: failed release not noted", e); }
    }

    private static string FailedKey(SemanticPackRelease release) => JsonSerializer.Serialize(new FailedPackJson
    {
        tag = release.Tag, sha256 = [.. release.Bundle.Concat(release.Updates.OrderBy(u => u.Key).Select(u => u.Value)).Select(a => a.Sha256 ?? "")],
        app = System.Reflection.Assembly.GetEntryAssembly()?.GetName().Version?.ToString() ?? "",
    }, SemanticJsonContext.Default.FailedPackJson);

    /// <summary>True when this very release failed its check in <paramref name="folder"/> (<see cref="RememberFailed"/>).</summary>
    public static bool HasFailed(string folder, SemanticPackRelease release)
    {
        try
        {
            string file = Path.Combine(folder, FailedName);
            return File.Exists(file) && string.Equals(File.ReadAllText(file), FailedKey(release), StringComparison.Ordinal);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
    }

    private static void ForgetFailed(string folder)
    {
        try { File.Delete(Path.Combine(folder, FailedName)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } // it names a release that is no longer the newest
    }

    /// <summary>The code the tab words for a failed check or install (fullTextSearch.semantic.folder.error.*):
    /// network, noSpace, damaged, needsAppUpdate, a refusal's own code, or failed (its text is for the log).</summary>
    public static string CodeOf(Exception e) => e switch
    {
        SemanticRefusedException refused => refused.Code,
        HttpRequestException or OperationCanceledException or TimeoutException => "network", // (HttpClient's timeout is a cancel)
        SemanticNoSpaceException => "noSpace",
        // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
        IOException { HResult: unchecked((int)0x80070070) or unchecked((int)0x80070027) } => "noSpace",
        IOException { InnerException: System.Net.Sockets.SocketException or HttpRequestException } or HttpIOException => "network",
        InvalidDataException => "damaged",
        NotSupportedException => "needsAppUpdate",
        _ => "failed",
    };

    private async Task DownloadAndInstallAsync(SemanticPackRelease release, SemanticPackStatus installed, bool swapNow,
        Action<SemanticPackProgress> report, CancellationToken ct)
    {
        var p = new SemanticPackProgress { Tag = release.Tag };
        Directory.CreateDirectory(_folder);
        if (release.Folder != null)
        {
            CheckSpace(release.BundleBytes * 2);
            p.Phase = "verifying"; report(p);
            foreach (var asset in release.Bundle)
                await CheckFileAsync(Path.Combine(release.Folder, asset.Name), asset, ct).ConfigureAwait(false);
            PlaceArchive([.. release.Bundle.Select(a => Path.Combine(release.Folder, a.Name))], null, release.Pack, release.Library, swapNow, p, report, ct);
            return;
        }
        if (SemanticSearchLibrary.IsManaged(installed, _folder) && installed is { Fits: true, Pack: > 0 }
            && release.Updates.TryGetValue(installed.Pack, out var update))
        {
            try
            {
                string[] file = await DownloadAsync(release, [update], 2, p, report, ct).ConfigureAwait(false);
                PlaceArchive(file, installed, release.Pack, release.Library, swapNow, p, report, ct);
                return;
            }
            // The update is of another model than the installed vectors, or a file of the installed pack is damaged: an update
            // keeps those files, so the whole pack is downloaded in its place - when the user asked: never gigabytes by itself.
            catch (InvalidDataException e) when (!automatic) { KitveiHakodesh.Core.Common.HandledErrorLog.Report("semantic pack update " + release.Tag, e); }
        }
        string[] bundle = await DownloadAsync(release, release.Bundle, 3, p, report, ct).ConfigureAwait(false);
        PlaceArchive(bundle, null, release.Pack, release.Library, swapNow, p, report, ct);
    }

    /// <summary>Downloads an archive of the release, whole or in its parts (going on from what is there), and checks each
    /// file against the release's sha256. <paramref name="room"/>: the free space asked for, in sizes of the archive.</summary>
    private async Task<string[]> DownloadAsync(SemanticPackRelease release, IReadOnlyList<SeforimLibraryReleaseAsset> assets, int room,
        SemanticPackProgress p, Action<SemanticPackProgress> report, CancellationToken ct)
    {
        string downloads = Path.Combine(_folder, DownloadName);
        Directory.CreateDirectory(downloads);
        long total = assets.Sum(a => a.Size), before = 0;
        CheckSpace(total * room);
        var files = new string[assets.Count];
        for (int i = 0; i < files.Length; i++)
        {
            files[i] = await DownloadOneAsync(release, assets[i], downloads, before, total, p, report, ct).ConfigureAwait(false);
            before += assets[i].Size;
        }
        return files;
    }

    private async Task<string> DownloadOneAsync(SemanticPackRelease release, SeforimLibraryReleaseAsset asset, string downloads,
        long before, long total, SemanticPackProgress p, Action<SemanticPackProgress> report, CancellationToken ct)
    {
        string part = Path.Combine(downloads, asset.Name + ".part");
        p.Phase = "downloading"; p.Done = before; p.Total = total; report(p);
        var downloader = new SeforimLibraryResumableFileDownload(_http);
        long lastReport = 0;
        await downloader.DownloadAsync(release.Tag, asset, part, part + ".resume.json", (done, size) =>
        {
            if (done - lastReport < (8 << 20) && done != size) return;
            lastReport = done; p.Done = before + done; report(p);
        }, ct).ConfigureAwait(false);

        p.Phase = "verifying"; p.Done = 0; report(p);
        try { await CheckFileAsync(part, asset, ct).ConfigureAwait(false); }
        catch (InvalidDataException) { File.Delete(part); File.Delete(part + ".resume.json"); throw; }
        return part;
    }

    /// <summary>The file has the size and the sha256 (when published) its release gives, or <see cref="InvalidDataException"/>.</summary>
    private static async Task CheckFileAsync(string file, SeforimLibraryReleaseAsset asset, CancellationToken ct)
    {
        if (new FileInfo(file).Length != asset.Size)
            throw new InvalidDataException($"{asset.Name}: {new FileInfo(file).Length} bytes, the release says {asset.Size}");
        if (asset.Sha256 == null) return;
        string sha = await SeforimLibraryFileChecksum.Sha256Async(file, (d, t) => { }, ct).ConfigureAwait(false);
        if (!string.Equals(sha, asset.Sha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"{asset.Name}: sha256 {sha}, the release says {asset.Sha256}");
    }

    /// <summary>
    /// Unpacks a downloaded (or the user's own) archive into staging, checks it and puts it in place.
    /// <paramref name="updated"/>: the installed pack a small update is for (its model folder's other files are copied, its
    /// index stays); null: a whole pack. The archive goes when it was unpacked, or when it is damaged; never the user's own.
    /// </summary>
    private void PlaceArchive(string[] archive, SemanticPackStatus? updated, int pack, string library, bool swapNow,
        SemanticPackProgress p, Action<SemanticPackProgress> report, CancellationToken ct)
    {
        string staging = Path.Combine(_folder, StagingName);
        string downloads = Path.GetFullPath(Path.Combine(_folder, DownloadName)) + Path.DirectorySeparatorChar;
        void DropArchive()
        {
            foreach (string file in archive.Where(f => Path.GetFullPath(f).StartsWith(downloads, StringComparison.OrdinalIgnoreCase)))
            {
                File.Delete(file);
                File.Delete(file + ".resume.json");
            }
        }
        p.Phase = "unpacking"; p.Done = 0; p.Total = 0; report(p);
        // A swap cut short left a folder of the pack aside only: finished (or undone) first, so the old pack is never lost here.
        bool Aside(string n) => Directory.Exists(Path.Combine(_folder, OldName, n)) && !Directory.Exists(Path.Combine(_folder, n));
        if (Folders.Any(Aside)) TrySwap(_folder);
        ClearPending(_folder); // a pack staged before is the folder this one fills
        TryDelete(staging);
        // Left by an earlier swap (its files were in use then): from here on what is in .old was put there by this swap.
        foreach (string n in Folders.Where(n => Directory.Exists(Path.Combine(_folder, OldName, n)) && !Aside(n)))
            Directory.Delete(Path.Combine(_folder, OldName, n), true);
        TryDelete(Path.Combine(_folder, RemovedName));
        try
        {
            Directory.CreateDirectory(staging);
            string model = Path.Combine(staging, SemanticPackLocation.ModelDirName);
            try
            {
                if (updated != null) ApplyDelta(archive, staging, updated, ct);
                else Unpack(archive, staging, null, ct);
                if (!Directory.Exists(model)) throw new InvalidDataException("No model in the pack");
                p.Phase = "verifying"; report(p);
                // Once, here: nothing of it is read again when the pack opens.
                Verify(staging, updated, ct);
            }
            catch (NotSupportedException) { DropArchive(); throw; } // whole, and of a format this version does not read
            catch (Exception e) when (SemanticPackLocation.IsDamage(e))
            {
                DropArchive();
                throw e as InvalidDataException ?? new InvalidDataException(e.Message, e);
            }
            // Every file has its checksum: what the model fails with now is damage only when it says so (not a moment with no
            // memory; the archive then stays, and the next install goes on from it).
            try { using (SemanticQueryModel.Open(model, null)) { } }
            catch (NotSupportedException) { DropArchive(); throw; }
            catch (Exception e) when (SemanticPackLocation.IsFormatError(e))
            {
                DropArchive();
                throw e as InvalidDataException ?? new InvalidDataException(e.Message, e);
            }
            File.WriteAllText(Path.Combine(model, SemanticPackLocation.PackInfoName),
                JsonSerializer.Serialize(new PackInfoJson { pack = pack, library = library }, SemanticJsonContext.Default.PackInfoJson));
            File.WriteAllText(Path.Combine(model, SemanticPackLocation.InstalledByAppMarkName),
                "This pack was installed by Kitvei Hakodesh, which updates and removes it.");
        }
        catch
        {
            TryDelete(staging); // half unpacked: never to be put in place
            throw;
        }

        // The marker first: from here on a stop at any moment is finished at the next start.
        // It names the folders the swap is of (a small update has no index).
        File.WriteAllLines(Path.Combine(_folder, PendingMarker), ["staged", .. Folders.Where(n => Directory.Exists(Path.Combine(staging, n)))]);
        DropArchive();
        SwapStep?.Invoke("marked");
        if (swapNow && TrySwap(_folder)) { p.Phase = "installed"; report(p); return; }
        if (!File.Exists(Path.Combine(_folder, PendingMarker)))
            throw new IOException("Another app installed its own pack in " + _folder + " meanwhile; it is not replaced");
        p.Phase = "staged"; p.NeedsRestart = true; report(p);
    }

    /// <summary>At start, before any pack is opened: puts a staged pack in place, and finishes (or undoes) a swap that was
    /// cut short, whatever step it stopped at.</summary>
    public static void ApplyPending(string folder)
    {
        if (!SwapIsOpen(folder)) return;
        IDisposable? gate;
        try { gate = TryLockFolder(folder); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return; } // tried again at the next start
        if (gate == null) return; // another window is installing here: its own install swaps
        using var held = gate;
        // (another window may have put the pack in place while this one waited for the folder)
        if (SwapIsOpen(folder)) TrySwap(folder);
    }

    /// <summary>A pack waits to be put in place, or a swap was cut short: its marker is there, or (versions that marked it
    /// only afterwards) the old pack is still aside while the live one lacks a folder.</summary>
    private static bool SwapIsOpen(string folder) =>
        File.Exists(Path.Combine(folder, PendingMarker))
        || Folders.Any(n => Directory.Exists(Path.Combine(folder, OldName, n)) && !Directory.Exists(Path.Combine(folder, n)));

    private static readonly string[] Folders = [SemanticPackLocation.IndexDirName, SemanticPackLocation.ModelDirName];

    /// <summary>The folders the open swap is of, as its marker names them; both when it names none (a half state of an earlier
    /// version of the app). What <c>.old</c> holds of another folder is an earlier swap's, and never comes back.</summary>
    private static string[] FoldersOfSwap(string folder)
    {
        string marker = Path.Combine(folder, PendingMarker);
        string[] named = File.Exists(marker) ? [.. Folders.Intersect(File.ReadAllLines(marker))] : [];
        return named.Length > 0 ? named : Folders;
    }

    /// <summary>
    /// Holds <paramref name="folder"/> for one install: a lock file no other process can open while it is held (two
    /// windows of the app, or the app and its service, would otherwise write the same download and staging folders).
    /// Null when another process holds it. The file goes when it is closed; one left by a crash is not locked.
    /// </summary>
    public static IDisposable? TryLockFolder(string folder)
    {
        Directory.CreateDirectory(folder);
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                return new FileStream(Path.Combine(folder, LockName), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1,
                    FileOptions.DeleteOnClose);
            }
            // Held by another process: a sharing (or lock) violation.
            catch (IOException e) when ((e.HResult & 0xFFFF) is 32 or 33) { return null; }
            // The last holder's file is still being deleted (a scanner kept a handle open): a moment later it is gone.
            catch (UnauthorizedAccessException) when (attempt < 10) { Thread.Sleep(100); }
            // No file may be made in the folder itself (a drive root allows only subfolders): installs as before, unlocked.
            catch (UnauthorizedAccessException) { return NoLock.Instance; }
        }
    }

    private sealed class NoLock : IDisposable
    {
        public static readonly NoLock Instance = new();
        public void Dispose() { }
    }

    /// <summary>True when <paramref name="release"/> (its pack and library release) is staged in <paramref name="folder"/>
    /// for the next start.</summary>
    public static bool IsStaged(string folder, SemanticPackRelease release)
    {
        try
        {
            string info = Path.Combine(folder, StagingName, SemanticPackLocation.ModelDirName, SemanticPackLocation.PackInfoName);
            if (!File.Exists(Path.Combine(folder, PendingMarker)) || !File.Exists(info)) return false;
            var staged = JsonSerializer.Deserialize(File.ReadAllText(info), SemanticJsonContext.Default.PackInfoJson);
            return staged != null && staged.pack == release.Pack && string.Equals(staged.library, release.Library, StringComparison.Ordinal);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { return false; }
    }

    /// <summary>The installer's own work folders in <paramref name="folder"/> (downloads, staging, old pack).</summary>
    public static string[] WorkDirs(string folder) =>
        [Path.Combine(folder, DownloadName), Path.Combine(folder, StagingName), Path.Combine(folder, OldName), Path.Combine(folder, RemovedName)];

    /// <summary>The work folders with something of a pack in them (another app's folder of the same name is not ours).</summary>
    public static string[] Leftovers(string folder)
    {
        try
        {
            return WorkDirs(folder).Where(d => Directory.Exists(d)
                && Directory.EnumerateFileSystemEntries(d).Any(e => Path.GetFileName(e).StartsWith("pardes", StringComparison.Ordinal))).ToArray();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return []; }
    }

    /// <summary>
    /// Deletes our pack in <paramref name="folder"/> (<paramref name="pack"/>: false = only what failed installs left) and the
    /// work folders; the caller holds the folder. Everything is moved into one work folder first, which takes a moment and fails
    /// as long as a file is in use: a removal cut short leaves no half pack in place, only files the tab's Remove deletes.
    /// Returns the bytes freed.
    /// </summary>
    internal static long Remove(string folder, bool pack)
    {
        string removed = Path.Combine(folder, RemovedName);
        string live(string n) => Path.Combine(folder, n);
        string[] left = Leftovers(folder);
        long freed = left.Sum(BytesOf);
        // Cut short between the two folders: the model, with our mark, is in the work folder, and its index still in place.
        if (!Directory.Exists(live(SemanticPackLocation.ModelDirName)) && Directory.Exists(live(SemanticPackLocation.IndexDirName))
            && SemanticPackLocation.IsInstalledByApp(Path.Combine(removed, SemanticPackLocation.ModelDirName)))
        {
            freed += BytesOf(live(SemanticPackLocation.IndexDirName));
            Directory.Delete(live(SemanticPackLocation.IndexDirName), true);
        }
        if (Directory.Exists(removed)) Directory.Delete(removed, true); // a removal cut short
        // First the swap that waits: it would put a pack in place at the next start.
        ClearPending(folder);
        ForgetFailed(folder);
        Directory.CreateDirectory(removed);
        if (pack)
        {
            freed += Folders.Sum(n => BytesOf(live(n)));
            // The model first (its mark says whose the rest is); an index in use brings it back.
            Directory.Move(live(SemanticPackLocation.ModelDirName), Path.Combine(removed, SemanticPackLocation.ModelDirName));
            try { Directory.Move(live(SemanticPackLocation.IndexDirName), Path.Combine(removed, SemanticPackLocation.IndexDirName)); }
            catch
            {
                Directory.Move(Path.Combine(removed, SemanticPackLocation.ModelDirName), live(SemanticPackLocation.ModelDirName));
                throw;
            }
        }
        foreach (string dir in left.Where(d => d != removed)) Directory.Move(dir, Path.Combine(removed, "pardes" + Path.GetFileName(dir)));
        Directory.Delete(removed, true);
        return freed;
    }

    private static long BytesOf(string dir) =>
        Directory.Exists(dir) ? new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) : 0;

    /// <summary>Drops a staged swap (its staging folder is gone).</summary>
    public static void ClearPending(string folder)
    {
        string marker = Path.Combine(folder, PendingMarker);
        if (File.Exists(marker)) File.Delete(marker);
    }

    /// <summary>
    /// Puts the staged folders in place: the live ones aside to <c>.old</c>, index then model, the staged ones in, model
    /// then index - so the live folder never holds an index without its model, and our mark tells whose the rest is. Each
    /// step looks at what is there, so a swap cut short at any of them goes on from it. On a failure (a file in use) puts
    /// back what this swap moved (never what an earlier one left in <c>.old</c>) and returns false; the marker stays for the next start. Another app's pack that came meanwhile is
    /// never replaced: ours is dropped, marker and all.
    /// </summary>
    private static bool TrySwap(string folder)
    {
        string staging = Path.Combine(folder, StagingName), old = Path.Combine(folder, OldName);
        string Live(string n) => Path.Combine(folder, n);
        if (SemanticPackLocation.HoldsAnotherAppsPack(folder))
        {
            TryDelete(staging); TryDelete(old);
            ClearPending(folder);
            return false;
        }
        string[] folders = FoldersOfSwap(folder);
        try
        {
            Directory.CreateDirectory(old);
            foreach (string n in folders)
            {
                if (!Directory.Exists(Path.Combine(staging, n)) || !Directory.Exists(Live(n))) continue;
                if (Directory.Exists(Path.Combine(old, n))) Directory.Delete(Path.Combine(old, n), true); // left by an earlier swap
                Directory.Move(Live(n), Path.Combine(old, n));
                SwapStep?.Invoke("aside " + n);
            }
            foreach (string n in folders.Reverse())
            {
                if (!Directory.Exists(Path.Combine(staging, n))) continue;
                Directory.Move(Path.Combine(staging, n), Live(n));
                SwapStep?.Invoke("in " + n);
            }
            // Nothing staged for a folder that is only aside (the staging was lost): the old one comes back.
            foreach (string n in folders)
                if (!Directory.Exists(Live(n)) && Directory.Exists(Path.Combine(old, n))) Directory.Move(Path.Combine(old, n), Live(n));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            foreach (string n in folders)
            {
                if (!Directory.Exists(Path.Combine(old, n))) continue;
                if (Directory.Exists(Live(n)) && !Directory.Exists(Path.Combine(staging, n))) Step(() => Directory.Move(Live(n), Path.Combine(staging, n)));
                if (!Directory.Exists(Live(n))) Step(() => Directory.Move(Path.Combine(old, n), Live(n)));
            }
            return false;
        }
        TryDelete(old);
        SwapStep?.Invoke("old deleted");
        TryDelete(staging);
        ClearPending(folder);
        return true;

        static void Step(Action move)
        {
            try { move(); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }

    private static void TryDelete(string dir)
    {
        try { if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    private void CheckSpace(long needed)
    {
        var drive = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(_folder))!);
        if (drive.AvailableFreeSpace < needed)
            throw new SemanticNoSpaceException($"Not enough free space in {_folder}: {needed >> 20} MB needed, {drive.AvailableFreeSpace >> 20} MB free");
    }

    /// <summary>Free bytes on the folder's drive.</summary>
    public static long FreeBytes(string folder)
    {
        try { return new DriveInfo(Path.GetPathRoot(Path.GetFullPath(folder))!).AvailableFreeSpace; }
        catch (ArgumentException) { return -1; }
        catch (IOException) { return -1; }
    }

    private static void Unpack(string[] archive, string target, Func<TarEntry, bool>? first, CancellationToken ct)
    {
        using var file = new JoinedFiles(archive);
        using var zstd = new DecompressionStream(file, Buffer);
        using var tar = new TarReader(zstd);
        string root = Path.GetFullPath(target) + Path.DirectorySeparatorChar;
        bool firstSeen = false;
        TarEntry? entry;
        while ((entry = tar.GetNextEntry()) != null)
        {
            ct.ThrowIfCancellationRequested();
            if (!firstSeen) { firstSeen = true; if (first != null && !first(entry)) continue; }
            string name = entry.Name.Replace('\\', '/').TrimStart('/');
            if (name.StartsWith("./", StringComparison.Ordinal)) name = name[2..];
            if (name.Length == 0) continue;
            string path = Path.GetFullPath(Path.Combine(target, name));
            if (!path.StartsWith(root, StringComparison.Ordinal)) throw new InvalidDataException("Unsafe path in pack: " + name);
            if (entry.EntryType == TarEntryType.Directory) { Directory.CreateDirectory(path); continue; }
            if (entry.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile)) continue;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            entry.ExtractToFile(path, overwrite: true);
        }
    }

    private static void ApplyDelta(string[] archive, string staging, SemanticPackStatus installed, CancellationToken ct)
    {
        UpdateInfoJson? info = null;
        Unpack(archive, staging, e =>
        {
            if (!string.Equals(e.Name, UpdateInfoName, StringComparison.Ordinal) || e.DataStream == null)
                throw new InvalidDataException("Not a pack update");
            info = JsonSerializer.Deserialize(e.DataStream, SemanticJsonContext.Default.UpdateInfoJson);
            if (info == null || info.from != installed.Pack)
                throw new InvalidDataException($"An update of pack {info?.from}; installed: pack {installed.Pack}");
            return false;
        }, ct);
        var removed = new HashSet<string>(info?.removed ?? [], StringComparer.Ordinal);
        string model = installed.ModelDir;
        string stagedModel = Path.Combine(staging, SemanticPackLocation.ModelDirName);
        foreach (var f in Directory.EnumerateFiles(model, "*", SearchOption.AllDirectories))
        {
            string rel = Path.GetRelativePath(model, f).Replace('\\', '/');
            if (rel == SemanticPackLocation.PackInfoName || removed.Contains(SemanticPackLocation.ModelDirName + "/" + rel)) continue;
            string dest = Path.Combine(stagedModel, rel);
            if (File.Exists(dest)) continue; // the update's own copy wins
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            File.Copy(f, dest);
        }
    }

    /// <summary>Reads the unpacked pack whole, once: the model's files against the sha256 its manifest gives each
    /// (<see cref="SemanticQueryModel.VerifyFiles"/>), the index's against the checksum each Lucene file ends with, and
    /// that the two are of one model and open their headers. An update keeps the installed index: that one is checked.</summary>
    private static void Verify(string staging, SemanticPackStatus? updated, CancellationToken ct)
    {
        string model = Path.Combine(staging, SemanticPackLocation.ModelDirName);
        string index = updated?.IndexDir ?? Path.Combine(staging, SemanticPackLocation.IndexDirName);
        if (!Directory.Exists(index)) throw new InvalidDataException("No vector index in the pack");
        SemanticQueryModel.VerifyFiles(model, ct);
        KitveiHakodesh.Semantic.Pardes.VectorKnnIndex.VerifyFiles(index, ct);
        var pack = SemanticPackLocation.Inspect("app", index, model, "");
        if (pack.ProblemCode == SemanticPackLocation.NeedsAppUpdateCode) throw new NotSupportedException(pack.Problem);
        if (pack.ProblemCode == SemanticPackLocation.InUseCode) throw new IOException(pack.Problem);
        if (pack.Problem != null) throw new InvalidDataException(pack.Problem);
    }
}

/// <summary>The parts of one archive, read as one stream.</summary>
internal sealed class JoinedFiles(string[] files) : Stream
{
    private int _next;
    private FileStream? _file;

    public override int Read(Span<byte> buffer)
    {
        while (buffer.Length > 0)
        {
            int n = _file?.Read(buffer) ?? 0;
            if (n > 0) return n;
            _file?.Dispose();
            _file = null;
            if (_next == files.Length) return 0;
            _file = new FileStream(files[_next++], FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, FileOptions.SequentialScan);
        }
        return 0;
    }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));
    protected override void Dispose(bool disposing) { _file?.Dispose(); base.Dispose(disposing); }
    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}

/// <summary>The drive has no room for a pack.</summary>
public sealed class SemanticNoSpaceException(string message) : IOException(message);

/// <summary>Something the user asked for is not done, for a reason the tab words by its code; the message is for the log.</summary>
public sealed class SemanticRefusedException(string code, string message) : InvalidOperationException(message)
{
    public string Code { get; } = code;
}

#pragma warning disable IDE1006 // JSON names as Pardes writes them
internal sealed class PackInfoJson
{
    public int pack { get; set; }
    public string library { get; set; } = "";
}

internal sealed class FailedPackJson
{
    public string tag { get; set; } = "";
    public List<string> sha256 { get; set; } = [];
    public string app { get; set; } = "";
}

internal sealed class UpdateInfoJson
{
    public int from { get; set; }
    public List<string>? removed { get; set; }
}
#pragma warning restore IDE1006

[System.Text.Json.Serialization.JsonSerializable(typeof(PackInfoJson))]
[System.Text.Json.Serialization.JsonSerializable(typeof(UpdateInfoJson))]
[System.Text.Json.Serialization.JsonSerializable(typeof(FailedPackJson))]
internal sealed partial class SemanticJsonContext : System.Text.Json.Serialization.JsonSerializerContext;
