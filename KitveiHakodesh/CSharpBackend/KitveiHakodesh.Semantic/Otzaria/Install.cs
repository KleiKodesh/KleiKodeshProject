using System.Text;
using ZstdSharp;
using static KitveiHakodesh.Semantic.Otzaria.SetFiles;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>What <see cref="VectorInstall.VerifySegment"/> checked (install.rs <c>VerifyReport</c>).</summary>
public sealed record VectorVerifyReport(string SegmentId, string Kind, uint FromLibraryVersion, uint ToLibraryVersion, ulong Slots,
    ulong Blocks, bool ManifestChecked);

/// <summary>What <see cref="VectorInstall.Install"/> did (install.rs <c>InstallReport</c>).</summary>
public sealed record VectorInstallReport(string Kind, uint LibraryVersion, ulong Generation, uint Segments, ulong SlotsAdded,
    ulong TombstonesApplied, ulong DuplicatesRemoved, ulong ForeignUnresolved, ulong BytesOnDisk, bool NeedsCompaction, bool AlreadyApplied);

/// <summary>
/// Installing a downloaded vector segment into an Otzaria vector set: a port of the engine's seforim-vectors
/// install.rs (itself Otzaria's sidecar <c>install_package</c>), step for step: a base starts a new set, a delta goes
/// on the current generation (its tombstones and shipped keys kill older slots, its foreign records link to the live
/// older slot holding their key), written as a new generation (<c>gen-NNNNNN/set.json</c>, <c>.del</c>,
/// <c>.links</c>, <c>PREVIOUS</c> then <c>CURRENT</c>, then garbage). <c>recover</c> before every install; a cancel
/// leaves the set as it was. Streamed: the segment is read in 1 MiB blocks or through its map, never whole.
/// </summary>
public static unsafe class VectorInstall
{
    private const string ReleaseFormat = "otzaria-vectors-release";
    private const string SourceNormPolicy = "rot-head-source-norm-v1";

    /// <summary>versioning.rs <c>IdentityField::ALL</c>: (path, JSON pointer).</summary>
    private static readonly (string Path, string Pointer)[] IdentityFields =
    [
        ("text.line_text_version", "/text/line_text_version"),
        ("text.key_version", "/text/key_version"),
        ("model.family_id", "/model/family_id"),
        ("model.tokenizer_checksum", "/model/tokenizer_checksum"),
        ("model.embedding_dim", "/model/embedding_dim"),
        ("model.pooling", "/model/pooling"),
        ("model.max_tokens", "/model/max_tokens"),
        ("model.query_max_tokens", "/model/query_max_tokens"),
        ("model.embedding_text_version", "/model/embedding_text_version"),
        ("model.normalization_version", "/model/normalization_version"),
        ("model.chunking_identity", "/model/chunking_identity"),
        ("model.query_packages", "/model/query_packages"),
        ("store.backend_id", "/store/backend_id"),
        ("store.store_format_version", "/store/store_format_version"),
        ("store.vector_precision", "/store/vector_precision"),
        ("store.vector_normalization", "/store/vector_normalization"),
    ];

    internal sealed class ReleaseManifest
    {
        public string Format = "", Kind = "", IdentityDigest = "", CodecParamsSha256 = "", LibraryReleaseTag = "", SegmentId = "";
        public string SegmentSha256 = "", PackageDigest = "";
        public uint FormatVersion, FromLibraryVersion, ToLibraryVersion;
        public JValue Identity = JValue.Null, Provenance = JValue.Null;
        public ulong Books, Slots, Extras, Foreign, Tombstones, SegmentSize;
    }

    // ---- manifest ----

    private static string? IdentityValue(JValue identity, string path, string pointer)
    {
        var v = identity.Pointer(pointer);
        if (path is "model.query_max_tokens" or "store.vector_normalization" && v is null or JNull) return null;
        VectorInstallException Missing() => Fail(VectorInstallKind.Corrupt, $"its identity has no {path} of the type the sidecar reads");
        bool text = path is "model.family_id" or "model.tokenizer_checksum" or "model.pooling" or "store.backend_id"
            or "store.vector_precision" or "store.vector_normalization";
        switch (v ?? throw Missing())
        {
            case JStr s when text: return s.Value;
            case JNum n when !text && n.Kind == JNum.K.Pos && path != "model.query_packages": return n.Pos.ToString(System.Globalization.CultureInfo.InvariantCulture);
            case JArr packages when path == "model.query_packages":
                var all = new List<string>();
                foreach (var p in packages.Items)
                {
                    if (p.Get("checksum")?.AsStr is not { } c || p.Get("quantization")?.AsStr is not { } q) throw Missing();
                    all.Add($"{c} {q}");
                }
                all.Sort(Utf8Order.Instance);
                return string.Join(",", all);
            default: throw Missing();
        }
    }

    private static void IdentityLines(JValue identity, StringBuilder text)
    {
        foreach (var (path, pointer) in IdentityFields)
            if (IdentityValue(identity, path, pointer) is { } v) text.Append(path).Append('=').Append(v).Append('\n');
    }

    /// <summary>versioning.rs <c>identity_digest_hex</c>.</summary>
    internal static string IdentityDigest(JValue identity)
    {
        var text = new StringBuilder("otzaria-vector-identity-v1\n");
        IdentityLines(identity, text);
        return Sha256Hex(Encoding.UTF8.GetBytes(text.ToString()));
    }

    /// <summary>package.rs <c>IndexPackage::digest</c> of the package a release manifest describes.</summary>
    internal static string PackageDigest(ReleaseManifest m)
    {
        var text = new StringBuilder("otzaria-artifact-digest-v2\nmetadata_version=3\n");
        IdentityLines(m.Identity, text);
        string S(string p) => m.Provenance.Pointer(p)?.AsStr ?? throw Fail(VectorInstallKind.Corrupt, $"its provenance has no {p}");
        text.Append($"kind={m.Kind}\n");
        text.Append($"from_library_version={m.FromLibraryVersion}\n");
        text.Append($"to_library_version={m.ToLibraryVersion}\n");
        text.Append($"library_release_tag={m.LibraryReleaseTag}\n");
        text.Append($"counts books={m.Books} slots={m.Slots} extras={m.Extras} foreign={m.Foreign} tombstones={m.Tombstones}\n");
        string a = S("/passage_package/checksum"), b = S("/passage_package/quantization"), c = S("/worker/backend"), d = S("/worker/device");
        text.Append($"provenance passage_package={a} {b} worker={c} {d}\n");
        text.Append($"total_size_bytes={m.SegmentSize}\n");
        text.Append($"payload segment.oxv={m.SegmentSha256} {m.SegmentSize}\n");
        return Sha256Hex(Encoding.UTF8.GetBytes(text.ToString()));
    }

    internal static ReleaseManifest ReadManifest(string json)
    {
        var o = SerdeJson.Obj(SerdeJson.Parse(json), "ReleaseManifest");
        var counts = SerdeJson.Obj(o.Field("counts") ?? throw new SerdeJsonException("missing field `counts`"), "Counts");
        var segment = SerdeJson.Obj(o.Field("segment") ?? throw new SerdeJsonException("missing field `segment`"), "ReleaseSegment");
        return new ReleaseManifest
        {
            Format = SerdeJson.Str(o, "format"), FormatVersion = SerdeJson.U32(o, "formatVersion"), Kind = SerdeJson.Str(o, "kind"),
            Identity = SerdeJson.ReqVal(o, "identity"), IdentityDigest = SerdeJson.Str(o, "identityDigest"),
            CodecParamsSha256 = SerdeJson.Str(o, "codecParamsSha256"), FromLibraryVersion = SerdeJson.U32Or0(o, "fromLibraryVersion"),
            ToLibraryVersion = SerdeJson.U32(o, "toLibraryVersion"), LibraryReleaseTag = SerdeJson.Str(o, "libraryReleaseTag"),
            SegmentId = SerdeJson.Str(o, "segmentId"),
            Books = SerdeJson.U64Or0(counts, "books"), Slots = SerdeJson.U64(counts, "slots"), Extras = SerdeJson.U64Or0(counts, "extras"),
            Foreign = SerdeJson.U64Or0(counts, "foreign"), Tombstones = SerdeJson.U64Or0(counts, "tombstones"),
            SegmentSha256 = SerdeJson.Str(segment, "sha256"), SegmentSize = SerdeJson.U64(segment, "size"),
            PackageDigest = SerdeJson.Str(o, "packageDigest"), Provenance = SerdeJson.Val(o, "provenance"),
        };
    }

    internal static ReleaseManifest ParseManifest(string json)
    {
        ReleaseManifest m;
        try { m = ReadManifest(json); }
        catch (SerdeJsonException e)
        {
            throw Fail(VectorInstallKind.Incompatible, $"its release manifest is not one this build reads: {e.Message}");
        }
        if (m.Format != ReleaseFormat || m.FormatVersion != 1)
            throw Fail(VectorInstallKind.Incompatible, $"it is {m.Format} version {m.FormatVersion}, and this build reads {ReleaseFormat} version 1");
        if (m.SegmentId.Length != 32 || !m.SegmentId.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f'))
            throw Fail(VectorInstallKind.Corrupt, "a segment id is 32 lowercase hex digits");
        if (m.Identity.Pointer("/store/vector_normalization") is { IsNull: false } policy)
        {
            string? precision = m.Identity.Pointer("/store/vector_precision")?.AsStr;
            if (policy.AsStr != SourceNormPolicy || precision != "rot192-i8i4")
                throw Fail(VectorInstallKind.Incompatible, $"vector normalization {policy} is not one this build reads");
        }
        string digest = IdentityDigest(m.Identity);
        if (digest != m.IdentityDigest)
            throw Fail(VectorInstallKind.Corrupt, $"its identity digest is {m.IdentityDigest}, and its identity's is {digest}");
        if (PackageDigest(m) != m.PackageDigest)
            throw Fail(VectorInstallKind.Corrupt, "its package digest is not the digest of the package it describes");
        return m.Kind switch
        {
            "base" or "delta" => m,
            "compacted" => throw Fail(VectorInstallKind.Incompatible, "a compacted segment is made on a device and never published"),
            _ => throw Fail(VectorInstallKind.Incompatible, $"kind {m.Kind}"),
        };
    }

    /// <summary>install.rs <c>check_header</c>.</summary>
    private static void CheckHeader(ReleaseManifest m, Oxv seg)
    {
        var b = new ReadOnlySpan<byte>(seg.Base, 4096);
        void Disagree(string what, string header, string declared) =>
            throw Fail(VectorInstallKind.Corrupt, $"the segment's {what} is {header}, and its manifest declares {declared}");
        if (Hex(b[32..48]) != m.SegmentId) Disagree("id", Hex(b[32..48]), m.SegmentId);
        if (Hex(b[48..80]) != m.IdentityDigest) Disagree("identity digest", Hex(b[48..80]), m.IdentityDigest);
        if (Hex(b[80..112]) != m.CodecParamsSha256) Disagree("codec epoch", Hex(b[80..112]), m.CodecParamsSha256);
        if (m.Identity.Pointer("/store/vector_precision")?.AsStr is { } p && seg.Codec.Name != p) Disagree("codec", seg.Codec.Name, p);
        if (m.Identity.Pointer("/store/store_format_version")?.AsU64 is { } v && seg.Format != v)
            Disagree("segment format", seg.Format.ToString(), v.ToString());
        if (seg.Kind != m.Kind || seg.FromLibraryVersion != m.FromLibraryVersion || seg.ToLibraryVersion != m.ToLibraryVersion)
            Disagree("place in the chain", $"{seg.Kind} {seg.FromLibraryVersion}-{seg.ToLibraryVersion}",
                $"{m.Kind} {m.FromLibraryVersion}-{m.ToLibraryVersion}");
        var counts = ((ulong)Oxv.U32(b, 144), Oxv.U64(b, 112), Oxv.U64(b, 120), Oxv.U64(b, 128), Oxv.U64(b, 136));
        var declared = (m.Books, m.Slots, m.Extras, m.Foreign, m.Tombstones);
        if (counts != declared) Disagree("counts", counts.ToString(), declared.ToString());
        if (seg.ReleaseTag != m.LibraryReleaseTag) Disagree("release tag", seg.ReleaseTag, m.LibraryReleaseTag);
    }

    /// <summary>install.rs <c>check_expected_model</c> (loaded: the checksum of the query package an open loaded).</summary>
    internal static void CheckExpectedModel(JValue identity, string modelJson, string? loaded)
    {
        JValue expected;
        try { expected = SerdeJson.Parse(modelJson); }
        catch (SerdeJsonException e) { throw Fail(VectorInstallKind.Invalid, $"model.json: {e.Message}"); }
        var mismatches = new List<string>();
        static List<string> Checksums(JValue? v) =>
            (v as JArr)?.Items.Select(p => p.Get("checksum")?.AsStr).Where(c => c != null).Select(c => c!).ToList() ?? [];
        foreach (var (path, _) in IdentityFields)
        {
            if (!path.StartsWith("model.", StringComparison.Ordinal)) continue;
            string key = path["model.".Length..];
            var wanted = expected.Get(key);
            if (wanted == null && key is "family_id" or "chunking_identity") throw Fail(VectorInstallKind.Invalid, $"model.json has no {key}");
            if (wanted is null or JNull) continue;
            var artifact = identity.Pointer("/model/" + key);
            bool agrees;
            if (key == "query_packages" && loaded != null)
                agrees = Checksums(artifact).Any(c => c.Equals(loaded, StringComparison.OrdinalIgnoreCase))
                    && Checksums(wanted).Any(c => c.Equals(loaded, StringComparison.OrdinalIgnoreCase));
            else if (key == "query_packages")
            {
                var accepted = (artifact as JArr)?.Items.Select(p => p.Get("checksum")).Where(c => c != null).ToList() ?? [];
                agrees = wanted is JArr w && w.Items.All(p => p.Get("checksum") is { } c && accepted.Any(a => a!.Equals(c)));
            }
            else agrees = artifact != null && artifact.Equals(wanted);
            if (!agrees) mismatches.Add($"{path}: release {artifact?.ToString() ?? "none"}, model {wanted}");
        }
        if (mismatches.Count > 0)
            throw Fail(VectorInstallKind.Incompatible, $"the release is not of the query model: {string.Join("; ", mismatches)}");
    }

    // ---- verify ----

    /// <summary>install.rs <c>verify_segment</c>: header and directory, every block CRC and, given its release manifest,
    /// that the header is the one it describes.</summary>
    public static VectorVerifyReport VerifySegment(string path, string? manifestJson, CancellationToken cancel = default)
    {
        using var seg = Oxv.Open(path);
        var (blocks, _) = VerifyBlocks(seg, cancel);
        if (manifestJson != null) CheckHeader(ParseManifest(manifestJson), seg);
        return new VectorVerifyReport(Hex(new ReadOnlySpan<byte>(seg.Base + 32, 16)), seg.Kind, seg.FromLibraryVersion, seg.ToLibraryVersion,
            seg.SlotCount, blocks, manifestJson != null);
    }

    // ---- install ----

    /// <summary>install.rs <c>install_with</c>: installs the <c>.oxv</c> (or <c>.oxv.zst</c>, expanded into
    /// <c>incoming/</c> first) at segment, as manifestJson describes it, into the set at dir. A segment inside
    /// <c>&lt;dir&gt;/incoming/</c> is moved into the set, any other copied.</summary>
    public static VectorInstallReport Install(string dir, string segment, string manifestJson, string? publishedSha256 = null,
        string? expectedModelJson = null, CancellationToken cancel = default)
    {
        using var setLock = SetLock.Take(dir);
        Expansion? expanded = null;
        try
        {
            if (Path.GetExtension(segment) == ".zst") expanded = ExpandSegment(segment, dir, cancel);
            return InstallPlain(dir, expanded?.Segment ?? segment, manifestJson, publishedSha256, expectedModelJson, cancel);
        }
        finally { expanded?.Dispose(); }
    }

    private static VectorInstallReport InstallPlain(string dir, string segment, string manifestJson, string? published, string? model,
        CancellationToken cancel)
    {
        Recover(dir);
        try { return InstallLocked(dir, segment, manifestJson, published, model, cancel); }
        catch (OperationCanceledException)
        {
            try { Recover(dir); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }

    // search_engine.rs EXPANDING_PREFIX / EXPANSION_LOCK / EXPANSION_LOCK_ATTEMPTS / STRAY_EXPANSION_AGE
    private const string ExpandingPrefix = ".expanding-";
    private const string ExpansionLock = ".lock";
    private const int ExpansionLockAttempts = 3;
    private static readonly TimeSpan StrayExpansionAge = TimeSpan.FromHours(1);
    private static long _nextExpansion;

    /// <summary>search_engine.rs <c>remove_abandoned_expansions</c>. Best effort.</summary>
    private static void RemoveAbandonedExpansions(string incoming)
    {
        List<string> names;
        try { names = Directory.EnumerateFileSystemEntries(incoming).Select(p => Path.GetFileName(p)).Where(n => n.StartsWith(ExpandingPrefix, StringComparison.Ordinal)).ToList(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return; }
        static void Remove(string path) { try { File.Delete(path); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }
        foreach (var name in names)
        {
            string path = Path.Combine(incoming, name);
            if (name.EndsWith(ExpansionLock, StringComparison.Ordinal))
            {
                string stem = name[..^ExpansionLock.Length];
                FileStream lockFile;
                try { lockFile = Open(path, FileMode.Open, FileAccess.Write); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { continue; }
                bool taken;
                try { taken = TryLock(lockFile); } catch (IOException) { taken = false; }
                if (taken)
                {
                    Remove(Path.Combine(incoming, stem + ".oxv"));
                    lockFile.Dispose(); // Windows cannot remove a file this process holds open
                    Remove(path);
                }
                else lockFile.Dispose();
                continue;
            }
            string s = name.EndsWith(".oxv", StringComparison.Ordinal) ? name[..^4] : name;
            if (names.Contains(s + ExpansionLock)) continue;
            bool old;
            try { old = DateTime.UtcNow - File.GetLastWriteTimeUtc(path) > StrayExpansionAge && File.Exists(path); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { old = false; }
            if (old) Remove(path);
        }
    }

    /// <summary>search_engine.rs <c>Expansion</c>: dropping it removes the segment (when the install did not move
    /// it) and then the lock file.</summary>
    private sealed class Expansion : IDisposable
    {
        public string? Segment;
        public (FileStream File, string Path)? Lock;
        public void Dispose()
        {
            if (Segment is { } s) { Segment = null; try { File.Delete(s); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }
            if (Lock is { } l)
            {
                Lock = null;
                l.File.Dispose();
                try { File.Delete(l.Path); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
        }
    }

    private static string ExpansionStem()
    {
        long t = (DateTimeOffset.UtcNow - DateTimeOffset.UnixEpoch).Ticks * 100;
        return $"{ExpandingPrefix}{Environment.ProcessId}-{t:x}-{Interlocked.Increment(ref _nextExpansion) - 1}";
    }

    /// <summary>search_engine.rs <c>expand_segment</c>.</summary>
    private static Expansion ExpandSegment(string compressed, string dir, CancellationToken cancel)
    {
        string incoming = Path.Combine(dir, "incoming");
        VectorInstallException Writing(Exception e) => Fail(e is IOException io && (IsDiskFull(io) || IsQuotaExceeded(io)) ? VectorInstallKind.NoSpace : VectorInstallKind.Internal,
            $"expanding into {incoming}: {e.Message}");
        try { Directory.CreateDirectory(incoming); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw Writing(e); }
        RemoveAbandonedExpansions(incoming);
        FileStream source;
        try { source = Open(compressed, FileMode.Open, FileAccess.Read); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw Fail(VectorInstallKind.Internal, $"reading {compressed}: {e.Message}"); }
        using var sourceOwner = source;
        VectorInstallException Damaged(Exception e) => Fail(VectorInstallKind.Corrupt, $"{compressed} does not expand as zstd: {e.Message}");
        int attempts = 0;
        string stem;
        (FileStream, string) lockHeld;
        while (true)
        {
            attempts++;
            stem = ExpansionStem();
            string path = Path.Combine(incoming, stem + ExpansionLock);
            FileStream file;
            try { file = Open(path, FileMode.CreateNew, FileAccess.Write); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw Writing(e); }
            bool locked;
            try { locked = TryLock(file) && File.Exists(path); }
            catch (IOException e)
            {
                file.Dispose();
                try { File.Delete(path); } catch (Exception x) when (x is IOException or UnauthorizedAccessException) { }
                throw Writing(e);
            }
            if (locked) { lockHeld = (file, path); break; }
            file.Dispose();
            try { File.Delete(path); } catch (Exception x) when (x is IOException or UnauthorizedAccessException) { }
            if (attempts == ExpansionLockAttempts)
                throw Fail(VectorInstallKind.Busy,
                    $"another install's cleanup of {incoming} took this one's expansion lock {attempts} times; try again once it has finished");
        }
        var expansion = new Expansion { Lock = lockHeld };
        try
        {
            string segPath = Path.Combine(incoming, stem + ".oxv");
            FileStream sink;
            try { sink = Open(segPath, FileMode.CreateNew, FileAccess.Write); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw Writing(e); }
            expansion.Segment = segPath;
            using (sink)
            {
                DecompressionStream decoder;
                try { decoder = new DecompressionStream(source, 1 << 20, leaveOpen: true); }
                catch (Exception e) when (e is ZstdException or IOException or InvalidDataException) { throw Damaged(e); }
                using (decoder)
                {
                    var buffer = new byte[1 << 20];
                    while (true)
                    {
                        cancel.ThrowIfCancellationRequested();
                        int read;
                        try { read = decoder.Read(buffer, 0, buffer.Length); }
                        catch (Exception e) when (e is ZstdException or IOException or InvalidDataException or EndOfStreamException) { throw Damaged(e); }
                        if (read == 0) break;
                        try { sink.Write(buffer, 0, read); }
                        catch (IOException e) { throw Writing(e); }
                    }
                }
                try { sink.Flush(true); }
                catch (IOException e) { throw Writing(e); }
            }
            return expansion;
        }
        catch { expansion.Dispose(); throw; }
    }

    private sealed class Want
    {
        public bool Tombstone, Shipped;
        public List<uint> Foreign = [];
    }

    private static bool UsableBase(string dir, Pointer p) =>
        ReadGeneration(dir, p) is { } d && !d.Segments.Any(s => Condemned(dir, s.Id, s.Sha256));

    private static bool SameDir(string? a, string b)
    {
        if (a == null || !Directory.Exists(a) || !Directory.Exists(b)) return false;
        static string Canon(string p)
        {
            var info = new DirectoryInfo(Path.GetFullPath(p));
            var target = info.ResolveLinkTarget(true);
            return Path.TrimEndingDirectorySeparator((target?.FullName ?? info.FullName));
        }
        return string.Equals(Canon(a), Canon(b), OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);
    }

    private static VectorInstallReport InstallLocked(string dir, string segment, string manifestJson, string? published, string? model,
        CancellationToken cancel)
    {
        if (published != null)
        {
            string actual = Sha256Hex(Encoding.UTF8.GetBytes(manifestJson));
            if (actual != published) throw Fail(VectorInstallKind.NotPublished, $"the manifest is {actual}, and the published one {published}");
        }
        var m = ParseManifest(manifestJson);
        if (model != null) CheckExpectedModel(m.Identity, model, null);

        // The generation it goes on (CURRENT, else PREVIOUS, as the set opens: one a verdict condemns is passed over).
        Pointer? basePointer = new[] { ReadPointer(dir, "CURRENT"), ReadPointer(dir, "PREVIOUS") }
            .Select(r => r.Value).Where(p => p != null).FirstOrDefault(p => UsableBase(dir, p!));
        SetDocument? doc = null;
        VectorSet? set = null;
        try
        {
            if (m.Kind == "delta")
            {
                if (basePointer == null) throw Fail(VectorInstallKind.Incompatible, "a delta needs an installed base for it to apply to");
                doc = ReadGeneration(dir, basePointer)!;
                set = VectorSet.Open(dir);
            }
            if (doc != null && set != null)
            {
                if (set.Generation != doc.Generation) throw Fail(VectorInstallKind.Internal, "the set opened another generation than its pointer names");
                if (m.IdentityDigest != doc.IdentityDigest)
                    throw Fail(VectorInstallKind.Incompatible, $"its identity digest is {m.IdentityDigest}, and the set's is {doc.IdentityDigest}");
                if (m.CodecParamsSha256 != doc.CodecParamsSha256)
                    throw Fail(VectorInstallKind.Incompatible, $"it is of codec epoch {m.CodecParamsSha256}, and the set of {doc.CodecParamsSha256}");
                if (m.ToLibraryVersion <= doc.LibraryVersion)
                    return new VectorInstallReport(m.Kind, doc.LibraryVersion, doc.Generation, (uint)doc.Segments.Count, 0, 0, 0, 0,
                        doc.Stats.Bytes, NeedsCompaction(doc), true);
                if (m.FromLibraryVersion != doc.LibraryVersion)
                    throw Fail(VectorInstallKind.Incompatible,
                        $"it goes from version {m.FromLibraryVersion} to {m.ToLibraryVersion}, and the set stands at {doc.LibraryVersion}");
            }

            // Stage: take it from incoming/, else copy it; then size, hash, header, blocks.
            string incoming = Path.Combine(dir, "incoming");
            bool taking = SameDir(Path.GetDirectoryName(Path.GetFullPath(segment)), incoming);
            string staged;
            if (taking) staged = segment;
            else
            {
                string staging = Path.Combine(dir, "staging");
                Directory.CreateDirectory(staging);
                staged = Path.Combine(staging, m.SegmentId + ".oxv");
                try { CopyChecked(segment, staged, cancel); }
                catch
                {
                    try { File.Delete(staged); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
                    throw;
                }
            }
            string sha;
            Oxv newSeg;
            try
            {
                long size = new FileInfo(staged).Length;
                if ((ulong)size != m.SegmentSize)
                    throw Fail(VectorInstallKind.Corrupt, $"the segment is {size} bytes, and its manifest declares {m.SegmentSize}");
                sha = HashFile(staged, cancel);
                if (sha != m.SegmentSha256) throw Fail(VectorInstallKind.Corrupt, $"the segment hashes to {sha}, and its manifest declares {m.SegmentSha256}");
                newSeg = Oxv.Open(staged);
                try
                {
                    CheckHeader(m, newSeg);
                    VerifyBlocks(newSeg, cancel);
                }
                catch { newSeg.Dispose(); throw; }
            }
            catch
            {
                if (!taking) { try { File.Delete(staged); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }
                throw;
            }

            // The new generation's segments, dead slots and links (NewGeneration::push).
            var entries = new List<SetSegment>();
            var deleted = new List<ulong[]>();
            var links = new List<OxvLink[]?>();
            ulong tombstonesApplied = 0, duplicatesRemoved = 0, foreignUnresolved = 0;
            JValue identity;
            using (newSeg)
            {
                if (doc != null && set != null)
                {
                    identity = doc.Identity;
                    if (doc.Segments.Any(s => s.Id == m.SegmentId)) throw Fail(VectorInstallKind.Corrupt, $"segment {m.SegmentId} is in the generation already");
                    entries = doc.Segments.Select(s => s.Clone()).ToList();
                    deleted = set.Deleted.Select(d => (ulong[])d.Clone()).ToList();
                    for (int i = 0; i < doc.Segments.Count; i++) links.Add(doc.Segments[i].Links != null ? (OxvLink[])set.Links[i].Clone() : null);
                    var wants = new Dictionary<OxvKey, Want>();
                    Want W(OxvKey k)
                    {
                        if (!wants.TryGetValue(k, out var w)) wants[k] = w = new Want();
                        return w;
                    }
                    for (uint i = 0; i < newSeg.TombstoneCount; i++) W(newSeg.Tombstone(i)).Tombstone = true;
                    for (uint slot = 0; slot < newSeg.SlotCount; slot++)
                    {
                        var want = W(newSeg.Key(slot));
                        if (want.Shipped) throw Fail(VectorInstallKind.Corrupt, $"segment {m.SegmentId} ships key {KeyHex(newSeg, slot)} twice");
                        want.Shipped = true;
                    }
                    uint foreign = newSeg.ForeignCount;
                    for (uint i = 0; i < foreign; i++) W(newSeg.ForeignRecord(i).Key).Foreign.Add(i);
                    var newLinks = new OxvLink[foreign];
                    Array.Fill(newLinks, new OxvLink(0, OxvLink.Unresolved, 0));
                    for (int seg = 0; seg < set.Segments.Length; seg++)
                    {
                        var older = set.Segments[seg];
                        var dead = deleted[seg];
                        for (uint slot = 0; slot < older.SlotCount; slot++)
                        {
                            if (slot % (1u << 20) == 0) cancel.ThrowIfCancellationRequested();
                            int w = (int)(slot / 64);
                            ulong bit = 1UL << (int)(slot % 64);
                            if ((dead[w] & bit) != 0) continue;
                            if (!wants.TryGetValue(older.Key(slot), out var want)) continue;
                            if (want.Tombstone) { dead[w] |= bit; tombstonesApplied++; }
                            else if (want.Shipped) { dead[w] |= bit; duplicatesRemoved++; }
                            if ((dead[w] & bit) == 0)
                                foreach (uint i in want.Foreign) newLinks[i] = new OxvLink((ushort)seg, 0, slot);
                        }
                    }
                    foreignUnresolved = (ulong)newLinks.Count(l => (l.Flags & OxvLink.Unresolved) != 0);
                    links.Add(newLinks);
                }
                else
                {
                    identity = m.Identity;
                    links.Add(null);
                }
                deleted.Add(new ulong[(newSeg.SlotCount + 63) / 64]);
            }
            entries.Add(new SetSegment
            {
                Id = m.SegmentId, File = $"segments/{m.SegmentId}.oxv", Kind = m.Kind, From = m.FromLibraryVersion, To = m.ToLibraryVersion,
                Sha256 = m.SegmentSha256, Size = m.SegmentSize, Slots = m.Slots, PackageDigest = m.PackageDigest, Provenance = m.Provenance,
            });
            string identityDigest = doc?.IdentityDigest ?? m.IdentityDigest;
            string codecParams = doc?.CodecParamsSha256 ?? m.CodecParamsSha256;
            set?.Dispose();
            set = null;

            // Place the segment (files.rs place_segment) and its manifest.
            Directory.CreateDirectory(Path.Combine(dir, "segments"));
            string target = Path.Combine(dir, "segments", m.SegmentId + ".oxv");
            bool kept = File.Exists(target) && HashFile(target, cancel) == sha;
            if (!kept)
            {
                if (File.Exists(target))
                {
                    string held = HashFile(target, cancel);
                    bool live = new[] { "CURRENT", "PREVIOUS" }.Select(n => ReadPointer(dir, n).Value).Where(p => p != null)
                        .Select(p => ReadGeneration(dir, p!)).Where(d => d != null)
                        .Any(d => d!.Segments.Any(s => s.Id == m.SegmentId && s.Sha256 == held));
                    if (live) throw Fail(VectorInstallKind.Incompatible, $"segment id {m.SegmentId} is taken by other bytes ({held})");
                }
                Rename(staged, target);
                SyncDir(Path.Combine(dir, "segments"));
            }
            void PutBack()
            {
                if (taking && !kept) { try { Rename(target, segment); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }
            }
            try { SettleVerdict(dir, m.SegmentId, sha); }
            catch { PutBack(); throw; }

            SetDocument document;
            try
            {
                WriteAtomically(Path.Combine(dir, "segments", m.SegmentId + ".package.json"), Encoding.UTF8.GetBytes(manifestJson));
                document = Commit(dir, entries, deleted, links, identity, identityDigest, codecParams, m.ToLibraryVersion, m.LibraryReleaseTag,
                    basePointer);
            }
            catch { PutBack(); throw; }
            if (kept) { try { File.Delete(staged); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } }
            var report = new VectorInstallReport(m.Kind, document.LibraryVersion, document.Generation, (uint)document.Segments.Count, m.Slots,
                tombstonesApplied, duplicatesRemoved, foreignUnresolved, document.Stats.Bytes, NeedsCompaction(document), false);
            bool Usable(Pointer p) => ReadGeneration(dir, p) is { } older && FallsBackTo(document.Identity, older.Identity);
            var prev = ReadPointer(dir, "PREVIOUS");
            bool discard = prev.Error || (prev.Value is { } pv && !Usable(pv));
            if (discard)
            {
                string path = Path.Combine(dir, "PREVIOUS");
                try
                {
                    if (Directory.Exists(path)) Directory.Delete(path); else File.Delete(path);
                    try { SyncDir(dir); } catch (IOException) { }
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return report; }
            }
            CollectGarbage(dir);
            try { Directory.Delete(Path.Combine(dir, "staging")); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            return report;
        }
        finally { set?.Dispose(); }
    }

    private static string KeyHex(Oxv seg, uint slot)
    {
        Span<byte> k = stackalloc byte[16];
        seg.Key(slot).CopyTo(k);
        return Hex(k);
    }

    /// <summary>install.rs <c>NewGeneration::commit</c>: the derived files, set.json, PREVIOUS (when the new identity
    /// can fall back to the base), CURRENT.</summary>
    private static SetDocument Commit(string dir, List<SetSegment> entries, List<ulong[]> deleted, List<OxvLink[]?> links, JValue identity,
        string identityDigest, string codecParams, uint libraryVersion, string releaseTag, Pointer? basePointer)
    {
        ulong generation = NextGeneration(dir);
        string genName = GenDir(generation);
        string genPath = Path.Combine(dir, genName);
        CreateDirNew(genPath);
        SyncDir(dir);
        var stats = new SetStats();
        for (int i = 0; i < entries.Count; i++)
        {
            var entry = entries[i];
            var (bytes, crc, count) = EncodeDeleted(entry.Slots, deleted[i]);
            string file = entry.Id + ".del";
            WriteAtomically(Path.Combine(genPath, file), bytes);
            entry.Del = new DerivedFile { File = file, Crc32 = crc, Count = count };
            if (links[i] is { } l)
            {
                var (lb, lcrc, unresolved) = EncodeLinks(l);
                string lf = entry.Id + ".links";
                WriteAtomically(Path.Combine(genPath, lf), lb);
                stats.Foreign += (ulong)l.Length;
                stats.ForeignUnresolved += unresolved;
                entry.Links = new DerivedFile { File = lf, Crc32 = lcrc, Count = unresolved };
            }
            else entry.Links = null;
            stats.Slots += entry.Slots;
            stats.SlotsDead += entry.Del.Count;
            stats.Bytes += entry.Size;
        }
        var document = new SetDocument
        {
            Generation = generation, Identity = identity, IdentityDigest = identityDigest, CodecParamsSha256 = codecParams,
            LibraryVersion = libraryVersion, LibraryReleaseTag = releaseTag, Segments = entries, Stats = stats, CreatedAt = UtcTimestamp(),
        };
        byte[] setBytes = document.ToPrettyBytes();
        WriteAtomically(Path.Combine(genPath, "set.json"), setBytes);
        var pointer = new Pointer(generation, genName + "/set.json", Sha256Hex(setBytes));
        bool Usable(Pointer p) => ReadGeneration(dir, p) is { } older && FallsBackTo(document.Identity, older.Identity);
        if (basePointer != null && Usable(basePointer) && ReadPointer(dir, "PREVIOUS").Value != basePointer)
            WriteAtomically(Path.Combine(dir, "PREVIOUS"), SerdeJson.ToVec(basePointer.ToJson()));
        WriteAtomically(Path.Combine(dir, "CURRENT"), SerdeJson.ToVec(pointer.ToJson()));
        return document;
    }

    /// <summary>Rust's <c>fs::create_dir</c>: an existing one is an error.</summary>
    internal static void CreateDirNew(string path)
    {
        if (Directory.Exists(path) || File.Exists(path)) throw new IOException($"{path}: already exists");
        Directory.CreateDirectory(path);
    }
}
