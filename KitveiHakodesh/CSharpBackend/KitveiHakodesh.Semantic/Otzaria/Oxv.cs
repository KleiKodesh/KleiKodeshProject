using System.Buffers.Binary;
using System.Text;
using KitveiHakodesh.Semantic.Pardes;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>A segment file that does not read as Otzaria's layout.</summary>
public sealed class OxvFormatException(string message) : Exception("oxv: " + message);

/// <summary>A chunk key: 16 bytes (format 2) or 8 bytes padded with zeros (format 3); compared as bytes.</summary>
public readonly struct OxvKey : IEquatable<OxvKey>, IComparable<OxvKey>
{
    public readonly ulong Lo, Hi; // bytes 0..8 and 8..16, big-endian so numeric order = byte order

    public OxvKey(ReadOnlySpan<byte> b, int len)
    {
        Span<byte> k = stackalloc byte[16];
        k.Clear();
        b[..len].CopyTo(k);
        Lo = BinaryPrimitives.ReadUInt64BigEndian(k);
        Hi = BinaryPrimitives.ReadUInt64BigEndian(k[8..]);
    }

    public void CopyTo(Span<byte> dst)
    {
        BinaryPrimitives.WriteUInt64BigEndian(dst, Lo);
        BinaryPrimitives.WriteUInt64BigEndian(dst[8..], Hi);
    }

    public bool Equals(OxvKey o) => Lo == o.Lo && Hi == o.Hi;
    public override bool Equals(object? o) => o is OxvKey k && Equals(k);
    public override int GetHashCode() => HashCode.Combine(Lo, Hi);
    public int CompareTo(OxvKey o) => Lo != o.Lo ? Lo.CompareTo(o.Lo) : Hi.CompareTo(o.Hi);
    public override string ToString() => Lo.ToString("x16") + Hi.ToString("x16");
}

/// <summary>How a slot's bytes decode to a vector (the engine's oxv.rs Codec).</summary>
internal sealed class OxvCodec
{
    public const ushort F32 = 0x0001, I8SymDim = 0x0101, I8SymVec = 0x0102, RotI8I4 = 0x0103;
    private const uint ParamsVersion = 1;

    public readonly ushort Id;
    public readonly int Head, Tail;
    public readonly float[] Scales = [], Spread = [], Lo = [], Hi = [], Rotation = [];

    private OxvCodec(ushort id, int head = 0, int tail = 0, float[]? scales = null, float[]? spread = null,
        float[]? lo = null, float[]? hi = null, float[]? rotation = null)
    {
        Id = id; Head = head; Tail = tail;
        Scales = scales ?? []; Spread = spread ?? []; Lo = lo ?? []; Hi = hi ?? []; Rotation = rotation ?? [];
    }

    public static OxvCodec Parse(ushort id, int dim, ReadOnlySpan<byte> p)
    {
        if (p.Length < 8 || Oxv.U32(p, 0) != ParamsVersion || Oxv.U32(p, 4) != dim)
            throw new OxvFormatException("codec parameters of another version or width");
        static float[] Floats(ReadOnlySpan<byte> p, int from, int count)
        {
            var f = new float[count];
            for (int i = 0; i < count; i++) f[i] = Oxv.F32(p, from + 4 * i);
            return f;
        }
        if (id == F32 && p.Length == 8) return new OxvCodec(id);
        if (id == I8SymVec && p.Length == 8) return new OxvCodec(id);
        if (id == I8SymDim && p.Length == 12 + 4 * dim) return new OxvCodec(id, scales: Floats(p, 12, dim));
        if (id == RotI8I4 && p.Length >= 20)
        {
            long outD = Oxv.U32(p, 8), head = Oxv.U32(p, 12), tail = Oxv.U32(p, 16);
            if (head + tail != outD || outD > dim || tail % 2 != 0 || p.Length != 20 + 4 * head + 8 * tail + 4 * outD * dim)
                throw new OxvFormatException("rot192-i8i4 parameters do not fit their layout");
            int h = (int)head, t = (int)tail, o = (int)outD;
            return new OxvCodec(id, h, t, spread: Floats(p, 20, h), lo: Floats(p, 20 + 4 * h, t), hi: Floats(p, 20 + 4 * (h + t), t),
                rotation: Floats(p, 20 + 4 * (h + 2 * t), o * dim));
        }
        throw new OxvFormatException($"codec 0x{id:x4} with {p.Length} parameter bytes is not supported");
    }

    public int BytesPerVector(int dim) => Id switch
    {
        F32 => 4 * dim,
        I8SymVec or I8SymDim => dim,
        _ => Head + Tail / 2,
    };

    public bool HasScales => Id is I8SymVec or RotI8I4;

    public string Name => Id switch
    {
        F32 => "f32",
        I8SymVec => "i8-sym-vec",
        I8SymDim => "i8-sym-dim",
        _ => "rot192-i8i4",
    };

    /// <summary>Otzaria's Codec::decode, step for step (same float / double operations as the engine).</summary>
    public void Decode(ReadOnlySpan<byte> bytes, float scale, Span<float> output)
    {
        switch (Id)
        {
            case F32:
                for (int d = 0; d < output.Length; d++) output[d] = Oxv.F32(bytes, 4 * d);
                break;
            case I8SymVec:
                for (int d = 0; d < output.Length; d++) output[d] = (sbyte)bytes[d] * scale;
                break;
            case I8SymDim:
                for (int d = 0; d < output.Length; d++) output[d] = (sbyte)bytes[d] * Scales[d] / 127.0f;
                break;
            default:
            {
                var y = new double[Head + Tail];
                for (int i = 0; i < Head; i++) y[i] = (double)((sbyte)bytes[i] * scale * Spread[i]);
                for (int j = 0; j < Tail / 2; j++)
                {
                    byte b = bytes[Head + j];
                    for (int half = 0; half < 2; half++)
                    {
                        int code = half == 0 ? b & 0x0F : b >> 4;
                        int d = 2 * j + half;
                        y[Head + d] = (double)(Lo[d] + code * ((Hi[d] - Lo[d]) / 15.0f));
                    }
                }
                int dim = output.Length;
                for (int d = 0; d < dim; d++)
                {
                    double sum = 0;
                    for (int r = 0; r < y.Length; r++) sum += (double)Rotation[r * dim + d] * y[r];
                    output[d] = (float)sum;
                }
                break;
            }
        }
    }
}

/// <summary>One book of a segment: its name and its slot / extra / foreign ranges [start, end).</summary>
internal readonly record struct OxvBook(string Name, uint SlotStart, uint SlotEnd, uint ExtraStart, uint ExtraEnd,
    uint ForeignStart, uint ForeignEnd);

/// <summary>One occurrence row (window 255 = an alias; anchor = an alias row's own key, the row's key otherwise).</summary>
internal readonly record struct OxvOcc(uint Book, uint Hint, byte Window, OxvKey Anchor);

/// <summary>What a .oxv holds (the engine's OxvInfo).</summary>
public sealed record OxvInfo(uint Format, string Kind, int Dims, string Codec, string LibraryReleaseTag,
    uint FromLibraryVersion, uint ToLibraryVersion, ulong Slots, ulong Extras, ulong Occurrences, ulong Foreign,
    ulong Tombstones, IReadOnlyList<OxvBookInfo> Books);

/// <summary>One book of a .oxv: records (line occurrences of a vector) and lines (highest ordinal + 1).</summary>
public sealed record OxvBookInfo(string Name, ulong Records, ulong Lines);

/// <summary>Reader for Otzaria's vector segments (.oxv, formats 2 and 3), read-only and memory-mapped: base,
/// compacted and delta segments. Port of the engine's seforim-vectors oxv.rs (same checks, same decode).
/// The header CRC and the small sections' CRCs are checked; the block-summed sections (keys, hints, vectors)
/// are mapped unchecked, as Otzaria does at open.</summary>
public sealed unsafe class Oxv : IDisposable
{
    private static ReadOnlySpan<byte> Magic => "OXVSEG\r\n"u8;
    private const int HeaderLen = 4096, HeaderCrcOffset = 4088, DirectoryOffset = 224, DirectoryEntryLen = 40,
        MaxSections = 32, ReleaseTagOffset = 160, ReleaseTagLen = 64, BookEntryLen = 40;
    internal const uint HasExtrasBit = 1u << 31, HintMask = ~HasExtrasBit;
    private const ushort SectionCritical = 1, SectionBlockSummed = 2;
    private const uint FlagBase = 1, FlagDelta = 2, FlagCompacted = 4;
    /// <summary>The window of an alias row.</summary>
    public const byte AliasWindow = 255;
    private const byte RoleAlias = 1;
    /// <summary>The chunk number of an alias (a short line borrowing a neighbour's vector).</summary>
    public const uint ChunkBorrowed = 1u << 31;

    private const ushort SBooks = 0x0001, SBookNames = 0x0002, SCodecParams = 0x0003, SBookHashes = 0x0004,
        SSlotKeys = 0x0010, SSlotHints = 0x0011, SVectors = 0x0012, SVectorScales = 0x0013, SSlotWindows = 0x0014,
        SExtras = 0x0020, SExtrasBySlot = 0x0021, SForeign = 0x0022, STombstones = 0x0023, SOccurrences = 0x0024,
        STier0Sign = 0x0030, STier0Pq = 0x0031, SBlockCrcs = 0x007F;
    private static readonly ushort[] Known = [SBooks, SBookNames, SCodecParams, SBookHashes, SSlotKeys, SSlotHints,
        SVectors, SVectorScales, SSlotWindows, SExtras, SExtrasBySlot, SForeign, STombstones, SOccurrences, STier0Sign,
        STier0Pq, SBlockCrcs];

    internal static uint U32(ReadOnlySpan<byte> b, int at) => BinaryPrimitives.ReadUInt32LittleEndian(b[at..]);
    internal static ushort U16(ReadOnlySpan<byte> b, int at) => BinaryPrimitives.ReadUInt16LittleEndian(b[at..]);
    internal static ulong U64(ReadOnlySpan<byte> b, int at) => BinaryPrimitives.ReadUInt64LittleEndian(b[at..]);
    internal static float F32(ReadOnlySpan<byte> b, int at) => BinaryPrimitives.ReadSingleLittleEndian(b[at..]);

    private readonly MappedFile _map;
    private readonly byte* _p;
    private readonly (long Start, long Len) _params, _keys, _hints, _vectors, _extras, _extrasBySlot, _foreign, _tombstones;
    private readonly (long Start, long Len)? _scales, _windows, _occurrences, _bookHashes;
    internal readonly OxvCodec Codec;
    internal readonly OxvBook[] Books;
    internal readonly int KeyLen;

    public uint Format { get; }
    /// <summary>"base", "compacted" or "delta".</summary>
    public string Kind { get; }
    public int Dims { get; }
    public uint SlotCount { get; }
    public string ReleaseTag { get; }
    public uint FromLibraryVersion { get; }
    public uint ToLibraryVersion { get; }
    public long Size => _map.Length;
    internal uint ForeignCount { get; }
    internal uint TombstoneCount { get; }

    private ReadOnlySpan<byte> Span(long start, long len) => new(_p + start, checked((int)len));
    private ReadOnlySpan<byte> Span((long Start, long Len) r) => Span(r.Start, r.Len);

    /// <summary>Maps and checks a plain .oxv (a .oxv.zst is expanded by the installer first).</summary>
    public static Oxv Open(string path) => new(new MappedFile(path));

    private Oxv(MappedFile map)
    {
        _map = map;
        try
        {
            _p = map.Ptr;
            long len = map.Length;
            if (len < HeaderLen || !Span(0, 8).SequenceEqual(Magic)) throw new OxvFormatException("not a segment file (magic)");
            var h = Span(0, HeaderLen);
            Format = U32(h, 8);
            if (Format != 2 && Format != 3) throw new OxvFormatException($"segment format {Format}; formats 2 and 3 are read");
            if (U32(h, 12) != HeaderLen) throw new OxvFormatException("header length");
            if ((uint)Crc32.Hash(_p, HeaderCrcOffset) != U32(h, HeaderCrcOffset)) throw new OxvFormatException("header CRC");
            uint flags = U32(h, 16);
            Kind = (flags & (FlagBase | FlagDelta | FlagCompacted)) switch
            {
                FlagBase => "base",
                FlagCompacted => "compacted",
                FlagDelta => "delta",
                _ => throw new OxvFormatException("no single segment kind"),
            };
            Dims = U16(h, 20);
            ushort codecId = U16(h, 22);
            uint sections = U32(h, 28);
            if (sections > MaxSections || Dims == 0) throw new OxvFormatException("header fields");
            ulong slots64 = U64(h, 112), extraCount = U64(h, 120), foreignCount = U64(h, 128), tombstoneCount = U64(h, 136);
            int bookCount = (int)U32(h, 144);
            var tagBytes = h.Slice(ReleaseTagOffset, ReleaseTagLen);
            int tagLen = tagBytes.IndexOf((byte)0);
            if (tagLen < 0) tagLen = ReleaseTagLen;
            try { ReleaseTag = new UTF8Encoding(false, true).GetString(tagBytes[..tagLen]); }
            catch (DecoderFallbackException) { throw new OxvFormatException("release tag"); }
            FromLibraryVersion = U32(h, 148);
            ToLibraryVersion = U32(h, 152);
            if (slots64 > uint.MaxValue || extraCount > uint.MaxValue || foreignCount > uint.MaxValue)
                throw new OxvFormatException("counts");
            if (Kind != "delta" && (foreignCount > 0 || tombstoneCount > 0))
                throw new OxvFormatException($"a {Kind} holds foreign records or tombstones");
            SlotCount = (uint)slots64;
            KeyLen = Format >= 3 ? 8 : 16;

            var dir = new Dictionary<ushort, (long Start, long Len, uint Crc, ushort Flags)>();
            for (int i = 0; i < sections; i++)
            {
                int at = DirectoryOffset + i * DirectoryEntryLen;
                ushort kind = U16(h, at), sflags = U16(h, at + 2);
                ulong off = U64(h, at + 8), slen = U64(h, at + 16);
                uint crc = U32(h, at + 32);
                ulong end = off + slen;
                if (end < off) throw new OxvFormatException("section range");
                if (end > (ulong)len || off < HeaderLen) throw new OxvFormatException($"section 0x{kind:x4} lies outside the file");
                if (Array.IndexOf(Known, kind) < 0)
                {
                    if ((sflags & SectionCritical) != 0) throw new OxvFormatException($"unknown critical section 0x{kind:x4}");
                    continue;
                }
                dir[kind] = ((long)off, (long)slen, crc, sflags);
            }
            (long Start, long Len)? Section(ushort kind, bool required)
            {
                if (!dir.TryGetValue(kind, out var s))
                    return required ? throw new OxvFormatException($"section 0x{kind:x4} missing") : null;
                if ((s.Flags & SectionBlockSummed) == 0 && (uint)Crc32.Hash(_p + s.Start, s.Len) != s.Crc)
                    throw new OxvFormatException($"section 0x{kind:x4} CRC");
                return (s.Start, s.Len);
            }
            static void Need((long Start, long Len) r, ulong n, ulong size, string what)
            {
                if ((System.Numerics.BigInteger)n * size != r.Len) throw new OxvFormatException($"{what} section size");
            }
            var booksR = Section(SBooks, true)!.Value;
            var namesR = Section(SBookNames, true)!.Value;
            _params = Section(SCodecParams, true)!.Value;
            _keys = Section(SSlotKeys, true)!.Value;
            _hints = Section(SSlotHints, true)!.Value;
            _vectors = Section(SVectors, true)!.Value;
            _scales = Section(SVectorScales, false);
            _windows = Section(SSlotWindows, false);
            _extras = Section(SExtras, extraCount > 0) ?? (0, 0);
            _extrasBySlot = Section(SExtrasBySlot, extraCount > 0) ?? (0, 0);
            _foreign = Section(SForeign, foreignCount > 0) ?? (0, 0);
            _tombstones = Section(STombstones, tombstoneCount > 0) ?? (0, 0);
            _occurrences = Section(SOccurrences, false);
            _bookHashes = Section(SBookHashes, false);
            Codec = OxvCodec.Parse(codecId, Dims, Span(_params));
            Need(booksR, (ulong)bookCount, BookEntryLen, "BOOKS");
            Need(_keys, slots64, (ulong)KeyLen, "SLOT_KEYS");
            Need(_hints, slots64, 4, "SLOT_HINTS");
            Need(_vectors, slots64, (ulong)Codec.BytesPerVector(Dims), "VECTORS");
            Need(_extras, extraCount, 8, "EXTRAS");
            Need(_extrasBySlot, extraCount, 4, "EXTRAS_BY_SLOT");
            Need(_foreign, foreignCount, (ulong)KeyLen + 8, "FOREIGN");
            Need(_tombstones, tombstoneCount, (ulong)KeyLen, "TOMBSTONES");
            if (Codec.HasScales)
            {
                if (_scales is not { } sc) throw new OxvFormatException("VECTOR_SCALES missing for a scaled codec");
                Need(sc, slots64, 4, "VECTOR_SCALES");
            }
            if (_windows is { } w) Need(w, slots64, 1, "SLOT_WINDOWS");
            if (_bookHashes is { } bh) Need(bh, (ulong)bookCount, 8, "BOOK_HASHES");
            if (_occurrences is { } oc && oc.Len % (2 * KeyLen + 12) != 0) throw new OxvFormatException("OCCURRENCES section size");

            var names = Span(namesR);
            var books = new OxvBook[bookCount];
            uint nextSlot = 0, nextExtra = 0, nextForeign = 0;
            var strict = new UTF8Encoding(false, true);
            for (int i = 0; i < bookCount; i++)
            {
                var e = Span(booksR.Start + (long)i * BookEntryLen, BookEntryLen);
                long noff = U32(e, 0), nlen = U16(e, 4);
                if (noff + nlen > names.Length) throw new OxvFormatException("book name");
                string name;
                try { name = strict.GetString(names.Slice((int)noff, (int)nlen)); }
                catch (DecoderFallbackException) { throw new OxvFormatException("book name"); }
                uint ss = U32(e, 8), sc = U32(e, 12), es = U32(e, 16), ec = U32(e, 20), fs = U32(e, 24), fc = U32(e, 28);
                if (ss != nextSlot || es != nextExtra || fs != nextForeign)
                    throw new OxvFormatException("book ranges do not tile the slots / extras / foreign records");
                nextSlot = Add(ss, sc, "slot range");
                nextExtra = Add(es, ec, "extra range");
                nextForeign = Add(fs, fc, "foreign range");
                if (i > 0 && CompareOrdinalUtf8(books[i - 1].Name, name) >= 0) throw new OxvFormatException("books are not sorted by name");
                books[i] = new OxvBook(name, ss, nextSlot, es, nextExtra, fs, nextForeign);
            }
            if (nextSlot != SlotCount || nextExtra != extraCount || nextForeign != foreignCount)
                throw new OxvFormatException("book ranges do not cover the slots / extras / foreign records");
            Books = books;
            // EXTRAS_BY_SLOT indexes EXTRAS: an index past it would read outside the map (the engine's reads are
            // checked slices; ours are pointers, so the file is checked once here)
            var bySlot = Span(_extrasBySlot);
            for (int i = 0; i < bySlot.Length; i += 4)
                if (U32(bySlot, i) >= extraCount) throw new OxvFormatException("EXTRAS_BY_SLOT names an extra past EXTRAS");
            ForeignCount = (uint)foreignCount;
            TombstoneCount = (uint)tombstoneCount;
        }
        catch { map.Dispose(); throw; }
    }

    private static uint Add(uint a, uint b, string what) => a + (ulong)b > uint.MaxValue ? throw new OxvFormatException(what) : a + b;

    /// <summary>Byte order of the UTF-8 forms (Rust's str ordering).</summary>
    public static int CompareOrdinalUtf8(string a, string b)
    {
        // UTF-16 ordinal order differs from UTF-8 byte order only for surrogates vs U+E000..U+FFFF
        int n = Math.Min(a.Length, b.Length);
        for (int i = 0; i < n; i++)
        {
            char x = a[i], y = b[i];
            if (x == y) continue;
            bool xs = char.IsSurrogate(x), ys = char.IsSurrogate(y);
            if (xs != ys && (x >= 0xE000 || y >= 0xE000)) return xs ? 1 : -1;
            return x.CompareTo(y);
        }
        return a.Length.CompareTo(b.Length);
    }

    public void Dispose() => _map.Dispose();

    /// <summary>Keeps the map alive across a read (a concurrent Dispose then waits for Release); throws
    /// ObjectDisposedException once disposed.</summary>
    internal void AddRef() => _map.AddRef();
    internal void Release() => _map.Release();

    internal ReadOnlySpan<byte> CodecParams => Span(_params);
    internal ReadOnlySpan<byte> Bytes => Span(0, _map.Length);
    /// <summary>The mapped file's first byte (Size bytes; a set's segment may pass 2 GiB, past a span).</summary>
    internal byte* Base => _p;

    /// <summary>reader.rs book_of_slot.</summary>
    internal int BookOfSlot(uint slot)
    {
        int lo = 0, hi = Books.Length;
        while (lo < hi) { int m = (lo + hi) >>> 1; if (Books[m].SlotEnd <= slot) lo = m + 1; else hi = m; }
        return lo;
    }

    /// <summary>reader.rs book_of_extra.</summary>
    internal int BookOfExtra(uint index)
    {
        int lo = 0, hi = Books.Length;
        while (lo < hi) { int m = (lo + hi) >>> 1; if (Books[m].ExtraEnd <= index) lo = m + 1; else hi = m; }
        return lo;
    }

    private uint RawHint(uint slot) => U32(Span(_hints.Start + (long)slot * 4, 4), 0);
    internal uint Hint(uint slot) => RawHint(slot) & HintMask;
    internal bool HasExtras(uint slot) => (RawHint(slot) & HasExtrasBit) != 0;
    internal byte SlotWindow(uint slot) => _windows is { } w ? _p[w.Start + slot] : (byte)0;

    private OxvKey KeyAt(long at) => new(new ReadOnlySpan<byte>(_p + at, KeyLen), KeyLen);
    internal OxvKey Key(uint slot) => KeyAt(_keys.Start + (long)slot * KeyLen);

    internal byte* VectorBase => _p + _vectors.Start;
    /// <summary>Whether each vector has its own scale (oxv.rs codec_layout's second half).</summary>
    internal bool HasVectorScales => Codec.Id is OxvCodec.I8SymVec or OxvCodec.RotI8I4;
    internal byte* ScaleBase => _scales is { } s ? _p + s.Start : null;

    /// <summary>Extra record index: (slot, hint).</summary>
    internal (uint Slot, uint Hint) Extra(uint i)
    {
        long at = _extras.Start + (long)i * 8;
        return (U32(Span(at, 8), 0), U32(Span(at, 8), 4) & HintMask);
    }

    internal uint ExtraCount => (uint)(_extras.Len / 8);
    private uint ExtraBySlot(uint position) => U32(Span(_extrasBySlot.Start + (long)position * 4, 4), 0);

    /// <summary>reader.rs extras_of_slot: the extra records of one slot's key.</summary>
    internal List<uint> ExtrasOfSlot(uint slot)
    {
        uint count = ExtraCount, low = 0, high = count;
        while (low < high)
        {
            uint mid = low + (high - low) / 2;
            if (Extra(ExtraBySlot(mid)).Slot < slot) low = mid + 1; else high = mid;
        }
        var output = new List<uint>();
        for (uint p = low; p < count; p++)
        {
            uint i = ExtraBySlot(p);
            if (Extra(i).Slot != slot) break;
            output.Add(i);
        }
        return output;
    }

    /// <summary>Tombstone index: the key a delta retires.</summary>
    internal OxvKey Tombstone(uint index) => KeyAt(_tombstones.Start + (long)index * KeyLen);

    /// <summary>Foreign record index: (key, book, hint).</summary>
    internal (OxvKey Key, uint Book, uint Hint) ForeignRecord(uint index)
    {
        long at = _foreign.Start + (long)index * (KeyLen + 8);
        var s = Span(at, KeyLen + 8);
        return (KeyAt(at), U32(s, KeyLen), U32(s, KeyLen + 4) & HintMask);
    }

    private int OccRowLen => 2 * KeyLen + 12;
    private long OccCount => _occurrences is { } o ? o.Len / OccRowLen : 0;
    internal bool HasOccurrences => OccCount > 0;

    internal long OccurrenceRowCount => OccCount;

    /// <summary>reader.rs occurrences(): row i as stored, (key, is alias, anchor).</summary>
    internal (OxvKey Key, bool Alias, OxvKey Anchor) OccurrenceRow(long i)
    {
        long at = _occurrences!.Value.Start + i * OccRowLen;
        return (KeyAt(at), _p[at + 2 * KeyLen + 9] == RoleAlias, KeyAt(at + KeyLen + 8));
    }

    /// <summary>reader.rs key_occurrences: the complete snapshot for key (rows in key order, then as stored), or
    /// null when this segment does not update it.</summary>
    internal List<OxvOcc>? KeyOccurrences(OxvKey key)
    {
        long n = OccCount;
        if (n == 0) return null;
        if (KeyLen < 16 && key.Hi != 0) return null;
        long start = _occurrences!.Value.Start;
        long len = OccRowLen;
        long Partition(bool orEqual)
        {
            long lo = 0, hi = n;
            while (lo < hi)
            {
                long mid = (lo + hi) / 2;
                int c = KeyAt(start + mid * len).CompareTo(key);
                if (c < 0 || (orEqual && c == 0)) lo = mid + 1; else hi = mid;
            }
            return lo;
        }
        long s = Partition(false), e = Partition(true);
        if (s == e) return null;
        var rows = new List<OxvOcc>((int)(e - s));
        for (long i = s; i < e; i++)
        {
            long at = start + i * len;
            var r = Span(at, len);
            byte window = r[2 * KeyLen + 9] == RoleAlias ? AliasWindow : r[2 * KeyLen + 8];
            rows.Add(new OxvOcc(U32(r, KeyLen), U32(r, KeyLen + 4) & HintMask, window, KeyAt(at + KeyLen + 8)));
        }
        return rows;
    }

    private List<(uint Hint, byte Window)> RecordsOf(int b)
    {
        var book = Books[b];
        var output = new List<(uint, byte)>();
        var snapshotDone = new HashSet<OxvKey>();
        bool hasOcc = HasOccurrences;
        void PushSlot(uint slot, uint hint)
        {
            if (hasOcc)
            {
                var key = Key(slot);
                if (KeyOccurrences(key) is { } rows)
                {
                    if (snapshotDone.Add(key))
                        foreach (var r in rows) if (r.Book == b) output.Add((r.Hint, r.Window));
                    return;
                }
            }
            output.Add((hint, SlotWindow(slot)));
        }
        for (uint slot = book.SlotStart; slot < book.SlotEnd; slot++) PushSlot(slot, Hint(slot));
        for (uint i = book.ExtraStart; i < book.ExtraEnd; i++)
        {
            var (slot, hint) = Extra(i);
            if (slot < SlotCount) PushSlot(slot, hint);
        }
        for (uint i = book.ForeignStart; i < book.ForeignEnd; i++) output.Add((ForeignRecord(i).Hint, 0));
        return output;
    }

    /// <summary>reader.rs book_source_hash: the book's source text hash, or null (no such book, no BOOK_HASHES, 0).</summary>
    internal ulong? BookSourceHash(string name)
    {
        int lo = 0, hi = Books.Length - 1;
        while (lo <= hi)
        {
            int m = (lo + hi) >>> 1;
            int c = CompareOrdinalUtf8(Books[m].Name, name);
            if (c == 0)
            {
                if (_bookHashes is not { } r) return null;
                ulong v = U64(Span(r.Start + (long)m * 8, 8), 0);
                return v != 0 ? v : null;
            }
            if (c < 0) lo = m + 1; else hi = m - 1;
        }
        return null;
    }

    /// <summary>The header's identity digest (bytes 48..80).</summary>
    internal ReadOnlySpan<byte> IdentityDigest => Span(48, 32);
    /// <summary>The header's codec id and codec epoch (CODEC_PARAMS SHA-256).</summary>
    internal (ushort Id, ReadOnlyMemory<byte> Epoch) CodecHeader => (U16(Span(22, 2), 0), Span(80, 32).ToArray());

    /// <summary>Slot's encoded vector bytes and its own scale (codecs with one).</summary>
    internal ReadOnlySpan<byte> EncodedVector(uint slot, out float? scale)
    {
        int n = Codec.BytesPerVector(Dims);
        scale = _scales is { } r ? F32(Span(r.Start + (long)slot * 4, 4), 0) : null;
        return Span(_vectors.Start + (long)slot * n, n);
    }

    /// <summary>The decoded (not normalized) vector of slot.</summary>
    public float[] Vector(uint slot)
    {
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(slot, SlotCount);
        AddRef();
        try
        {
            var bytes = EncodedVector(slot, out float? scale);
            var output = new float[Dims];
            Codec.Decode(bytes, scale ?? 1.0f, output);
            return output;
        }
        finally { Release(); }
    }

    /// <summary>What the file holds.</summary>
    public OxvInfo Info()
    {
        AddRef();
        try { return InfoHeld(); }
        finally { Release(); }
    }

    private OxvInfo InfoHeld()
    {
        var books = new List<OxvBookInfo>(Books.Length);
        for (int b = 0; b < Books.Length; b++)
        {
            var recs = RecordsOf(b);
            ulong lines = 0;
            foreach (var r in recs) lines = Math.Max(lines, (ulong)r.Hint + 1);
            books.Add(new OxvBookInfo(Books[b].Name, (ulong)recs.Count, lines));
        }
        return new OxvInfo(Format, Kind, Dims, Codec.Name, ReleaseTag, FromLibraryVersion, ToLibraryVersion, SlotCount,
            ExtraCount, (ulong)OccCount, ForeignCount, TombstoneCount, books);
    }

    /// <summary>The chunk number of a window: 0 a line's first window, n its n-th, ChunkBorrowed an alias.</summary>
    public static uint ChunkOfWindow(byte window) => window == AliasWindow ? ChunkBorrowed : window;
}
