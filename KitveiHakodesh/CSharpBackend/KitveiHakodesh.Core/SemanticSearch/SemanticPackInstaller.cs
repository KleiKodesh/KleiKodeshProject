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
    /// <summary>idle, listing, downloading, verifying, unpacking, staged, installed, failed, cancelled, uptodate, none.</summary>
    public string Phase { get; set; } = "idle";
    public long Done { get; set; }
    public long Total { get; set; }
    public string Tag { get; set; } = "";
    public string? Error { get; set; }
    /// <summary>A failed install from a folder: the code the tab words (fullTextSearch.semantic.folder.error.*).</summary>
    public string? ErrorCode { get; set; }
    /// <summary>True when the new pack waits for the next start (the old one was in use).</summary>
    public bool NeedsRestart { get; set; }
}

/// <summary>
/// Downloads Pardes's pack (or a small update of the installed one) into a folder of the user's choice
/// (default <see cref="SemanticPackLocation.AppFolder"/>): resumable download, sha256 of the release, unpacked
/// into <c>.staging</c>, checked, then swapped in. When the old pack is in use the swap waits for the next
/// start (<see cref="ApplyPending"/>); a failed swap puts the old folders back.
/// </summary>
public sealed class SemanticPackInstaller
{
    private const string StagingName = ".staging";
    private const string DownloadName = ".download";
    private const string OldName = ".old";
    private const string PendingMarker = "pending-swap";
    private const string UpdateInfoName = "pardes-update.json";
    private const string LockName = ".install.lock";
    private const int Buffer = 1 << 20;

    private readonly HttpClient _http;
    private readonly string _folder;

    public SemanticPackInstaller(HttpClient http, string folder)
    {
        _http = http;
        _folder = folder;
    }

    public string Folder => _folder;

    /// <summary>Downloads and installs <paramref name="release"/>; an update asset is used when it fits the installed pack.</summary>
    public async Task InstallAsync(SemanticPackRelease release, SemanticPackStatus installed, bool swapNow,
        Action<SemanticPackProgress> report, CancellationToken ct)
    {
        try { await DownloadAndInstallAsync(release, installed, swapNow, report, ct).ConfigureAwait(false); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Cancel leaves nothing behind: the partial download and the half-built staging go.
            TryDelete(Path.Combine(_folder, DownloadName));
            TryDelete(Path.Combine(_folder, StagingName));
            throw;
        }
    }

    private async Task DownloadAndInstallAsync(SemanticPackRelease release, SemanticPackStatus installed, bool swapNow,
        Action<SemanticPackProgress> report, CancellationToken ct)
    {
        var p = new SemanticPackProgress { Tag = release.Tag };
        Directory.CreateDirectory(_folder);
        string downloads = Path.Combine(_folder, DownloadName);
        string staging = Path.Combine(_folder, StagingName);
        Directory.CreateDirectory(downloads);

        bool delta = SemanticSearchLibrary.IsManaged(installed, _folder) && installed.Pack > 0
            && release.Updates.ContainsKey(installed.Pack);
        var asset = delta ? release.Updates[installed.Pack] : release.Bundle;
        CheckSpace(asset.Size * (delta ? 2 : 3));

        string part = Path.Combine(downloads, asset.Name + ".part");
        p.Phase = "downloading"; p.Total = asset.Size; report(p);
        var downloader = new SeforimLibraryResumableFileDownload(_http);
        long lastReport = 0;
        await downloader.DownloadAsync(release.Tag, asset, part, part + ".resume.json", (done, total) =>
        {
            if (done - lastReport < (8 << 20) && done != total) return;
            lastReport = done; p.Done = done; p.Total = total; report(p);
        }, ct).ConfigureAwait(false);

        if (new FileInfo(part).Length != asset.Size)
            throw new InvalidDataException($"{asset.Name}: {new FileInfo(part).Length} bytes, the release says {asset.Size}");
        if (asset.Sha256 != null)
        {
            p.Phase = "verifying"; p.Done = 0; report(p);
            string sha = await SeforimLibraryFileChecksum.Sha256Async(part, (d, t) => { }, ct).ConfigureAwait(false);
            if (!string.Equals(sha, asset.Sha256, StringComparison.OrdinalIgnoreCase))
            {
                File.Delete(part);
                throw new InvalidDataException($"{asset.Name}: sha256 {sha}, the release says {asset.Sha256}");
            }
        }

        p.Phase = "unpacking"; p.Done = 0; report(p);
        if (Directory.Exists(staging)) Directory.Delete(staging, true);
        Directory.CreateDirectory(staging);
        if (delta) ApplyDelta(part, staging, installed, ct);
        else Unpack(part, staging, null, ct);
        File.WriteAllText(Path.Combine(staging, SemanticPackLocation.ModelDirName, SemanticPackLocation.PackInfoName),
            JsonSerializer.Serialize(new PackInfoJson { pack = release.Pack, library = release.Library },
                SemanticJsonContext.Default.PackInfoJson));
        File.WriteAllText(Path.Combine(staging, SemanticPackLocation.ModelDirName, SemanticPackLocation.InstalledByAppMarkName),
            "This pack was installed by Kitvei Hakodesh, which updates and removes it.");
        Check(staging);
        File.Delete(part);
        File.Delete(part + ".resume.json");

        if (swapNow && TrySwap(delta)) { ClearPending(_folder); p.Phase = "installed"; report(p); return; }
        File.WriteAllText(Path.Combine(_folder, PendingMarker), delta ? "model" : "all");
        p.Phase = "staged"; p.NeedsRestart = true; report(p);
    }

    /// <summary>At start, before any pack is opened: puts a staged pack in place.</summary>
    public static void ApplyPending(string folder)
    {
        string marker = Path.Combine(folder, PendingMarker);
        if (!File.Exists(marker)) return;
        // A marker whose staged pack is gone (another window installed and swapped meanwhile): nothing to put in place.
        if (!Directory.Exists(Path.Combine(folder, StagingName))) { File.Delete(marker); return; }
        IDisposable? gate;
        try { gate = TryLockFolder(folder); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return; } // tried again at the next start
        if (gate == null) return; // another window is installing here: its own install swaps
        using var held = gate;
        // Another window may have put the pack in place while this one waited for the folder.
        if (!File.Exists(marker) || !Directory.Exists(Path.Combine(folder, StagingName))) return;
        bool modelOnly = File.ReadAllText(marker).Trim() == "model";
        if (TrySwap(folder, modelOnly)) File.Delete(marker);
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
        [Path.Combine(folder, DownloadName), Path.Combine(folder, StagingName), Path.Combine(folder, OldName)];

    /// <summary>Drops a staged swap (its staging folder is gone).</summary>
    public static void ClearPending(string folder)
    {
        string marker = Path.Combine(folder, PendingMarker);
        if (File.Exists(marker)) File.Delete(marker);
    }

    private bool TrySwap(bool modelOnly) => TrySwap(_folder, modelOnly);

    /// <summary>Moves the live folders to <c>.old</c> and the staged ones in; on any failure puts back what it
    /// can and returns false (the staged pack and the pending marker stay for the next start).</summary>
    private static bool TrySwap(string folder, bool modelOnly)
    {
        // Another app put its own pack here meanwhile: never replaced.
        if (SemanticPackLocation.HoldsAnotherAppsPack(folder)) return false;
        string staging = Path.Combine(folder, StagingName);
        string old = Path.Combine(folder, OldName);
        string[] names = modelOnly
            ? [SemanticPackLocation.ModelDirName]
            : [SemanticPackLocation.IndexDirName, SemanticPackLocation.ModelDirName];
        var movedOut = new List<string>();
        var movedIn = new List<string>();
        try
        {
            if (Directory.Exists(old)) Directory.Delete(old, true);
            Directory.CreateDirectory(old);
            foreach (string n in names)
            {
                string live = Path.Combine(folder, n);
                if (Directory.Exists(live)) { Directory.Move(live, Path.Combine(old, n)); movedOut.Add(n); }
            }
            foreach (string n in names)
            {
                Directory.Move(Path.Combine(staging, n), Path.Combine(folder, n));
                movedIn.Add(n);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            foreach (string n in movedIn) Step(() => Directory.Move(Path.Combine(folder, n), Path.Combine(staging, n)));
            foreach (string n in movedOut) Step(() => Directory.Move(Path.Combine(old, n), Path.Combine(folder, n)));
            return false;
        }
        TryDelete(old);
        TryDelete(staging);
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
            throw new IOException($"Not enough free space in {_folder}: {needed >> 20} MB needed, {drive.AvailableFreeSpace >> 20} MB free");
    }

    /// <summary>Free bytes on the folder's drive.</summary>
    public static long FreeBytes(string folder)
    {
        try { return new DriveInfo(Path.GetPathRoot(Path.GetFullPath(folder))!).AvailableFreeSpace; }
        catch (ArgumentException) { return -1; }
        catch (IOException) { return -1; }
    }

    private static void Unpack(string archive, string target, Func<TarEntry, bool>? first, CancellationToken ct)
    {
        using var file = new FileStream(archive, FileMode.Open, FileAccess.Read, FileShare.Read, Buffer, FileOptions.SequentialScan);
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

    private static void ApplyDelta(string archive, string staging, SemanticPackStatus installed, CancellationToken ct)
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

    private static void Check(string staging)
    {
        string model = Path.Combine(staging, SemanticPackLocation.ModelDirName);
        using (SemanticQueryModel.Open(model, null)) { }
        string index = Path.Combine(staging, SemanticPackLocation.IndexDirName);
        if (Directory.Exists(index))
            using (KitveiHakodesh.Semantic.Pardes.VectorKnnIndex.Open(index, SemanticPackLocation.VectorFields,
                       SemanticPackLocation.IdField, SemanticPackLocation.GroupField)) { }
    }
}

#pragma warning disable IDE1006 // JSON names as Pardes writes them
internal sealed class PackInfoJson
{
    public int pack { get; set; }
    public string library { get; set; } = "";
}

internal sealed class UpdateInfoJson
{
    public int from { get; set; }
    public List<string>? removed { get; set; }
}
#pragma warning restore IDE1006

[System.Text.Json.Serialization.JsonSerializable(typeof(PackInfoJson))]
[System.Text.Json.Serialization.JsonSerializable(typeof(UpdateInfoJson))]
internal sealed partial class SemanticJsonContext : System.Text.Json.Serialization.JsonSerializerContext;
