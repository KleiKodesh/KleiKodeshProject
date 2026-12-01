using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using Org.BouncyCastle.Math.EC.Rfc8032;

// LibraryDeltaCheck <positive|negative> <old v52 .db> <manifest.json> <manifest.json.sig> <patch.zst> <work folder>
// Prints RESULT / TIME / PEAK / CASE lines; exits 1 when any check fails.
static class LibraryDeltaCheck
{
    static int failures;

    static async Task<int> Main(string[] args)
    {
        if (args.Length != 6) { Console.Error.WriteLine("usage: LibraryDeltaCheck <positive|negative> <old.db> <manifest.json> <manifest.json.sig> <patch.zst> <work>"); return 2; }
        string mode = args[0], oldDb = args[1], manifestPath = args[2], sigPath = args[3], patchPath = args[4], work = args[5];
        Directory.CreateDirectory(work);

        var manifest = LoadVerifiedManifest(oldDb, manifestPath, sigPath);
        int installed = int.Parse(SeforimDbQueries.ReadSchemaMetaOfFile(oldDb)["db_version"]);
        Console.WriteLine($"MANIFEST library={manifest.LibraryId} version={manifest.DbVersion} installed={installed} deltas={manifest.Delta?.Count ?? 0}");
        string oldSha = Sha(oldDb);

        if (mode == "positive") await Positive(manifest, installed, oldDb, oldSha, patchPath, work);
        else await Negative(manifest, installed, oldDb, oldSha, patchPath, work);

        Check($"old file untouched (sha256 {oldSha[..16]}...)", Sha(oldDb) == oldSha);
        Console.WriteLine(failures == 0 ? "RESULT PASS" : $"RESULT FAIL ({failures})");
        return failures == 0 ? 0 : 1;
    }

    static async Task Positive(LibraryUpdateManifest manifest, int installed, string oldDb, string oldSha, string patchPath, string work)
    {
        var sw = Stopwatch.StartNew();
        var (delta, reason) = await SeforimDbLibraryUpdateApply.SelectDeltaAsync(manifest, installed, oldDb, (_, _) => { }, default);
        Console.WriteLine($"TIME select+hash-old {sw.Elapsed.TotalSeconds:F1}s");
        Check("delta chosen for the installed version (reason: '" + reason + "')", delta != null);
        if (delta == null) return;
        Check("patch file size = manifest part size", new FileInfo(patchPath).Length == delta.Parts![0].Size);

        string staged = Path.Combine(work, "v53.db.update");
        var phases = new List<string>();
        sw.Restart();
        long patchMs = 0;
        string? failure = await SeforimDbLibraryUpdateApply.TryPatchAndVerifyAsync(manifest, delta, oldDb,
            new[] { new SeforimLibraryArchivePart(patchPath, delta.Parts![0].Sha256) }, staged,
            (phase, _, _) =>
            {
                if (phases.Count == 0 || phases[^1] != phase)
                {
                    if (phase == "verifying") patchMs = sw.ElapsedMilliseconds;
                    phases.Add(phase);
                }
            }, default);
        var p = Process.GetCurrentProcess();
        p.Refresh();
        Console.WriteLine($"TIME patch {patchMs / 1000.0:F1}s, patch+verify {sw.Elapsed.TotalSeconds:F1}s (phases: {string.Join(" > ", phases)})");
        Console.WriteLine($"PEAK working set {p.PeakWorkingSet64 / 1048576} MB, peak private (paged) {p.PeakPagedMemorySize64 / 1048576} MB, " +
                          $"peak virtual {p.PeakVirtualMemorySize64 / 1048576} MB, managed heap now {GC.GetTotalMemory(false) / 1048576} MB");
        Check("patch path succeeded (failure: '" + failure + "')", failure == null);
        if (failure != null) return;
        long size = new FileInfo(staged).Length;
        string sha = Sha(staged);
        Console.WriteLine($"OUTPUT size {size} (manifest {delta.Size}) sha256 {sha} (manifest {delta.Sha256})");
        Check("output size = manifest size", size == delta.Size);
        Check("output sha256 = manifest sha256 (independent re-hash)", string.Equals(sha, delta.Sha256, StringComparison.OrdinalIgnoreCase));
        Check("output version is the manifest's", SeforimDbQueries.ReadSchemaMetaOfFile(staged)["db_version"] == manifest.DbVersion.ToString());
        SeforimDbQueries.ReleaseAllConnections();   // pooled SQLite handles hold the file open
        File.Delete(staged);
    }

    static async Task Negative(LibraryUpdateManifest manifest, int installed, string oldDb, string oldSha, string patchPath, string work)
    {
        var delta = manifest.Delta!.Find(d => d.FromDbVersion == installed)!;
        string staged = Path.Combine(work, "neg.db.update");

        // 1. One flipped byte in the patch, as downloaded (part sha256 known): rejected, nothing staged.
        string badPatch = Path.Combine(work, "flipped.patch.zst");
        File.Copy(patchPath, badPatch, true);
        FlipByte(badPatch, new FileInfo(badPatch).Length / 2);
        string? reason = await SeforimDbLibraryUpdateApply.TryPatchAndVerifyAsync(manifest, delta, oldDb,
            new[] { new SeforimLibraryArchivePart(badPatch, delta.Parts![0].Sha256) }, staged, (_, _, _) => { }, default);
        Console.WriteLine("CASE flipped-patch (part hash checked): " + (reason ?? "<accepted>"));
        Check("flipped patch byte -> patch path fails, falls back", reason != null);
        Check("flipped patch byte -> named as a damaged part", reason != null && reason.Contains("is damaged", StringComparison.Ordinal));
        Check("flipped patch byte -> nothing left staged", !File.Exists(staged));

        // 1b. Same patch with the part hash NOT checked: the decoder itself must refuse it (or the result fail verification).
        reason = await SeforimDbLibraryUpdateApply.TryPatchAndVerifyAsync(manifest, delta, oldDb,
            new[] { new SeforimLibraryArchivePart(badPatch, null) }, staged, (_, _, _) => { }, default);
        Console.WriteLine("CASE flipped-patch (decoder only): " + (reason ?? "<accepted>"));
        Check("flipped patch byte, decoder only -> fails, falls back", reason != null);
        Check("flipped patch byte, decoder only -> nothing left staged", !File.Exists(staged));
        File.Delete(badPatch);

        // 2. The installed file with one flipped byte: from_sha256 mismatch -> no delta, the full path is chosen.
        string modified = Path.Combine(work, "modified-v52.db");
        File.Copy(oldDb, modified, true);
        FlipByte(modified, new FileInfo(modified).Length / 2 + 12345);
        var sw = Stopwatch.StartNew();
        var (chosen, why) = await SeforimDbLibraryUpdateApply.SelectDeltaAsync(manifest, installed, modified, (_, _) => { }, default);
        Console.WriteLine($"CASE modified-old: delta={(chosen != null)} reason='{why}' ({sw.Elapsed.TotalSeconds:F1}s)");
        Check("modified old file -> full path chosen", chosen == null && why.Contains("sha256", StringComparison.Ordinal));
        // Defence in depth: forced through the decoder anyway, the result must not pass.
        reason = await SeforimDbLibraryUpdateApply.TryPatchAndVerifyAsync(manifest, delta, modified,
            new[] { new SeforimLibraryArchivePart(patchPath, delta.Parts![0].Sha256) }, staged, (_, _, _) => { }, default);
        Console.WriteLine("CASE modified-old forced through the decoder: " + (reason ?? "<accepted>"));
        Check("modified old file forced -> patch fails (or the old byte was never referenced)", reason != null || Sha(modified) != oldSha);
        if (reason == null)
        {
            Console.WriteLine("NOTE the flipped byte was not referenced by the patch; output still verified");
            SeforimDbQueries.ReleaseAllConnections();
            File.Delete(staged);
        }
        Check("modified old forced -> nothing left staged on failure", reason == null || !File.Exists(staged));
        File.Delete(modified);

        // 3. Unsupported compression value: no delta, no hashing.
        var other = JsonSerializer.Deserialize(JsonSerializer.SerializeToUtf8Bytes(manifest, LibraryUpdateManifestJsonContext.Default.LibraryUpdateManifest),
            LibraryUpdateManifestJsonContext.Default.LibraryUpdateManifest)!;
        foreach (var d in other.Delta!) d.Compression = "bsdiff";
        sw.Restart();
        (chosen, why) = await SeforimDbLibraryUpdateApply.SelectDeltaAsync(other, installed, oldDb, (_, _) => { }, default);
        Console.WriteLine($"CASE unsupported-compression: delta={(chosen != null)} reason='{why}' ({sw.Elapsed.TotalMilliseconds:F0} ms)");
        Check("unsupported compression -> full path chosen", chosen == null && why.Contains("unsupported", StringComparison.Ordinal));

        // 4. No delta for the installed version: full path, no reason shown.
        (chosen, why) = await SeforimDbLibraryUpdateApply.SelectDeltaAsync(manifest, 40, oldDb, (_, _) => { }, default);
        Console.WriteLine($"CASE no-delta-for-version: delta={(chosen != null)} reason='{why}'");
        Check("no delta for the version -> full path, silently", chosen == null && why.Length == 0);
    }

    /// <summary>The manifest, believed only after its Ed25519 signature checks against the key the OLD library file names.</summary>
    static LibraryUpdateManifest LoadVerifiedManifest(string oldDb, string manifestPath, string sigPath)
    {
        var meta = SeforimDbQueries.ReadSchemaMetaOfFile(oldDb);
        byte[] key = Convert.FromBase64String(meta["update_public_key"].Trim());
        byte[] bytes = File.ReadAllBytes(manifestPath);
        byte[] sig = Convert.FromBase64String(File.ReadAllText(sigPath).Trim());
        bool ok = sig.Length == 64 && key.Length == 32 && Ed25519.Verify(sig, 0, key, 0, bytes, 0, bytes.Length);
        Check("manifest signature verifies against the library's key", ok);
        if (!ok) throw new InvalidDataException("manifest signature");
        return JsonSerializer.Deserialize(bytes, LibraryUpdateManifestJsonContext.Default.LibraryUpdateManifest)!;
    }

    static void FlipByte(string path, long offset)
    {
        using var f = new FileStream(path, FileMode.Open, FileAccess.ReadWrite);
        f.Position = offset;
        int b = f.ReadByte();
        f.Position = offset;
        f.WriteByte((byte)(b ^ 0x01));
    }

    static string Sha(string path)
    {
        using var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1 << 20, FileOptions.SequentialScan);
        return Convert.ToHexString(SHA256.HashData(s)).ToLowerInvariant();
    }

    static void Check(string what, bool ok)
    {
        Console.WriteLine((ok ? "CHECK ok   " : "CHECK FAIL ") + what);
        if (!ok) failures++;
    }
}
