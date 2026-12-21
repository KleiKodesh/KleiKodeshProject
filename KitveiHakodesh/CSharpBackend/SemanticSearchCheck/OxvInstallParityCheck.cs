using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Hashing;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using KitveiHakodesh.Semantic.Otzaria;

/// <summary>Part 4 of the C# port: Otzaria's vector set install, compaction and verification (KitveiHakodesh.Semantic\Otzaria
/// Install.cs, Compact.cs, Verify.cs, Writer.cs) against the engine's Rust (oxv-ref, install_parity.rs, built from the
/// engine pin) in the same run. Each side runs the same steps on its own copy of the set: every step's report (elapsed
/// times left out) or error kind tag (never the message), then the set's state (pointers, every generation file with
/// set.json's created_at masked, every segment file's size and SHA-256, verdicts' SHA-256): identical text, byte for byte.
/// Modes: synthetic (base + two deltas of one codec, made by oxv-ref gen-release, stamped here) and chain (Otzaria's real
/// releases). Plus the set lock across processes (lock-hold / lock-try) and a full disk (disk-full). Temporary: goes with
/// the Rust path.</summary>
static class OxvInstallParityCheck
{
    static string Sha(ReadOnlySpan<byte> b) => Convert.ToHexStringLower(SHA256.HashData(b));
    static string B(bool v) => v ? "true" : "false";

    static string Tag(Exception e)
    {
        var kind = VectorInstallKindOf(e);
        return kind switch
        {
            null => "cancelled",
            VectorInstallKind.Corrupt => "corrupt",
            VectorInstallKind.Incompatible => "incompatible",
            VectorInstallKind.NotPublished => "not_published",
            VectorInstallKind.Busy => "busy",
            VectorInstallKind.NoSpace => "no_space",
            VectorInstallKind.Invalid => "invalid",
            VectorInstallKind.Internal => "internal",
            _ => "missing",
        };
    }

    /// <summary>install.rs <c>error_kind</c> as the C# port maps exceptions.</summary>
    static VectorInstallKind? VectorInstallKindOf(Exception e) => SetFiles.ErrorKind(e);

    /// <summary>The identity every synthetic segment is of (install_tests.rs <c>identity</c>).</summary>
    static string IdentityJson(string precision) =>
        "{\"text\":{\"line_text_version\":1,\"key_version\":1},\"model\":{\"family_id\":\"f\",\"tokenizer_checksum\":\"t\",\"embedding_dim\":4,"
        + "\"pooling\":\"in-graph\",\"max_tokens\":256,\"embedding_text_version\":2,\"normalization_version\":1,\"chunking_identity\":7,"
        + "\"query_packages\":[{\"checksum\":\"c\",\"quantization\":\"fp32\"}]},\"store\":{\"backend_id\":\"otzaria-oxv\",\"store_format_version\":3,"
        + $"\"vector_precision\":\"{precision}\"}}}}";

    /// <summary><c>oxv-release &lt;dir&gt;</c>: stamps oxv-ref's synthetic base.oxv / delta.oxv / delta2.oxv (segment id, the
    /// identity's digest, header CRC; install_tests.rs <c>stamp</c>), writes each one's release manifest
    /// (<c>manifest</c>) and base.oxv.zst.</summary>
    public static int Release(string dir)
    {
        byte id = 0x11;
        foreach (var name in new[] { "base", "delta", "delta2" })
        {
            string path = Path.Combine(dir, name + ".oxv");
            string precision;
            using (var seg = Oxv.Open(path)) precision = seg.Info().Codec;
            string identity = IdentityJson(precision);
            string digest = VectorInstall.IdentityDigest(SerdeJson.Parse(Encoding.UTF8.GetBytes(identity)));
            var b = File.ReadAllBytes(path);
            b.AsSpan(32, 16).Fill(id);
            Convert.FromHexString(digest).CopyTo(b, 48);
            BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(4088), Crc32.HashToUInt32(b.AsSpan(0, 4088)));
            File.WriteAllBytes(path, b);
            id += 0x11;
            string json;
            using (var seg = Oxv.Open(path))
            {
                string Hex(int from, int len) => Convert.ToHexStringLower(b.AsSpan(from, len));
                ulong U64(int at) => BinaryPrimitives.ReadUInt64LittleEndian(b.AsSpan(at));
                json = "{\"format\":\"otzaria-vectors-release\",\"formatVersion\":1,\"kind\":\"" + seg.Kind + "\",\"identity\":" + identity
                    + $",\"identityDigest\":\"{Hex(48, 32)}\",\"codecParamsSha256\":\"{Hex(80, 32)}\",\"fromLibraryVersion\":{seg.FromLibraryVersion}"
                    + $",\"toLibraryVersion\":{seg.ToLibraryVersion},\"libraryReleaseTag\":\"{seg.ReleaseTag}\",\"segmentId\":\"{Hex(32, 16)}\""
                    + $",\"counts\":{{\"books\":{BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(144))},\"slots\":{U64(112)},\"extras\":{U64(120)},\"foreign\":{U64(128)},\"tombstones\":{U64(136)}}}"
                    + $",\"segment\":{{\"sha256\":\"{Sha(b)}\",\"size\":{b.Length}}},\"packageDigest\":\"\",\"createdAt\":\"\",\"files\":[]"
                    + ",\"provenance\":{\"passage_package\":{\"checksum\":\"c\",\"quantization\":\"fp32\"},\"worker\":{\"backend\":\"test\",\"device\":\"cpu\"}}}";
            }
            json = json.Replace("\"packageDigest\":\"\"", $"\"packageDigest\":\"{VectorInstall.PackageDigest(VectorInstall.ReadManifest(json))}\"");
            File.WriteAllText(Path.Combine(dir, name + ".manifest.json"), json);
        }
        using (var input = File.OpenRead(Path.Combine(dir, "base.oxv")))
        using (var output = File.Create(Path.Combine(dir, "base.oxv.zst")))
        using (var z = new ZstdSharp.CompressionStream(output, 3))
            input.CopyTo(z);
        Console.WriteLine($"release written in {dir}");
        return 0;
    }

    /// <summary>The live index the <c>compact refresh</c> step asks (install_parity.rs <c>FakeLive</c>).</summary>
    sealed class FakeLive(uint version) : IVectorLiveKeySource
    {
        public uint LibraryVersion => version;
        public bool BookKeys(string book, List<(uint Ordinal, ulong Value)> output)
        {
            if (!book.StartsWith("id:10", StringComparison.Ordinal) || !ulong.TryParse(book[5..], out ulong b)) return false;
            for (ulong i = 0; i < 4000; i += 2) output.Add(((uint)i + 1, (1 + b * 4000 + i) * 7919));
            output.Add((5000, 0));
            return true;
        }
    }

    static string Masked(string file, byte[] bytes)
    {
        if (file != "set.json") return Sha(bytes);
        string text = Encoding.UTF8.GetString(bytes);
        const string key = "\"created_at\": \"";
        int at = text.IndexOf(key, StringComparison.Ordinal);
        if (at < 0) return Sha(bytes);
        int start = at + key.Length;
        int end = text.IndexOf('"', start);
        return Sha(Encoding.UTF8.GetBytes(text[..start] + "<masked>" + text[end..]));
    }

    static List<string> Sorted(IEnumerable<string> paths)
    {
        var names = paths.Select(p => Path.GetFileName(p)).ToList();
        names.Sort(string.CompareOrdinal);
        return names;
    }

    /// <summary>install_parity.rs <c>state</c>.</summary>
    static void State(string dir, StringBuilder o)
    {
        foreach (var name in new[] { "CURRENT", "PREVIOUS" })
        {
            string path = Path.Combine(dir, name);
            if (!File.Exists(path)) { o.Append($"  {name} none\n"); continue; }
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
                o.Append($"  {name} gen {doc.RootElement.GetProperty("generation").GetRawText()} set {doc.RootElement.GetProperty("set").GetString()}\n");
            }
            catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { o.Append($"  {name} unreadable\n"); }
        }
        if (!Directory.Exists(dir)) return;
        foreach (var name in Sorted(Directory.EnumerateFileSystemEntries(dir)))
        {
            string path = Path.Combine(dir, name);
            if (name.StartsWith("gen-", StringComparison.Ordinal) && Directory.Exists(path))
            {
                foreach (var f in Sorted(Directory.EnumerateFileSystemEntries(path))) o.Append($"  {name}/{f} {Masked(f, File.ReadAllBytes(Path.Combine(path, f)))}\n");
            }
            else if (name == "segments")
            {
                foreach (var f in Sorted(Directory.EnumerateFileSystemEntries(path)))
                {
                    string file = Path.Combine(path, f);
                    if (f.EndsWith(".corrupt", StringComparison.Ordinal))
                    {
                        var bytes = File.ReadAllBytes(file);
                        string sha = "?";
                        try { using var doc = JsonDocument.Parse(bytes); sha = doc.RootElement.GetProperty("sha256").GetString() ?? "?"; }
                        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { }
                        o.Append($"  segments/{f} verdict {sha}\n");
                    }
                    else
                    {
                        // streamed: a real segment is over 2 GB (File.ReadAllBytes' limit)
                        using var stream = File.OpenRead(file);
                        o.Append($"  segments/{f} {stream.Length} {Convert.ToHexStringLower(SHA256.HashData(stream))}\n");
                    }
                }
            }
            else if (name is not ("CURRENT" or "PREVIOUS" or ".lock")) o.Append($"  other {name}\n");
        }
    }

    /// <summary>install_parity.rs <c>damage</c>.</summary>
    static void Damage(string dir)
    {
        using var pointer = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir, "CURRENT")));
        using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir, pointer.RootElement.GetProperty("set").GetString()!)));
        string path = Path.Combine(dir, doc.RootElement.GetProperty("segments")[0].GetProperty("file").GetString()!);
        var b = File.ReadAllBytes(path);
        int sections = (int)BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(28));
        int at = Enumerable.Range(0, sections).Select(i => 224 + i * 40).First(a => BinaryPrimitives.ReadUInt16LittleEndian(b.AsSpan(a)) == 0x0012);
        long off = (long)BinaryPrimitives.ReadUInt64LittleEndian(b.AsSpan(at + 8));
        b[off] ^= 0xFF;
        File.WriteAllBytes(path, b);
    }

    /// <summary>install_parity.rs <c>steps</c>.</summary>
    static string[] Steps(string mode) => mode == "disk-full"
        ? ["install base.oxv.zst base.manifest.json", "info", "install base.oxv base.manifest.json", "info", "scrub"]
        : mode == "synthetic"
        ? [
            "info", "scrub", "retire", "compact default",
            "verify base.oxv base.manifest.json", "verify delta.oxv base.manifest.json",
            "install delta.oxv delta.manifest.json", "install base.oxv delta.manifest.json",
            "install base.oxv.zst base.manifest.json", "install base.oxv base.manifest.json", "info",
            "install delta.oxv delta.manifest.json", "install delta.oxv delta.manifest.json", "info",
            "compact default", "install delta2.oxv delta2.manifest.json", "info", "retire", "info",
            "compact refresh", "info", "scrub", "install delta2.oxv delta2.manifest.json",
            "damage", "scrub", "info", "retire", "compact force",
            "install base.oxv.zst base.manifest.json", "info", "compact force", "info", "retire", "info", "scrub",
        ]
        : [
            "verify delta.oxv delta.manifest.json", "install base.oxv.zst base.manifest.json", "info",
            "install delta.oxv.zst delta.manifest.json", "info", "compact default", "compact force", "info", "scrub", "retire", "info",
        ];

    static string Opt(ulong? v) => v is { } x ? $"Some({x})" : "None";

    static string Step(string[] w, string release, string dir) => w[0] switch
    {
        "info" => Info(VectorVerify.DirInfo(dir)),
        "scrub" => VectorVerify.Scrub(dir) is var r ? $"scrub gen {r.Generation} segments {r.Segments} bytes {r.BytesChecked} superseded {B(r.Superseded)}" : "",
        "retire" => VectorVerify.RetirePrevious(dir) is var t ? $"retire gen {t.Generation} retired {B(t.Retired)} of {Opt(t.RetiredGeneration)} freed {t.BytesFreed}" : "",
        "compact" => Compact(w[1], dir),
        "verify" => VectorInstall.VerifySegment(Path.Combine(release, w[1]), File.ReadAllText(Path.Combine(release, w[2]))) is var v
            ? $"verify {v.SegmentId} {v.Kind} {v.FromLibraryVersion} {v.ToLibraryVersion} {v.Slots} {v.Blocks} {B(v.ManifestChecked)}" : "",
        "install" => Install(Path.Combine(release, w[1]), File.ReadAllText(Path.Combine(release, w[2])), dir),
        "damage" => Damaged(dir),
        _ => throw new InvalidOperationException($"unknown step {w[0]}"),
    };

    static string Damaged(string dir) { Damage(dir); return "damaged"; }

    static string Info(VectorDirInfo i)
    {
        var s = new StringBuilder($"info present {B(i.Present)} digest {i.IdentityDigest} family {i.ModelFamilyId} libver {i.LibraryVersion} tag {i.LibraryReleaseTag} gen {i.Generation} live {i.SlotsLive} dead {i.SlotsDead} bytes {i.BytesOnDisk} needs {B(i.NeedsCompaction)} recovered {B(i.RecoveredFromPrevious)} chunking {i.ChunkingIdentity} key {i.SetKey}");
        foreach (var g in i.Segments)
            s.Append($"\n  seg {g.Id} {g.Kind} {g.FromLibraryVersion} {g.ToLibraryVersion} {g.Slots} {g.SlotsDead} {g.ForeignUnresolved} {g.Size}");
        return s.ToString();
    }

    static string Compact(string how, string dir)
    {
        var policy = new VectorCompactionPolicy { Force = how is "force" or "refresh" };
        var r = VectorCompact.Compact(dir, policy, how == "refresh" ? new FakeLive(3) : null);
        return $"compact {B(r.Compacted)} reason {r.Reason} gen {r.Generation} bytes {r.BytesBefore} -> {r.BytesAfter} slots {r.SlotsBefore} -> {r.SlotsAfter} pruned {r.RecordsPruned} refreshed {r.HintsRefreshed}";
    }

    static string Install(string segment, string manifest, string dir)
    {
        var r = VectorInstall.Install(dir, segment, manifest, Sha(Encoding.UTF8.GetBytes(manifest)));
        return $"install {r.Kind} libver {r.LibraryVersion} gen {r.Generation} segments {r.Segments} added {r.SlotsAdded} tombstones {r.TombstonesApplied} duplicates {r.DuplicatesRemoved} unresolved {r.ForeignUnresolved} bytes {r.BytesOnDisk} needs {B(r.NeedsCompaction)} already {B(r.AlreadyApplied)}";
    }

    /// <summary><c>oxv-install-parity &lt;mode&gt; &lt;release&gt; &lt;set dir&gt; &lt;rust out&gt;</c>.</summary>
    public static int Run(string mode, string release, string dir, string rustOut)
    {
        var sw = Stopwatch.StartNew();
        var o = new StringBuilder();
        string[] steps = Steps(mode);
        for (int n = 0; n < steps.Length; n++)
        {
            o.Append($"step {n} {steps[n]}\n");
            var t = Stopwatch.StartNew();
            string line;
            try { line = Step(steps[n].Split(' '), release, dir); }
            catch (Exception e)
            {
                line = $"error {Tag(e)}";
                Console.WriteLine($"step {n} {steps[n]}: {e.GetType().Name}: {e.Message}");
            }
            Console.WriteLine($"time step {n} {steps[n]} c# {t.Elapsed.TotalMilliseconds:F0} ms");
            o.Append(line).Append('\n');
            State(dir, o);
        }
        Console.WriteLine($"time all steps c# {sw.Elapsed.TotalMilliseconds:F0} ms");
        return Compare(o.ToString(), rustOut);
    }

    static int Compare(string mine, string rustOut)
    {
        string theirs = File.ReadAllText(rustOut);
        if (mine == theirs)
        {
            Console.WriteLine($"identical: {mine.Split('\n').Length - 1} lines, {mine.Split('\n').Count(l => l.StartsWith("error ", StringComparison.Ordinal))} refusals");
            Console.WriteLine("ALL OK");
            return 0;
        }
        var a = mine.Split('\n');
        var b = theirs.Split('\n');
        int shown = 0;
        for (int i = 0; i < Math.Max(a.Length, b.Length) && shown < 30; i++)
        {
            string x = i < a.Length ? a[i] : "<none>", y = i < b.Length ? b[i] : "<none>";
            if (x == y) continue;
            shown++;
            Console.WriteLine($"FAIL line {i + 1}:\n  rust {y}\n  c#   {x}");
        }
        File.WriteAllText(rustOut + ".cs.txt", mine);
        Console.WriteLine($"{a.Length} vs {b.Length} lines; FAILED");
        return 1;
    }

    /// <summary><c>oxv-lock-hold &lt;dir&gt; &lt;seconds&gt;</c>: holds the set's lock as an install does.</summary>
    public static int LockHold(string dir, int seconds)
    {
        using var held = SetFiles.SetLock.Take(dir);
        Console.WriteLine("held");
        Thread.Sleep(TimeSpan.FromSeconds(seconds));
        return 0;
    }

    /// <summary><c>oxv-lock-try &lt;dir&gt;</c>: what a compaction gets while another process holds the lock.</summary>
    public static int LockTry(string dir)
    {
        try { VectorCompact.Compact(dir, new VectorCompactionPolicy { Force = true }); Console.WriteLine("lock-try taken"); }
        catch (Exception e) { Console.WriteLine($"lock-try {Tag(e)}"); }
        return 0;
    }

    /// <summary><c>oxv-rename-open &lt;dir&gt;</c>: a pointer file replaced (SetFiles.WriteAtomically) while a reader holds it
    /// open, as a search does when an install commits: the replace must succeed, new readers see the new bytes, the open
    /// reader keeps the old ones.</summary>
    public static int RenameOpen(string dir)
    {
        Directory.CreateDirectory(dir);
        string path = Path.Combine(dir, "CURRENT");
        File.WriteAllText(path, "old");
        using var reader = SetFiles.Open(path, FileMode.Open, FileAccess.Read);
        try { SetFiles.WriteAtomically(path, Encoding.UTF8.GetBytes("new")); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Console.WriteLine($"rename-open FAIL: the replace failed while a reader holds the file: 0x{e.HResult:x8} {e.Message}");
            return 1;
        }
        var held = new byte[3];
        reader.ReadExactly(held);
        string now = Encoding.UTF8.GetString(SetFiles.ReadAll(path)), old = Encoding.UTF8.GetString(held);
        Console.WriteLine($"rename-open: replaced while held; new readers read {now}, the open reader reads {old}");
        return now == "new" && old == "old" ? 0 : 1;
    }

    /// <summary><c>oxv-disk-full &lt;dir&gt;</c>: writes into dir until the disk is full; the IOException must read as a full
    /// disk (SetFiles.IsDiskFull, Rust's StorageFull).</summary>
    public static int DiskFull(string dir)
    {
        string path = Path.Combine(dir, "fill.bin");
        var block = new byte[1 << 20];
        try
        {
            using var f = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 1, FileOptions.WriteThrough);
            for (int i = 0; i < 1 << 16; i++) f.Write(block);
            Console.WriteLine("disk-full FAIL: 64 GiB written without a full disk");
            return 1;
        }
        catch (IOException e)
        {
            bool full = SetFiles.IsDiskFull(e);
            Console.WriteLine($"disk-full HResult 0x{e.HResult:x8} full {B(full)}: {e.Message}");
            return full ? 0 : 1;
        }
        finally { try { File.Delete(path); } catch (IOException) { } }
    }
}
