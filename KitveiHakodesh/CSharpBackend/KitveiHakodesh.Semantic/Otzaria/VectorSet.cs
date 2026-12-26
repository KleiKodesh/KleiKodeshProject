using System.Buffers.Binary;
using System.Numerics;
using System.Security.Cryptography;
using System.Text.Json;
using KitveiHakodesh.Semantic.Pardes;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>A vector set that does not read as Otzaria's layout.</summary>
public sealed class VectorSetException(string message) : Exception("vector set: " + message);

/// <summary>What an open set holds (the engine's SetInfo).</summary>
public sealed record VectorSetInfo(string Path, ulong Generation, bool RecoveredFromPrevious, int Dims, string Codec,
    uint LibraryVersion, string LibraryReleaseTag, IReadOnlyList<VectorSegmentInfo> Segments, ulong SlotsLive,
    ulong SlotsDead, ulong Books, ulong BooksMapped, ulong BooksUnmapped, ulong BytesOnDisk);

public sealed record VectorSegmentInfo(string File, string Kind, uint FromLibraryVersion, uint ToLibraryVersion,
    ulong Slots, ulong SlotsDead, ulong Foreign, ulong ForeignUnresolved, ulong Size);

/// <summary>Where one foreign record of a delta resolves (flags bit 0 = unresolved).</summary>
internal readonly record struct OxvLink(ushort Seg, ushort Flags, uint Slot)
{
    public const ushort Unresolved = 1;
    public bool Resolved => (Flags & Unresolved) == 0;
}

/// <summary>A foreign record seen from the slot it resolves to (sorted by target, then source).</summary>
internal readonly record struct ReverseLink(ushort TargetSeg, uint TargetSlot, ushort FromSeg, uint Foreign) : IComparable<ReverseLink>
{
    public int CompareTo(ReverseLink o)
    {
        int c = TargetSeg.CompareTo(o.TargetSeg); if (c != 0) return c;
        c = TargetSlot.CompareTo(o.TargetSlot); if (c != 0) return c;
        c = FromSeg.CompareTo(o.FromSeg); if (c != 0) return c;
        return Foreign.CompareTo(o.Foreign);
    }
}

/// <summary>Otzaria's vector set opened read-only (port of the engine's set.rs SegmentSet): a directory whose
/// CURRENT pointer names a generation (falling back to PREVIOUS as Otzaria's open_unlocked does), or one base /
/// compacted .oxv. Segments are memory-mapped; the small .del bitmaps and .links lists are read whole (as the
/// engine does: one bit per slot, eight bytes per foreign record).</summary>
public sealed class VectorSet : IDisposable
{
    private const string SetFormat = "otzaria-vector-set";
    private const uint SetFormatVersion = 1;
    private static ReadOnlySpan<byte> DelMagic => "OXVDEL1\n"u8;
    private static ReadOnlySpan<byte> LinksMagic => "OXVLNK1\n"u8;
    /// <summary>Otzaria's default window / alias penalty.</summary>
    public const float DefaultWindowPenalty = 0.04f;

    internal readonly Oxv[] Segments;
    internal readonly ulong[][] Deleted;
    internal readonly OxvLink[][] Links;
    internal readonly ReverseLink[] Reverse;
    private readonly string[] _files;

    public string Path { get; }
    /// <summary>The generation read (0: a single .oxv).</summary>
    public ulong Generation { get; }
    /// <summary>CURRENT's generation did not open and PREVIOUS's was opened instead.</summary>
    public bool Recovered { get; private set; }
    public uint LibraryVersion { get; }
    public string LibraryReleaseTag { get; }
    /// <summary>Each segment's id and SHA-256 as the generation names them (empty: a single .oxv).</summary>
    public IReadOnlyList<(string Id, string Sha256)> Entries { get; }
    /// <summary>The set's identity JSON from set.json (null: a single .oxv).</summary>
    public string? IdentityJson { get; }
    /// <summary>The model's chunking_identity from set.json (null: a single .oxv or none).</summary>
    public ulong? ChunkingIdentity { get; }
    public int Dims => Segments[0].Dims;

    private VectorSet(string path, ulong generation, uint libraryVersion, string tag, Oxv[] segments, ulong[][] deleted,
        OxvLink[][] links, ReverseLink[] reverse, string[] files, (string, string)[] entries, string? identity, ulong? chunking)
    {
        Path = path; Generation = generation; LibraryVersion = libraryVersion; LibraryReleaseTag = tag;
        Segments = segments; Deleted = deleted; Links = links; Reverse = reverse; _files = files; Entries = entries;
        IdentityJson = identity; ChunkingIdentity = chunking;
    }

    public void Dispose() { foreach (var s in Segments) s.Dispose(); }

    /// <summary>Holds every segment's map for the length of a read (a Dispose meanwhile waits; after Dispose this
    /// throws ObjectDisposedException instead of touching unmapped memory).</summary>
    private T Held<T>(Func<T> read)
    {
        int held = 0;
        try
        {
            for (; held < Segments.Length; held++) Segments[held].AddRef();
            return read();
        }
        finally { for (int i = 0; i < held; i++) Segments[i].Release(); }
    }

    /// <summary>The whole file, opened with every share mode: Otzaria may replace CURRENT, PREVIOUS or set.json by a rename
    /// meanwhile, which Windows refuses while a reader shares reading alone (File.ReadAllBytes).</summary>
    private static byte[] ReadAll(string path)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1, FileOptions.None);
        long length = file.Length;
        if (length > Array.MaxLength) throw new IOException($"{path}: too large to read whole");
        var bytes = new byte[length];
        file.ReadExactly(bytes);
        return bytes;
    }

    /// <summary>Opens a set directory or one base / compacted .oxv file.</summary>
    public static VectorSet Open(string path)
    {
        if (File.Exists(path))
        {
            var segment = Oxv.Open(path);
            if (segment.Kind == "delta") { segment.Dispose(); throw new VectorSetException("a delta segment opens only inside its set"); }
            int words = (int)((segment.SlotCount + 63L) / 64);
            return new VectorSet(path, 0, segment.ToLibraryVersion, segment.ReleaseTag, [segment], [new ulong[words]], [[]], [],
                [path], [], null, null);
        }
        var current = ReadPointer(path, "CURRENT");
        var previous = ReadPointer(path, "PREVIOUS");
        Exception first;
        if (current.Error != null) first = new VectorSetException(current.Error);
        else if (current.Value is { } cp)
        {
            try { return OpenGeneration(path, cp); }
            catch (Exception e) when (e is not OperationCanceledException) { first = e; }
        }
        else first = new VectorSetException($"{path}: no vector set is installed here (no CURRENT)");
        if (previous.Error == null && previous.Value is { } pp && !(current.Value is { } c && c.Generation == pp.Generation))
        {
            try { var set = OpenGeneration(path, pp); set.Recovered = true; return set; }
            catch (Exception e) when (e is not OperationCanceledException) { }
        }
        throw first;
    }

    internal sealed record Pointer(ulong Generation, string Set, string SetSha256);

    internal static (Pointer? Value, string? Error) ReadPointer(string dir, string name)
    {
        byte[] bytes;
        try { bytes = ReadAll(System.IO.Path.Combine(dir, name)); }
        catch (FileNotFoundException) { return (null, null); }
        catch (DirectoryNotFoundException) { return (null, null); }
        catch (Exception e) { return (null, $"{name} could not be read: {e.Message}"); }
        try
        {
            using var doc = JsonDocument.Parse(bytes);
            var r = doc.RootElement;
            return (new Pointer(r.GetProperty("generation").GetUInt64(), Str(r, "set"), Str(r, "set_sha256")), null);
        }
        catch (Exception e) { return (null, $"{name} is not a pointer: {e.Message}"); }
    }

    internal static string Sha256Hex(ReadOnlySpan<byte> bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    /// <summary>install.rs condemned: a verification's verdict against a segment keeps its generation shut.</summary>
    internal static bool Condemned(string dir, string id, string sha256)
    {
        byte[] bytes;
        try { bytes = ReadAll(System.IO.Path.Combine(dir, "segments", id + ".corrupt")); }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
        catch { return true; }
        string named = "";
        try
        {
            using var doc = JsonDocument.Parse(bytes);
            var r = doc.RootElement;
            if (r.ValueKind == JsonValueKind.Object && r.TryGetProperty("reason", out var reason) && reason.ValueKind == JsonValueKind.String
                && r.TryGetProperty("sha256", out var s) && s.ValueKind == JsonValueKind.String)
                named = s.GetString()!;
        }
        catch (JsonException) { }
        return named.Length == 0 || named != sha256;
    }

    private sealed record Derived(string File, uint Crc32, ulong Count);

    private static string Str(JsonElement e, string name) =>
        e.GetProperty(name).GetString() ?? throw new VectorSetException($"{name} is null");

    private static Derived ReadDerived(JsonElement e) =>
        new(Str(e, "file"), e.GetProperty("crc32").GetUInt32(), e.GetProperty("count").GetUInt64());

    private static VectorSet OpenGeneration(string dir, Pointer pointer)
    {
        string genDir = $"gen-{pointer.Generation:D6}";
        if (pointer.Set != $"{genDir}/set.json")
            throw new VectorSetException($"the pointer names {pointer.Set}, not generation {pointer.Generation}'s set");
        byte[] bytes = ReadAll(System.IO.Path.Combine(dir, pointer.Set));
        if (Sha256Hex(bytes) != pointer.SetSha256.ToLowerInvariant())
            throw new VectorSetException($"{pointer.Set} is not the file its pointer names");
        JsonDocument doc;
        try { doc = JsonDocument.Parse(bytes); }
        catch (JsonException e) { throw new VectorSetException($"{pointer.Set}: {e.Message}"); }
        using (doc)
        {
            string format; uint formatVersion; ulong generation; uint libraryVersion; string tag;
            var segs = new List<(string Id, string File, string Kind, uint From, uint To, ulong Size, ulong Slots, string Sha, Derived Del, Derived? Links)>();
            string? identity = null; ulong? chunking = null;
            try
            {
                var r = doc.RootElement;
                format = Str(r, "format");
                formatVersion = r.GetProperty("format_version").GetUInt32();
                generation = r.GetProperty("generation").GetUInt64();
                libraryVersion = r.GetProperty("library_version").GetUInt32();
                tag = Str(r, "library_release_tag");
                foreach (var s in r.GetProperty("segments").EnumerateArray())
                {
                    Derived? lk = s.TryGetProperty("links", out var l) && l.ValueKind != JsonValueKind.Null ? ReadDerived(l) : null;
                    string sha = s.TryGetProperty("sha256", out var sh) ? sh.GetString() ?? throw new VectorSetException("sha256 is null") : "";
                    segs.Add((Str(s, "id"), Str(s, "file"), Str(s, "kind"),
                        s.GetProperty("from").GetUInt32(), s.GetProperty("to").GetUInt32(), s.GetProperty("size").GetUInt64(),
                        s.GetProperty("slots").GetUInt64(), sha, ReadDerived(s.GetProperty("del")), lk));
                }
                if (r.TryGetProperty("identity", out var id))
                {
                    identity = id.GetRawText();
                    if (id.ValueKind == JsonValueKind.Object && id.TryGetProperty("model", out var m) && m.ValueKind == JsonValueKind.Object
                        && m.TryGetProperty("chunking_identity", out var ci) && ci.ValueKind == JsonValueKind.Number && ci.TryGetUInt64(out ulong cv))
                        chunking = cv;
                }
                else identity = "null";
            }
            catch (Exception e) when (e is KeyNotFoundException or InvalidOperationException or FormatException or ArgumentException)
            {
                throw new VectorSetException($"{pointer.Set}: {e.Message}");
            }
            if (format != SetFormat || formatVersion != SetFormatVersion)
                throw new VectorSetException($"{format} version {formatVersion} is not {SetFormat} {SetFormatVersion}");
            if (generation != pointer.Generation || segs.Count == 0)
                throw new VectorSetException("the set document contradicts its pointer or names no segment");
            foreach (var s in segs)
                if (s.Id.Contains("..") || s.Id.IndexOfAny(['/', '\\', ':']) >= 0)
                    throw new VectorSetException($"segment id {s.Id} is not a file name");
                else if (Condemned(dir, s.Id, s.Sha))
                    throw new VectorSetException($"segment {s.Id} was found damaged by a verification; install the release again");
            string genPath = System.IO.Path.Combine(dir, genDir);
            var segments = new List<Oxv>();
            var deleted = new List<ulong[]>();
            var links = new List<OxvLink[]>();
            var files = new List<string>();
            try
            {
                for (int i = 0; i < segs.Count; i++)
                {
                    var e = segs[i];
                    if ((i == 0) == (e.Kind == "delta") || (e.Links != null) != (e.Kind == "delta"))
                        throw new VectorSetException($"segment {i} is a {e.Kind}: a set is one base or compacted segment followed by deltas");
                    if (e.Del.File != e.Id + ".del" || e.File.Contains("..") || System.IO.Path.IsPathRooted(e.File))
                        throw new VectorSetException($"segment {i}'s files are not named by its id");
                    var segment = Oxv.Open(System.IO.Path.Combine(dir, e.File));
                    segments.Add(segment);
                    if ((ulong)segment.Size != e.Size || segment.SlotCount != e.Slots || segment.Kind != e.Kind
                        || segment.FromLibraryVersion != e.From || segment.ToLibraryVersion != e.To)
                        throw new VectorSetException($"segment {e.Id} is not the one its set names");
                    if (segments.Count > 1 && (!segments[0].CodecParams.SequenceEqual(segment.CodecParams) || segments[0].Dims != segment.Dims))
                        throw new VectorSetException("the segments are of different codec epochs");
                    deleted.Add(DecodeDeleted(ReadAll(System.IO.Path.Combine(genPath, e.Del.File)), e.Del, e.Slots));
                    links.Add(e.Links is { } lf ? DecodeLinks(ReadAll(System.IO.Path.Combine(genPath, lf.File)), lf, segment.ForeignCount) : []);
                    files.Add(e.File);
                }
                var reverse = new List<ReverseLink>();
                for (int from = 0; from < links.Count; from++)
                    for (int f = 0; f < links[from].Length; f++)
                    {
                        var link = links[from][f];
                        if (!link.Resolved) continue;
                        if (link.Seg >= from || link.Slot >= segments[link.Seg].SlotCount)
                            throw new VectorSetException($"a link of segment {from} points to segment {link.Seg} slot {link.Slot}");
                        reverse.Add(new ReverseLink(link.Seg, link.Slot, (ushort)from, (uint)f));
                    }
                reverse.Sort();
                return new VectorSet(dir, generation, libraryVersion, tag, [.. segments], [.. deleted], [.. links], [.. reverse],
                    [.. files], segs.Select(s => (s.Id, s.Sha)).ToArray(), identity, chunking);
            }
            catch
            {
                foreach (var s in segments) s.Dispose();
                throw;
            }
        }
    }

    private static ReadOnlySpan<byte> Trailer(ReadOnlySpan<byte> bytes, ReadOnlySpan<byte> magic, uint expected)
    {
        if (bytes.Length < 20 || !bytes[..8].SequenceEqual(magic)) throw new VectorSetException("a derived file is not the file its name says");
        var body = bytes[..^4];
        uint crc = BinaryPrimitives.ReadUInt32LittleEndian(bytes[^4..]);
        uint actual;
        unsafe { fixed (byte* p = body) actual = (uint)Crc32.Hash(p, body.Length); }
        if (crc != actual || crc != expected) throw new VectorSetException("a derived file's CRC does not match");
        return body;
    }

    private static ulong[] DecodeDeleted(byte[] bytes, Derived expected, ulong slots)
    {
        var body = Trailer(bytes, DelMagic, expected.Crc32);
        if (body.Length < 24) throw new VectorSetException("a .del is too short");
        ulong declaredSlots = BinaryPrimitives.ReadUInt64LittleEndian(body[8..]);
        ulong declaredDead = BinaryPrimitives.ReadUInt64LittleEndian(body[16..]);
        if (declaredSlots != slots || (ulong)body.Length != 24 + (slots + 63) / 64 * 8)
            throw new VectorSetException($"a .del describes {declaredSlots} slots, the segment has {slots}");
        var words = new ulong[(body.Length - 24) / 8];
        for (int i = 0; i < words.Length; i++) words[i] = BinaryPrimitives.ReadUInt64LittleEndian(body[(24 + 8 * i)..]);
        if (slots % 64 != 0 && words.Length > 0 && words[^1] >> (int)(slots % 64) != 0)
            throw new VectorSetException("a .del marks slots past the segment's end");
        ulong dead = 0;
        foreach (ulong w in words) dead += (ulong)BitOperations.PopCount(w);
        if (dead != declaredDead || dead != expected.Count) throw new VectorSetException("a .del's dead count disagrees with its set");
        return words;
    }

    private static OxvLink[] DecodeLinks(byte[] bytes, Derived expected, ulong foreign)
    {
        var body = Trailer(bytes, LinksMagic, expected.Crc32);
        ulong count = BinaryPrimitives.ReadUInt64LittleEndian(body[8..]);
        if (count != foreign || (ulong)body.Length != 16 + count * 8)
            throw new VectorSetException($"a .links holds {count} links, the segment {foreign} foreign records");
        var links = new OxvLink[count];
        ulong unresolved = 0;
        for (int i = 0; i < links.Length; i++)
        {
            var e = body[(16 + 8 * i)..];
            links[i] = new OxvLink(BinaryPrimitives.ReadUInt16LittleEndian(e), BinaryPrimitives.ReadUInt16LittleEndian(e[2..]),
                BinaryPrimitives.ReadUInt32LittleEndian(e[4..]));
            if (!links[i].Resolved) unresolved++;
        }
        if (unresolved != expected.Count) throw new VectorSetException("a .links' unresolved count disagrees with its set");
        return links;
    }

    /// <summary>segment_set is_live.</summary>
    public bool IsLive(ushort seg, uint slot) =>
        seg < Segments.Length && slot < Segments[seg].SlotCount && !IsDeleted(seg, slot);

    internal bool IsDeleted(int seg, uint slot)
    {
        var d = Deleted[seg];
        int w = (int)(slot / 64);
        return w < d.Length && (d[w] & (1UL << (int)(slot % 64))) != 0;
    }

    /// <summary>The distinct book names of the set's segments.</summary>
    public List<string> BookNames()
    {
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var s in Segments) foreach (var b in s.Books) names.Add(b.Name);
        return [.. names];
    }

    /// <summary>What the set holds; held (if given) tells the books the index holds.</summary>
    public VectorSetInfo Info(Func<string, bool>? held = null)
    {
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var s in Segments) foreach (var b in s.Books) names.Add(b.Name);
        var segments = new List<VectorSegmentInfo>();
        for (int i = 0; i < Segments.Length; i++)
        {
            var s = Segments[i];
            ulong dead = 0;
            foreach (ulong w in Deleted[i]) dead += (ulong)BitOperations.PopCount(w);
            ulong unresolved = (ulong)Links[i].Count(l => !l.Resolved);
            segments.Add(new VectorSegmentInfo(_files[i], s.Kind, s.FromLibraryVersion, s.ToLibraryVersion, s.SlotCount, dead,
                s.ForeignCount, unresolved, (ulong)s.Size));
        }
        ulong slots = 0, deadAll = 0, bytes = 0;
        foreach (var s in segments) { slots += s.Slots; deadAll += s.SlotsDead; bytes += s.Size; }
        ulong mapped = held == null ? 0 : (ulong)names.Count(held);
        return new VectorSetInfo(Path, Generation, Recovered, Dims, Segments[0].Codec.Name, LibraryVersion, LibraryReleaseTag,
            segments, slots - deadAll, deadAll, (ulong)names.Count, mapped, (ulong)names.Count - mapped, bytes);
    }

    /// <summary>The exact scan: the best request.TopK vectors for query (a unit vector of the set's width), and the
    /// slots of also besides (segment_set scan_with).</summary>
    public List<VectorHit> Scan(ReadOnlySpan<float> query, ScanRequest request, ScanPenalties penalties,
        IReadOnlyList<SlotRef>? also = null, CancellationToken cancel = default)
    {
        var prepared = PreparedQuery.Create(query, Segments[0].Codec, Dims);
        return Held(() => VectorScan.Run(this, prepared, request, also ?? [], penalties, cancel));
    }

    /// <summary>Each of slots scored for each query as the scan scores it, before any occurrence penalty (null where
    /// the slot is gone or holds other text).</summary>
    public List<float?[]> ScoreSlots(IReadOnlyList<float[]> queries, IReadOnlyList<SlotRef> slots, CancellationToken cancel = default)
    {
        return Held(() =>
        {
            var rows = new List<float?[]>();
            foreach (var q in queries) rows.Add(VectorScan.ScoreSlots(this, PreparedQuery.Create(q, Segments[0].Codec, Dims), slots, cancel));
            return rows;
        });
    }

    /// <summary>The slot count a scan under books visits (primary ranges only).</summary>
    public ulong SlotsToScan(IReadOnlySet<string>? books)
    {
        ulong n = 0;
        foreach (var s in Segments)
            if (books == null) n += s.SlotCount;
            else foreach (var b in s.Books) if (books.Contains(b.Name)) n += b.SlotEnd - b.SlotStart;
        return n;
    }
}
