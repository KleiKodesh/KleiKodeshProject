using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Where an extra library's update stands (polled by the settings page while it runs).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibraryUpdateStatus
    {
        public int Slot { get; set; }
        /// <summary>"idle", "checking" (hashing the installed file for a patch), "downloading-patch", "patching",
        /// "downloading", "unpacking", "verifying", "replacing" or "done".</summary>
        public string Phase { get; set; } = "idle";
        /// <summary>Bytes done and in total of the current phase (0 when not measured).</summary>
        public long Done { get; set; }
        public long Total { get; set; }
        /// <summary>The version now installed once the phase is "done".</summary>
        public int Version { get; set; }
        /// <summary>Empty unless the update stopped; the full reason.</summary>
        public string Error { get; set; } = "";
        /// <summary>Why the patch (delta) could not be used and the full download was taken instead; empty
        /// when there was no patch for the installed version or it worked.</summary>
        public string PatchFallbackReason { get; set; } = "";
        /// <summary>When the update gave the library's lines new ids: how many of the user's highlights, notes and
        /// bookmarks followed their lines (empty when nothing needed moving).</summary>
        public string Notice { get; set; } = "";
        /// <summary>When the update gave the library's lines new ids: the lines whose highlights, notes and bookmarks
        /// followed them, and the lines of a book no longer in the library whose rows were left as they were.</summary>
        public int MovedLines { get; set; }
        public int UnmatchedLines { get; set; }
    }

    /// <summary>
    /// Installs a newer version of an extra library from its signed manifest (see
    /// <see cref="SeforimDbLibraryUpdateCheck"/>). When the manifest has a patch from the installed version
    /// and the installed file is exactly that version (its sha256), the patch (~1% of the full download) is
    /// downloaded and applied beside the library (<see cref="SeforimLibraryZstdPatchFrom"/>); the result goes
    /// through the same verification and swap. Any failure of the patch path removes what it staged and the
    /// same run continues with the full download: downloads the full archive (resumable, each part's
    /// sha256 checked), unpacks it NEXT TO the library file (same folder, so the final swap is one
    /// rename), verifies size and sha256 of the whole file and that it opens as a book database of the
    /// expected library and version, and only then replaces the old file. Any failure leaves the old
    /// file untouched and the staged file removed; downloaded parts are kept for a retry unless the
    /// failure shows they are damaged. Runs only when the user asks; one run per library.
    ///
    /// The staging files sit beside the library file because that file is the user's own, at a path
    /// they chose; the app's own data folders are not involved.
    /// </summary>
    internal static class SeforimDbLibraryUpdateApply
    {
        private static readonly ConcurrentDictionary<int, AdditionalLibraryUpdateStatus> Statuses = new();
        private static readonly ConcurrentDictionary<int, int> Running = new();

        // No overall timeout: a library is ~1 GB. The downloader has its own stall timeout.
        private static readonly HttpClient DownloadClient = SeforimDbLibraryUpdateCheck.CreateTrustedClient(Timeout.InfiniteTimeSpan);

        /// <summary>Headroom beyond the files themselves (the swap, SQLite journals, other writers).</summary>
        private const long SpaceMarginBytes = 256L * 1024 * 1024;

        /// <summary>An update is downloading or installing (the service must not idle-stop under it).</summary>
        public static bool AnyRunning => !Running.IsEmpty;

        public static AdditionalLibraryUpdateStatus StatusOf(int slot) =>
            Statuses.TryGetValue(slot, out var status) ? status : new AdditionalLibraryUpdateStatus { Slot = slot };

        /// <summary>Starts the update in the background; false when one is already running for this library.</summary>
        public static bool Start(SeforimDbAdditionalLibrary library)
        {
            if (!Running.TryAdd(library.Slot, 0)) return false;
            Statuses[library.Slot] = new AdditionalLibraryUpdateStatus { Slot = library.Slot, Phase = "downloading" };
            _ = Task.Run(async () =>
            {
                try { await RunAsync(library, CancellationToken.None); }
                catch (Exception e)
                {
                    // The full reason goes to the settings page, which logs it to its console.
                    Statuses[library.Slot] = new AdditionalLibraryUpdateStatus
                    {
                        Slot = library.Slot, Phase = "idle", Error = e.ToString(),
                        PatchFallbackReason = StatusOf(library.Slot).PatchFallbackReason,
                    };
                }
                finally { Running.TryRemove(library.Slot, out _); }
            });
            return true;
        }

        private static void Report(int slot, string phase, long done, long total, int version = 0, string patchFallbackReason = "", string notice = "", int movedLines = 0, int unmatchedLines = 0) =>
            Statuses[slot] = new AdditionalLibraryUpdateStatus
            {
                Slot = slot, Phase = phase, Done = done, Total = total, Version = version,
                PatchFallbackReason = patchFallbackReason.Length > 0 ? patchFallbackReason : StatusOf(slot).PatchFallbackReason,
                Notice = notice.Length > 0 ? notice : StatusOf(slot).Notice,
                MovedLines = movedLines > 0 ? movedLines : StatusOf(slot).MovedLines,
                UnmatchedLines = unmatchedLines > 0 ? unmatchedLines : StatusOf(slot).UnmatchedLines,
            };

        private static async Task RunAsync(SeforimDbAdditionalLibrary library, CancellationToken ct)
        {
            var (check, manifest) = await SeforimDbLibraryUpdateCheck.CheckWithManifestAsync(library, ct);
            if (check.Error.Length > 0) throw new InvalidOperationException(check.Error);
            if (manifest == null || !check.UpdateAvailable) throw new InvalidOperationException("There is no newer version to install.");

            string target = library.Path;
            string staged = target + ".update";
            // One installer per library file across processes (the service and another host): the staging files
            // beside the library are shared, so a second one must not start. Removed when this one ends.
            using var installLock = TryLockInstall(target + ".update-lock");

            // The patch first. Anything short of a verified staged file is reported and the full download follows.
            var (delta, skipReason) = await SelectDeltaAsync(manifest, check.InstalledVersion, target,
                (done, total) => Report(library.Slot, "checking", done, total), ct);
            if (delta != null)
            {
                string? failure = await TryStageFromDeltaAsync(manifest, delta, target, staged,
                    (phase, done, total) => Report(library.Slot, phase, done, total), ct);
                if (failure == null)
                {
                    try
                    {
                        SwapVerified(library, target, staged, manifest);
                        return;
                    }
                    finally
                    {
                        SeforimDbQueries.ReleaseAllConnections();
                        TryDelete(staged);
                    }
                }
                skipReason = failure;
            }
            if (skipReason.Length > 0) Report(library.Slot, "downloading", 0, 0, patchFallbackReason: skipReason);
            await InstallFullAsync(library, manifest, target, staged, ct);
        }

        /// <summary>The patch to use, or null and why not ("" when the manifest has none for this version).
        /// Hashes the installed file: a patch applies only to the exact bytes it was made from.</summary>
        internal static async Task<(LibraryUpdateDelta? Delta, string Reason)> SelectDeltaAsync(
            LibraryUpdateManifest manifest, int installedVersion, string target, Action<long, long> onHashProgress, CancellationToken ct)
        {
            var delta = manifest.Delta?.Find(d => d.FromDbVersion == installedVersion);
            if (delta == null) return (null, "");
            if (!SeforimLibraryZstdPatchFrom.Enabled) return (null, "Patch updates are turned off in this build.");
            if (!string.Equals(delta.Compression, SeforimLibraryZstdPatchFrom.Compression, StringComparison.Ordinal))
                return (null, "The patch uses an unsupported compression (" + delta.Compression + ").");
            if (delta.Parts == null || delta.Parts.Count == 0 || delta.Size <= 0 || delta.Sha256.Length == 0 || delta.FromSha256.Length == 0)
                return (null, "The manifest's patch entry is incomplete.");
            if (!Environment.Is64BitProcess) return (null, "Patching needs a 64-bit process.");
            // The patch reads and writes the files through raw memory-mapped pointers: when the drive drops (a network
            // share, a USB stick) Windows raises a fault there that .NET cannot turn into an exception and the service
            // would die. Only a fixed local drive is trusted with it; anything else takes the full download.
            if (!IsFixedLocalDrive(target))
                return (null, "The library is not on a fixed local drive, so the small patch is not used.");
            string installedSha;
            try { installedSha = await Sha256OfAsync(target, ct, onHashProgress); }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                // Whatever went wrong reading it, the full download still works.
                return (null, "The installed library file could not be read to check it (" + e.GetType().Name + ": " + e.Message + ").");
            }
            if (!string.Equals(installedSha, delta.FromSha256, StringComparison.OrdinalIgnoreCase))
                return (null, "The installed library file is not the exact version " + installedVersion + " the patch was made from (sha256 differs).");
            return (delta, "");
        }

        /// <summary>True when the file sits on a fixed local drive (not a UNC path, network share or removable drive).</summary>
        private static bool IsFixedLocalDrive(string path)
        {
            string full = Path.GetFullPath(path);
            if (full.StartsWith(@"\\", StringComparison.Ordinal)) return false;
            try { return new DriveInfo(Path.GetPathRoot(full)!).DriveType == DriveType.Fixed; }
            catch (ArgumentException) { return false; }   // not a drive letter: treat as not fixed
        }

        /// <summary>Downloads the patch, applies it into <paramref name="staged"/> and verifies the result exactly as
        /// the full path does. Returns null when <paramref name="staged"/> is verified, else the reason (and nothing
        /// is left staged). The installed file is only read.</summary>
        private static async Task<string?> TryStageFromDeltaAsync(LibraryUpdateManifest manifest, LibraryUpdateDelta delta,
            string target, string staged, Action<string, long, long> report, CancellationToken ct)
        {
            var partFiles = new List<string>();
            var resumeFiles = new List<string>();
            var parts = new List<SeforimLibraryArchivePart>();
            try
            {
                // The patch path's own need: the patch, plus the new file built beside the old one.
                RequireFreeSpace(target, delta.TotalPartBytes(), delta.Size, ".update-patch");
                long totalBytes = delta.TotalPartBytes(), doneBefore = 0;
                var downloader = new SeforimLibraryResumableFileDownload(DownloadClient);
                for (int i = 0; i < delta.Parts!.Count; i++)
                {
                    var part = delta.Parts[i];
                    SeforimDbLibraryUpdateCheck.RequireTrustedUrl(part.Url);
                    string partPath = target + ".update-patch" + i;
                    string resumePath = partPath + ".resume";
                    partFiles.Add(partPath);
                    resumeFiles.Add(resumePath);
                    long before = doneBefore;
                    var asset = new SeforimLibraryReleaseAsset("patch" + i, part.Size, part.Url, part.Sha256);
                    await downloader.DownloadAsync(manifest.DbVersion.ToString(System.Globalization.CultureInfo.InvariantCulture) + "-from-" +
                        delta.FromDbVersion.ToString(System.Globalization.CultureInfo.InvariantCulture), asset,
                        partPath, resumePath, (done, _) => report("downloading-patch", before + done, totalBytes), ct);
                    doneBefore += part.Size;
                    parts.Add(new SeforimLibraryArchivePart(partPath, part.Sha256));
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception e)
            {
                foreach (string path in partFiles) TryDelete(path);
                foreach (string path in resumeFiles) TryDelete(path);
                return FallbackReason(e);
            }
            try { return await TryPatchAndVerifyAsync(manifest, delta, target, parts, staged, report, ct); }
            finally
            {
                // Small (~1% of the full download): never kept once used, whatever the outcome.
                foreach (string path in partFiles) TryDelete(path);
                foreach (string path in resumeFiles) TryDelete(path);
            }
        }

        /// <summary>Applies downloaded patch parts (each checked against its sha256) to the installed file into
        /// <paramref name="staged"/> and verifies it. Null when <paramref name="staged"/> is verified; else the reason,
        /// and <paramref name="staged"/> is removed. The installed file is only read.</summary>
        internal static async Task<string?> TryPatchAndVerifyAsync(LibraryUpdateManifest manifest, LibraryUpdateDelta delta, string target,
            IReadOnlyList<SeforimLibraryArchivePart> parts, string staged, Action<string, long, long> report, CancellationToken ct)
        {
            try
            {
                report("patching", 0, delta.Size);
                await Task.Run(() => SeforimLibraryZstdPatchFrom.Apply(target, parts, staged, delta.Size,
                    (done, total) => report("patching", done, total), ct), ct);
                report("verifying", 0, delta.Size);
                await VerifyStagedAsync(staged, delta.Size, delta.Sha256, manifest, ct);
                return null;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception e)
            {
                SeforimDbQueries.ReleaseAllConnections();
                TryDelete(staged);
                return FallbackReason(e);
            }
        }

        /// <summary>Not swallowed: the reason is returned, shown in the status, and the full download follows.</summary>
        private static string FallbackReason(Exception e) => "The patch could not be used (" + e.GetType().Name + ": " + e.Message + ")";

        /// <summary>The whole staged file must be exactly what the signed manifest says, and be that library.
        /// Size or sha256 wrong: <see cref="InvalidDataException"/> (the bytes are bad).</summary>
        private static async Task VerifyStagedAsync(string staged, long size, string sha256, LibraryUpdateManifest manifest, CancellationToken ct)
        {
            if (new FileInfo(staged).Length != size)
                throw new InvalidDataException("The new library file has the wrong size.");
            if (!string.Equals(await Sha256OfAsync(staged, ct), sha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("The new library file does not match the manifest's sha256.");
            string? problem = SeforimDbQueries.ProbeLibraryFile(staged);
            if (problem != null) throw new InvalidOperationException("The new library file is not usable: " + problem);
            var meta = SeforimDbQueries.ReadSchemaMetaOfFile(staged);
            if (!meta.TryGetValue("library_id", out string? id) || id != manifest.LibraryId ||
                !meta.TryGetValue("db_version", out string? version) || version != manifest.DbVersion.ToString(System.Globalization.CultureInfo.InvariantCulture))
                throw new InvalidOperationException("The new library file is not the library and version the manifest names.");
        }

        /// <summary>Swaps a verified staged file in. The user may have removed the library meanwhile: then nothing is replaced.</summary>
        private static void SwapVerified(SeforimDbAdditionalLibrary library, string target, string staged, LibraryUpdateManifest manifest)
        {
            Report(library.Slot, "replacing", 0, 0);
            if (!SeforimDbAdditionalLibraries.GetAllIncludingDisabled().Any(l => l.Slot == library.Slot &&
                    string.Equals(l.Path, target, StringComparison.OrdinalIgnoreCase)))
                throw new InvalidOperationException("The library was removed while it was being updated; the file was left as it was.");
            // The user's rows on this library's lines follow the lines to their ids in the new file (a new version may
            // number every line again): changed in one transaction that is kept only once the new file is in place.
            using var migration = SeforimDbLibraryAnnotationMigration.Begin(library.Slot, target, staged);
            SwapIntoPlace(staged, target);
            migration?.Commit();
            SeforimDbQueries.RaiseAdditionalLibraryInstalled(library.Slot);
            Report(library.Slot, "done", 0, 0, manifest.DbVersion, notice: migration?.Notice ?? "",
                   movedLines: migration?.Moved ?? 0, unmatchedLines: migration?.Unmatched ?? 0);
        }

        private static async Task InstallFullAsync(SeforimDbAdditionalLibrary library, LibraryUpdateManifest manifest, string target, string staged, CancellationToken ct)
        {
            var full = manifest.Full;
            if (full?.Parts == null || full.Parts.Count == 0 || !string.Equals(full.Compression, "zstd", StringComparison.Ordinal))
                throw new InvalidDataException("The manifest has no full zstd archive to install.");
            var partFiles = new List<string>();
            var resumeFiles = new List<string>();
            bool finished = false, discardParts = false;
            try
            {
                RemoveStalePartsBeyond(target, full.Parts.Count);
                RequireFreeSpace(target, full.TotalPartBytes(), full.Size, ".update-part");

                // 1. Download every part, resumable; each part's sha256 is checked while it is unpacked.
                long totalBytes = full.TotalPartBytes(), doneBefore = 0;
                var downloader = new SeforimLibraryResumableFileDownload(DownloadClient);
                var parts = new List<SeforimLibraryArchivePart>();
                for (int i = 0; i < full.Parts.Count; i++)
                {
                    var part = full.Parts[i];
                    SeforimDbLibraryUpdateCheck.RequireTrustedUrl(part.Url);
                    string partPath = target + ".update-part" + i;
                    string resumePath = partPath + ".resume";
                    partFiles.Add(partPath);
                    resumeFiles.Add(resumePath);
                    long before = doneBefore;
                    var asset = new SeforimLibraryReleaseAsset("part" + i, part.Size, part.Url, part.Sha256);
                    await downloader.DownloadAsync(manifest.DbVersion.ToString(System.Globalization.CultureInfo.InvariantCulture), asset,
                        partPath, resumePath, (done, _) => Report(library.Slot, "downloading", before + done, totalBytes), ct);
                    doneBefore += part.Size;
                    parts.Add(new SeforimLibraryArchivePart(partPath, part.Sha256));
                }

                // 2. Unpack beside the library file. A part of the right size but wrong bytes (the downloader
                //    does not hash it) fails here; it is then discarded so a retry downloads it again.
                Report(library.Slot, "unpacking", 0, totalBytes);
                try
                {
                    await SeforimLibraryArchiveExtractor.ExtractAsync(parts, staged,
                        (done, total) => Report(library.Slot, "unpacking", done, total), ct);
                }
                catch (Exception e) when (e is InvalidDataException or SeforimLibraryArchiveException)
                {
                    discardParts = true;
                    throw;
                }

                // 3. The whole file must be exactly what the signed manifest says, and be that library.
                Report(library.Slot, "verifying", 0, full.Size);
                try { await VerifyStagedAsync(staged, full.Size, full.Sha256, manifest, ct); }
                catch (InvalidDataException)
                {
                    discardParts = true;   // size or sha256 wrong: the downloaded bytes are bad
                    throw;
                }

                // 4. Swap.
                SwapVerified(library, target, staged, manifest);
                finished = true;
            }
            finally
            {
                // The staged file never stays: pooled connections that opened it are closed first so it can go.
                SeforimDbQueries.ReleaseAllConnections();
                TryDelete(staged);
                if (finished || discardParts)
                {
                    foreach (string path in partFiles) TryDelete(path);
                    foreach (string path in resumeFiles) TryDelete(path);
                }
            }
        }

        private static FileStream TryLockInstall(string lockPath)
        {
            try { return new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.DeleteOnClose); }
            catch (IOException e) { throw new IOException("Another update of this library is already running.", e); }
        }

        /// <summary>Replaces the library file with the staged one. Pooled connections hold the old file open,
        /// so they are closed first; a few attempts cover a request that opens the library in between.</summary>
        private static void SwapIntoPlace(string staged, string target)
        {
            const int Attempts = 4;
            for (int attempt = 1; ; attempt++)
            {
                SeforimDbQueries.ReleaseAllConnections();
                // A leftover journal of the OLD file must not be replayed into the new one.
                foreach (string sidecar in new[] { target + "-wal", target + "-shm", target + "-journal" }) TryDelete(sidecar);
                try
                {
                    File.Replace(staged, target, null, ignoreMetadataErrors: true);
                    return;
                }
                catch (FileNotFoundException e)
                {
                    throw new IOException("The library file is gone; the update was not installed. " + e.Message, e);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    if (attempt >= Attempts)
                        throw new IOException("The library file could not be replaced (another program, or this one, still has it open, or it is read-only): " + e.Message, e);
                    Thread.Sleep(1000);
                }
            }
        }

        /// <summary>A manifest with fewer parts than an earlier run left must not leave the extra part files behind.</summary>
        private static void RemoveStalePartsBeyond(string target, int partCount)
        {
            string folder = Path.GetDirectoryName(Path.GetFullPath(target))!;
            string prefix = Path.GetFileName(target) + ".update-part";
            foreach (string file in Directory.EnumerateFiles(folder, prefix + "*"))
            {
                string rest = Path.GetFileName(file).Substring(prefix.Length);
                string digits = new string(rest.TakeWhile(char.IsDigit).ToArray());
                if (digits.Length > 0 && int.TryParse(digits, out int index) && index >= partCount) TryDelete(file);
            }
        }

        /// <summary>Peak need: the parts still to download (<paramref name="partSuffix"/> files), plus the new file, plus headroom.</summary>
        private static void RequireFreeSpace(string target, long partBytes, long unpackedBytes, string partSuffix)
        {
            string folder = Path.GetDirectoryName(Path.GetFullPath(target))!;
            long alreadyDownloaded = Directory.EnumerateFiles(folder, Path.GetFileName(target) + partSuffix + "*")
                .Where(f => !f.EndsWith(".resume", StringComparison.Ordinal)).Sum(f => new FileInfo(f).Length);
            long needed = Math.Max(0, partBytes - alreadyDownloaded) + unpackedBytes + SpaceMarginBytes;
            long free = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(target))!).AvailableFreeSpace;
            if (free < needed)
                throw new IOException("Not enough free disk space for the update: " + (needed / 1048576) + " MB needed in the library's folder, " +
                    (free / 1048576) + " MB free.");
        }

        internal static async Task<string> Sha256OfAsync(string path, CancellationToken ct, Action<long, long>? onProgress = null)
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            // ReadWrite: the installed library may be open in SQLite (read-only use) while it is hashed.
            await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1 << 20, FileOptions.SequentialScan);
            var buffer = new byte[1 << 20];
            long total = stream.Length, done = 0;
            int read;
            while ((read = await stream.ReadAsync(buffer, ct)) > 0)
            {
                hash.AppendData(buffer, 0, read);
                done += read;
                onProgress?.Invoke(done, total);
            }
            return Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
        }

        /// <summary>Removing a staging file is cleanup of our own temporary file; a failure to do so is not worth failing the update.</summary>
        private static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); }
            catch (IOException) { /* still open or in use: the next run overwrites it (FileMode.Create) */ }
            catch (UnauthorizedAccessException) { /* same */ }
        }
    }
}
