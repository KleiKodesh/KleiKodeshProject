using System.Buffers.Binary;
using System.IO.Hashing;
using System.Security.Cryptography;
using System.Text;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>writer.rs <c>PackageKind</c> (distribution/package.rs).</summary>
internal enum OxvPackageKind { Base, Delta, Compacted }

/// <summary>writer.rs <c>CodecSpec</c>: the vectors' encoding as the segments being copied carry it.</summary>
internal sealed record OxvCodecSpec(ushort Id, ushort Dim, byte[] Params, byte[] ParamsSha256, int BytesPerVector, bool HasVectorScales,
    uint DefaultFormatVersion);

/// <summary>writer.rs <c>SegmentSpec</c>.</summary>
internal sealed record OxvSegmentSpec(OxvPackageKind Kind, byte[] IdentityDigest, uint FromLibraryVersion, uint ToLibraryVersion,
    string LibraryReleaseTag);

/// <summary>occurrence.rs <c>Occurrence</c>; ordered as Rust's derive orders it: key, book, hint, anchor, window.</summary>
internal readonly record struct OxvOccurrence(OxvKey Key, uint Book, uint Hint, OxvKey Anchor, byte Window) : IComparable<OxvOccurrence>
{
    public bool IsAlias => Window == Oxv.AliasWindow;

    public int CompareTo(OxvOccurrence o)
    {
        int c = Key.CompareTo(o.Key); if (c != 0) return c;
        c = Book.CompareTo(o.Book); if (c != 0) return c;
        c = Hint.CompareTo(o.Hint); if (c != 0) return c;
        c = Anchor.CompareTo(o.Anchor); if (c != 0) return c;
        return Window.CompareTo(o.Window);
    }
}

/// <summary>writer.rs <c>PackageCounts</c>.</summary>
internal readonly record struct OxvPackageCounts(uint Books, ulong Slots, ulong Extras, ulong Foreign, ulong Tombstones);

/// <summary>writer.rs <c>WrittenSegment</c>.</summary>
internal sealed record OxvWrittenSegment(string Path, ulong Size, byte[] Sha256, byte[] SegmentId, OxvSegmentSpec Spec, OxvPackageCounts Counts);

/// <summary>
/// Writing a segment (.oxv): a port of the engine's seforim-vectors writer.rs (itself Otzaria's sidecar
/// <c>oxv/writer.rs</c> and the encoding half of <c>oxv/format.rs</c>), step for step, for what a device writes: a
/// compacted segment. Vectors arrive already encoded (copied byte for byte), so no float encoder is here.
/// <see cref="OxvSegmentBuilder"/> collects the tables, <see cref="OxvSegmentBuilder.Write"/> lays the file out and
/// returns the <see cref="OxvVectorSink"/> the vectors go through in slot order; <see cref="OxvVectorSink.Finish"/>
/// writes the block checksums and the header, flushes and hashes the file. The tables are in memory as the Rust
/// writer holds them (keys, hints, windows: a few bytes per slot); the vectors are streamed.
/// </summary>
internal sealed class OxvSegmentBuilder
{
    internal const int HeaderLen = 4096, BlockSize = 1 << 20, MaxSections = 32, DirectoryOffset = 224, DirectoryEntryLen = 40,
        HeaderCrcOffset = 4088, ReleaseTagOffset = 160, ReleaseTagLen = 64, BookEntryLen = 40, ExtraLen = 8;
    private const ulong SectionAlign = 64, VectorsAlign = 4096;
    private const uint HasExtras = 1u << 31, HintMask = ~HasExtras;
    private const uint FlagBase = 1, FlagDelta = 2, FlagCompacted = 4, FlagHasForeign = 8, FlagHasTombstones = 16;
    private const ushort SectionCritical = 1, SectionBlockSummed = 2;
    internal const ushort SBooks = 0x0001, SBookNames = 0x0002, SCodecParams = 0x0003, SBookHashes = 0x0004, SSlotKeys = 0x0010,
        SSlotHints = 0x0011, SVectors = 0x0012, SVectorScales = 0x0013, SSlotWindows = 0x0014, SExtras = 0x0020, SExtrasBySlot = 0x0021,
        SForeign = 0x0022, STombstones = 0x0023, SOccurrences = 0x0024, SBlockCrcs = 0x007F;
    private const byte RoleAlias = 1;
    private static ReadOnlySpan<byte> Magic => "OXVSEG\r\n"u8;

    internal static int KeyLen(uint formatVersion) => formatVersion >= 3 ? 8 : 16;
    private static int ForeignLen(uint v) => KeyLen(v) + 8;
    private static int OccurrenceLen(uint v) => 2 * KeyLen(v) + 12;
    private static ulong AlignUp(ulong offset, ulong align) => (offset + align - 1) / align * align;

    internal static uint Flag(OxvPackageKind k) => k switch { OxvPackageKind.Base => FlagBase, OxvPackageKind.Delta => FlagDelta, _ => FlagCompacted };
    internal static string Name(OxvPackageKind k) => k switch { OxvPackageKind.Base => "base", OxvPackageKind.Delta => "delta", _ => "compacted" };

    private static ArgumentException Invalid(string reason) => new(reason);

    internal readonly record struct BookEntry(uint NameOff, ushort NameLen, uint SlotStart, uint SlotCount, uint ExtraStart, uint ExtraCount,
        uint ForeignStart, uint ForeignCount);

    internal struct DirectoryEntry
    {
        public ushort Kind, Flags;
        public uint ElemSize, Crc32;
        public ulong Offset, Length, ElemCount;
    }

    /// <summary>format.rs <c>Header</c>.</summary>
    internal sealed class Header
    {
        public uint FormatVersion, Flags, BlockSize, BookCount, FromLibraryVersion, ToLibraryVersion;
        public ushort Dim, CodecId;
        public byte[] SegmentId = new byte[16], IdentityDigest = [], CodecParamsSha256 = [];
        public ulong SlotCount, ExtraCount, ForeignCount, TombstoneCount;
        public string LibraryReleaseTag = "";
        public DirectoryEntry[] Sections = [];

        public byte[] Encode()
        {
            if (Sections.Length > MaxSections) throw new InvalidOperationException("the directory holds 32");
            if (FormatVersion is not (2 or 3)) throw new InvalidOperationException("a format this build writes");
            var o = new byte[HeaderLen];
            var s = o.AsSpan();
            Magic.CopyTo(s);
            BinaryPrimitives.WriteUInt32LittleEndian(s[8..], FormatVersion);
            BinaryPrimitives.WriteUInt32LittleEndian(s[12..], HeaderLen);
            BinaryPrimitives.WriteUInt32LittleEndian(s[16..], Flags);
            BinaryPrimitives.WriteUInt16LittleEndian(s[20..], Dim);
            BinaryPrimitives.WriteUInt16LittleEndian(s[22..], CodecId);
            BinaryPrimitives.WriteUInt32LittleEndian(s[24..], BlockSize);
            BinaryPrimitives.WriteUInt32LittleEndian(s[28..], (uint)Sections.Length);
            SegmentId.CopyTo(s[32..48]);
            IdentityDigest.CopyTo(s[48..80]);
            CodecParamsSha256.CopyTo(s[80..112]);
            BinaryPrimitives.WriteUInt64LittleEndian(s[112..], SlotCount);
            BinaryPrimitives.WriteUInt64LittleEndian(s[120..], ExtraCount);
            BinaryPrimitives.WriteUInt64LittleEndian(s[128..], ForeignCount);
            BinaryPrimitives.WriteUInt64LittleEndian(s[136..], TombstoneCount);
            BinaryPrimitives.WriteUInt32LittleEndian(s[144..], BookCount);
            BinaryPrimitives.WriteUInt32LittleEndian(s[148..], FromLibraryVersion);
            BinaryPrimitives.WriteUInt32LittleEndian(s[152..], ToLibraryVersion);
            byte[] tag = Encoding.UTF8.GetBytes(LibraryReleaseTag);
            if (tag.Length > ReleaseTagLen) throw new InvalidOperationException("a release tag fits 64 bytes");
            tag.CopyTo(s[ReleaseTagOffset..]);
            for (int i = 0; i < Sections.Length; i++)
            {
                var e = Sections[i];
                var d = s.Slice(DirectoryOffset + i * DirectoryEntryLen, DirectoryEntryLen);
                BinaryPrimitives.WriteUInt16LittleEndian(d, e.Kind);
                BinaryPrimitives.WriteUInt16LittleEndian(d[2..], e.Flags);
                BinaryPrimitives.WriteUInt32LittleEndian(d[4..], e.ElemSize);
                BinaryPrimitives.WriteUInt64LittleEndian(d[8..], e.Offset);
                BinaryPrimitives.WriteUInt64LittleEndian(d[16..], e.Length);
                BinaryPrimitives.WriteUInt64LittleEndian(d[24..], e.ElemCount);
                BinaryPrimitives.WriteUInt32LittleEndian(d[32..], e.Crc32);
            }
            BinaryPrimitives.WriteUInt32LittleEndian(s[HeaderCrcOffset..], Crc32Of(s[..HeaderCrcOffset]));
            return o;
        }

        public Header Clone()
        {
            var h = (Header)MemberwiseClone();
            h.SegmentId = (byte[])SegmentId.Clone();
            h.Sections = (DirectoryEntry[])Sections.Clone();
            return h;
        }
    }

    internal static uint Crc32Of(ReadOnlySpan<byte> b) => System.IO.Hashing.Crc32.HashToUInt32(b);

    /// <summary>package.rs <c>validate_release_tag</c>: at most 64 bytes, no control characters.</summary>
    private static void ValidateReleaseTag(string tag)
    {
        bool control = false;
        foreach (var r in tag.EnumerateRunes()) if (Rune.IsControl(r)) { control = true; break; }
        if (Encoding.UTF8.GetByteCount(tag) > ReleaseTagLen || control)
            throw Invalid($"a release tag is at most {ReleaseTagLen} bytes with no control characters, and \"{tag}\" is not");
    }

    private readonly OxvSegmentSpec _spec;
    private readonly OxvCodecSpec _codec;
    private uint? _formatVersion;
    private readonly List<BookEntry> _books = [];
    private readonly List<ulong> _bookHashes = [];
    private bool _hasBookHashes;
    private readonly List<byte> _names = [];
    private readonly List<OxvKey> _keys = [];
    private List<uint> _hints = [];
    private List<byte> _windows = [];
    private readonly List<OxvOccurrence> _occurrences = [];
    private ulong[] _occurrenceSlots = [];
    private readonly List<(uint Slot, uint Hint)> _extras = [];
    private readonly List<(OxvKey Key, uint Book, uint Hint)> _foreign = [];
    private List<OxvKey> _tombstones = [];

    public OxvSegmentBuilder(OxvSegmentSpec spec, OxvCodecSpec codec) { _spec = spec; _codec = codec; }

    public uint SlotCount => (uint)_keys.Count;

    private static int CompareBytes(List<byte> a, int off, int len, byte[] b)
    {
        int n = Math.Min(len, b.Length);
        for (int i = 0; i < n; i++) { int c = a[off + i].CompareTo(b[i]); if (c != 0) return c; }
        return len.CompareTo(b.Length);
    }

    private static uint Total(long count) => count is >= 0 and <= uint.MaxValue ? (uint)count : throw Invalid("too many records");

    /// <summary>writer.rs <c>add_book_windowed_hashed</c>: the next book, in strictly increasing byte order of names.
    /// Returns the book's first slot.</summary>
    public uint AddBookWindowedHashed(string name, IReadOnlyList<(OxvKey Key, uint Hint)> primary, IReadOnlyList<byte> windows,
        IReadOnlyList<(uint Hint, uint Slot)> extras, IReadOnlyList<(OxvKey Key, uint Hint)> foreign, ulong? sourceHash)
    {
        if (windows.Count != 0 && windows.Count != primary.Count)
            throw Invalid($"book \"{name}\" has {primary.Count} primary record(s) and {windows.Count} window(s)");
        uint firstSlot = (uint)_keys.Count;
        if (primary.Count == 0 && extras.Count == 0 && foreign.Count == 0 && sourceHash == null) return firstSlot;
        byte[] nameBytes = Encoding.UTF8.GetBytes(name);
        if (nameBytes.Length == 0 || nameBytes.Length > ushort.MaxValue)
            throw Invalid($"a book name is 1 to 65535 bytes, and \"{name}\" is {nameBytes.Length}");
        if (_books.Count > 0)
        {
            var last = _books[^1];
            if (CompareBytes(_names, (int)last.NameOff, last.NameLen, nameBytes) >= 0)
                throw Invalid($"books are added in increasing byte order, and \"{name}\" follows "
                    + $"\"{Encoding.UTF8.GetString(_names.GetRange((int)last.NameOff, last.NameLen).ToArray())}\"");
        }
        if (primary.Any(p => p.Hint > HintMask) || extras.Any(e => e.Hint > HintMask) || foreign.Any(f => f.Hint > HintMask))
            throw Invalid($"a hint of book \"{name}\" is past {HintMask}, which bit 31 of a slot's hint cannot share");
        var entry = new BookEntry(Total(_names.Count), (ushort)nameBytes.Length, firstSlot, Total(primary.Count), Total(_extras.Count),
            Total(extras.Count), Total(_foreign.Count), Total(foreign.Count));
        Total((long)_keys.Count + primary.Count);
        Total((long)_extras.Count + extras.Count);
        Total((long)_foreign.Count + foreign.Count);
        Total((long)_names.Count + nameBytes.Length);

        _names.AddRange(nameBytes);
        foreach (var (key, hint) in primary) { _keys.Add(key); _hints.Add(hint); }
        if (windows.Count == 0) { while (_windows.Count < _keys.Count) _windows.Add(0); }
        else _windows.AddRange(windows);
        var sortedExtras = extras.ToList();
        sortedExtras.Sort((a, b) => a.Hint != b.Hint ? a.Hint.CompareTo(b.Hint) : a.Slot.CompareTo(b.Slot));
        foreach (var (hint, slot) in sortedExtras) _extras.Add((slot, hint));
        var sortedForeign = foreign.Select(f => (f.Hint, f.Key)).ToList();
        sortedForeign.Sort((a, b) => a.Hint != b.Hint ? a.Hint.CompareTo(b.Hint) : a.Key.CompareTo(b.Key));
        uint book = (uint)_books.Count;
        foreach (var (hint, key) in sortedForeign) _foreign.Add((key, book, hint));
        _books.Add(entry);
        _bookHashes.Add(sourceHash ?? 0);
        _hasBookHashes |= sourceHash != null;
        return firstSlot;
    }

    /// <summary>writer.rs <c>add_occurrences</c>: this book's complete snapshots, after its records.</summary>
    public void AddOccurrences(string name, IReadOnlyList<OxvOccurrence> occurrences)
    {
        if (occurrences.Count == 0) return;
        if (_books.Count == 0) throw Invalid("occurrences need a book");
        int book = _books.Count - 1;
        var entry = _books[book];
        if (CompareBytes(_names, (int)entry.NameOff, entry.NameLen, Encoding.UTF8.GetBytes(name)) != 0)
            throw Invalid("occurrences must follow their book");
        var referenced = new Dictionary<OxvKey, uint?>();
        for (uint slot = entry.SlotStart; slot < entry.SlotStart + entry.SlotCount; slot++) referenced[_keys[(int)slot]] = slot;
        for (int i = (int)entry.ExtraStart; i < entry.ExtraStart + entry.ExtraCount; i++)
            referenced[_keys[(int)_extras[i].Slot]] = _extras[i].Slot;
        for (int i = (int)entry.ForeignStart; i < entry.ForeignStart + entry.ForeignCount; i++)
            referenced.TryAdd(_foreign[i].Key, null);
        int words = (_keys.Count + 63) / 64;
        if (_occurrenceSlots.Length != words) Array.Resize(ref _occurrenceSlots, words);
        foreach (var record in occurrences)
        {
            if (!referenced.TryGetValue(record.Key, out uint? slot)) throw Invalid("an occurrence needs a vector record in its book");
            if (record.IsAlias) continue;
            if (slot is { } sl)
            {
                int s = (int)sl, word = s / 64, bit = s % 64;
                _windows[s] = (_occurrenceSlots[word] & (1UL << bit)) != 0 ? Math.Min(_windows[s], record.Window) : record.Window;
                _occurrenceSlots[word] |= 1UL << bit;
            }
        }
        foreach (var record in occurrences) _occurrences.Add(record with { Book = (uint)book });
    }

    /// <summary>writer.rs <c>set_tombstones</c>.</summary>
    public void SetTombstones(IEnumerable<OxvKey> keys)
    {
        var sorted = keys.ToList();
        sorted.Sort();
        _tombstones = [];
        foreach (var k in sorted) if (_tombstones.Count == 0 || !_tombstones[^1].Equals(k)) _tombstones.Add(k);
    }

    /// <summary>writer.rs <c>minimize_slot_window</c>.</summary>
    public void MinimizeSlotWindow(uint slot, byte window) => _windows[(int)slot] = Math.Min(_windows[(int)slot], window);

    /// <summary>writer.rs <c>set_format_version</c>.</summary>
    public void SetFormatVersion(uint version)
    {
        if (version is not (2 or 3)) throw Invalid($"segment format {version} is not one this build writes");
        _formatVersion = version;
    }

    private static void PutKey(List<byte> o, OxvKey k, int keyLen)
    {
        Span<byte> b = stackalloc byte[16];
        k.CopyTo(b);
        for (int i = 0; i < keyLen; i++) o.Add(b[i]);
    }

    private static void PutU32(List<byte> o, uint v) { o.Add((byte)v); o.Add((byte)(v >> 8)); o.Add((byte)(v >> 16)); o.Add((byte)(v >> 24)); }

    private static void PutU64(List<byte> o, ulong v) { PutU32(o, (uint)v); PutU32(o, (uint)(v >> 32)); }

    /// <summary>writer.rs <c>write</c>: lays the file out at path (which must not exist), writes every table, and
    /// returns the sink the vectors go through.</summary>
    public OxvVectorSink Write(string path)
    {
        ValidateReleaseTag(_spec.LibraryReleaseTag);
        uint slotCount = (uint)_keys.Count;
        foreach (var (slot, _) in _extras)
            if (slot >= slotCount) throw Invalid($"an extra record names slot {slot}, and the segment has {slotCount}");
        uint formatVersion = _formatVersion ?? _codec.DefaultFormatVersion;
        int keyLen = KeyLen(formatVersion);
        bool hasForeign = _foreign.Count > 0, hasTombstones = _tombstones.Count > 0;
        if (_spec.Kind != OxvPackageKind.Delta && (hasForeign || hasTombstones))
            throw Invalid($"a {Name(_spec.Kind)} carries no foreign records and no tombstones");

        var hints = _hints;
        _hints = [];
        foreach (var (slot, _) in _extras) hints[(int)slot] |= HasExtras;
        var bySlot = Enumerable.Range(0, _extras.Count).Select(i => (uint)i).ToArray();
        Array.Sort(bySlot, (a, b) => _extras[(int)a].Slot != _extras[(int)b].Slot ? _extras[(int)a].Slot.CompareTo(_extras[(int)b].Slot) : a.CompareTo(b));

        var books = new List<byte>(_books.Count * BookEntryLen);
        foreach (var b in _books)
        {
            PutU32(books, b.NameOff);
            books.Add((byte)b.NameLen); books.Add((byte)(b.NameLen >> 8)); books.Add(0); books.Add(0);
            PutU32(books, b.SlotStart); PutU32(books, b.SlotCount); PutU32(books, b.ExtraStart); PutU32(books, b.ExtraCount);
            PutU32(books, b.ForeignStart); PutU32(books, b.ForeignCount); PutU64(books, 0);
        }
        var extras = new List<byte>(_extras.Count * ExtraLen);
        foreach (var (slot, hint) in _extras) { PutU32(extras, slot); PutU32(extras, hint); }
        var extrasBySlot = new List<byte>(bySlot.Length * 4);
        foreach (uint i in bySlot) PutU32(extrasBySlot, i);
        var foreign = new List<byte>(_foreign.Count * ForeignLen(formatVersion));
        foreach (var (key, book, hint) in _foreign) { PutKey(foreign, key, keyLen); PutU32(foreign, book); PutU32(foreign, hint); }
        // narrowed tombstones, consecutive duplicates dropped (Vec::dedup on the narrowed slices)
        var tombstones = new List<byte>(_tombstones.Count * keyLen);
        ulong tombstoneCount = 0;
        byte[]? previous = null;
        foreach (var k in _tombstones)
        {
            var narrow = new byte[16];
            k.CopyTo(narrow);
            narrow = narrow[..keyLen];
            if (previous != null && previous.AsSpan().SequenceEqual(narrow)) continue;
            previous = narrow;
            tombstones.AddRange(narrow);
            tombstoneCount++;
        }
        var hintBytes = new byte[hints.Count * 4];
        for (int i = 0; i < hints.Count; i++) BinaryPrimitives.WriteUInt32LittleEndian(hintBytes.AsSpan(i * 4), hints[i]);
        var keyBytes = new byte[(long)_keys.Count * keyLen];
        Span<byte> kb = stackalloc byte[16];
        for (int i = 0; i < _keys.Count; i++) { _keys[i].CopyTo(kb); kb[..keyLen].CopyTo(keyBytes.AsSpan(i * keyLen)); }

        ulong vectorBytes = (ulong)_codec.BytesPerVector;
        ulong vectorsLen = slotCount * vectorBytes;
        ulong scalesLen = _codec.HasVectorScales ? slotCount * 4UL : 0;
        var windowList = _windows;
        _windows = [];
        byte[]? windowBytes = windowList.Any(w => w != 0) ? windowList.ToArray() : null;
        ulong windowsLen = (ulong)(windowBytes?.Length ?? 0);
        // Rows sort as the sidecar's rows decode: key, book, hint, anchor, window; one row per (anchor, window) in a group.
        _occurrences.Sort();
        var kept = new List<OxvOccurrence>(_occurrences.Count);
        (OxvKey, uint)? current = null;
        var parents = new HashSet<(OxvKey, byte)>();
        foreach (var record in _occurrences)
        {
            var group = (record.Key, record.Book);
            if (current is not { } cur || !cur.Equals(group)) { current = group; parents.Clear(); }
            if (parents.Add((record.Anchor, record.Window))) kept.Add(record);
        }
        var occurrenceBytes = new List<byte>(kept.Count * OccurrenceLen(formatVersion));
        foreach (var row in kept)
        {
            if (row.IsAlias && keyLen == 16) throw Invalid("an alias occurrence needs segment format 3");
            PutKey(occurrenceBytes, row.Key, keyLen);
            PutU32(occurrenceBytes, row.Book);
            PutU32(occurrenceBytes, row.Hint);
            PutKey(occurrenceBytes, row.Anchor, keyLen);
            if (row.IsAlias) { occurrenceBytes.Add(0); occurrenceBytes.Add(RoleAlias); }
            else { occurrenceBytes.Add(row.Window); occurrenceBytes.Add(0); }
            occurrenceBytes.Add(0); occurrenceBytes.Add(0);
        }
        ulong occurrenceCount = (ulong)kept.Count;
        ulong occurrencesLen = (ulong)occurrenceBytes.Count;
        byte[] bookHashBytes = [];
        if (_hasBookHashes)
        {
            bookHashBytes = new byte[_bookHashes.Count * 8];
            for (int i = 0; i < _bookHashes.Count; i++) BinaryPrimitives.WriteUInt64LittleEndian(bookHashBytes.AsSpan(i * 8), _bookHashes[i]);
        }
        ulong bookHashesLen = (ulong)bookHashBytes.Length;
        static ulong Blocks(ulong len) => (len + BlockSize - 1) / BlockSize;
        ulong crcCount = Blocks((ulong)hintBytes.Length) + Blocks((ulong)keyBytes.Length) + Blocks(vectorsLen) + Blocks(scalesLen)
            + Blocks(windowsLen) + Blocks(occurrencesLen) + Blocks(bookHashesLen);

        // The layout: small metadata first, vectors last (kind, elem size, length, count, summed).
        ulong paramsLen = (ulong)_codec.Params.Length;
        var plan = new List<(ushort Kind, uint ElemSize, ulong Length, ulong Count, bool Summed)>
        {
            (SBooks, BookEntryLen, (ulong)books.Count, (ulong)_books.Count, false),
            (SBookNames, 1, (ulong)_names.Count, (ulong)_names.Count, false),
            (SCodecParams, 1, paramsLen, paramsLen, false),
            (SExtras, ExtraLen, (ulong)extras.Count, (ulong)_extras.Count, false),
            (SExtrasBySlot, 4, (ulong)extrasBySlot.Count, (ulong)bySlot.Length, false),
            (SForeign, (uint)ForeignLen(formatVersion), (ulong)foreign.Count, (ulong)_foreign.Count, false),
            (STombstones, (uint)keyLen, (ulong)tombstones.Count, tombstoneCount, false),
            (SBlockCrcs, 4, crcCount * 4, crcCount, false),
            (SSlotHints, 4, (ulong)hintBytes.Length, slotCount, true),
            (SSlotKeys, (uint)keyLen, (ulong)keyBytes.Length, slotCount, true),
            (SVectors, (uint)vectorBytes, vectorsLen, slotCount, true),
        };
        if (_codec.HasVectorScales) plan.Add((SVectorScales, 4, scalesLen, slotCount, true));
        if (windowBytes != null) plan.Add((SSlotWindows, 1, windowsLen, slotCount, true));
        if (occurrenceCount > 0) plan.Add((SOccurrences, (uint)OccurrenceLen(formatVersion), occurrencesLen, occurrenceCount, true));
        if (_hasBookHashes) plan.Add((SBookHashes, 8, bookHashesLen, (ulong)_books.Count, true));
        ulong offset = HeaderLen;
        var sections = new DirectoryEntry[plan.Count];
        for (int i = 0; i < plan.Count; i++)
        {
            var (kind, elemSize, length, elemCount, summed) = plan[i];
            offset = AlignUp(offset, kind == SVectors ? VectorsAlign : SectionAlign);
            sections[i] = new DirectoryEntry
            {
                Kind = kind, Flags = (ushort)(SectionCritical | (summed ? SectionBlockSummed : 0)), ElemSize = elemSize, Offset = offset,
                Length = length, ElemCount = elemCount,
            };
            offset += length;
        }

        bool compacted = _spec.Kind == OxvPackageKind.Compacted;
        byte[] segmentId = compacted
            ? new byte[16]
            : SegmentId(_spec.IdentityDigest, _spec.Kind, _spec.FromLibraryVersion, _spec.ToLibraryVersion, SHA256.HashData(keyBytes));
        uint flags = Flag(_spec.Kind);
        if (hasForeign) flags |= FlagHasForeign;
        if (hasTombstones) flags |= FlagHasTombstones;
        var header = new Header
        {
            FormatVersion = formatVersion, Flags = flags, Dim = _codec.Dim, CodecId = _codec.Id, BlockSize = BlockSize, SegmentId = segmentId,
            IdentityDigest = _spec.IdentityDigest, CodecParamsSha256 = _codec.ParamsSha256, SlotCount = slotCount,
            ExtraCount = (ulong)_extras.Count, ForeignCount = (ulong)_foreign.Count, TombstoneCount = tombstoneCount,
            BookCount = (uint)_books.Count, FromLibraryVersion = _spec.FromLibraryVersion, ToLibraryVersion = _spec.ToLibraryVersion,
            LibraryReleaseTag = _spec.LibraryReleaseTag, Sections = sections,
        };

        // create_new: an existing file is an error
        var file = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete, 1, FileOptions.None);
        var sink = new OxvVectorSink(file, path, header, _spec, _codec, crcCount, slotCount, compacted, windowBytes, occurrenceBytes.ToArray(),
            bookHashBytes, scalesLen);
        try { sink.WriteTables([books.ToArray(), _names.ToArray(), _codec.Params, extras.ToArray(), extrasBySlot.ToArray(), foreign.ToArray(), tombstones.ToArray()], hintBytes, keyBytes); }
        catch { sink.Abandon(); throw; }
        return sink;
    }

    /// <summary>writer.rs <c>segment_id</c>: the id a release is installed under.</summary>
    internal static byte[] SegmentId(byte[] identityDigest, OxvPackageKind kind, uint from, uint to, byte[] keysSha256)
    {
        using var h = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        h.AppendData("oxv-segment-id"u8);
        h.AppendData(identityDigest);
        h.AppendData([(byte)Flag(kind)]);
        Span<byte> b = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(b, from); h.AppendData(b);
        BinaryPrimitives.WriteUInt32LittleEndian(b, to); h.AppendData(b);
        h.AppendData(keysSha256);
        return h.GetHashAndReset()[..16];
    }

    /// <summary>writer.rs <c>compacted_segment_id</c>: the id a segment compacted on a device goes under.</summary>
    internal static byte[] CompactedSegmentId(Header header, byte[][] sectionSha256)
    {
        var unnamed = header.Clone();
        unnamed.SegmentId = new byte[16];
        using var h = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        h.AppendData("oxv-compacted-segment-id\n"u8);
        h.AppendData(unnamed.Encode().AsSpan(0, HeaderCrcOffset));
        foreach (var d in sectionSha256) h.AppendData(d);
        return h.GetHashAndReset()[..16];
    }
}

/// <summary>writer.rs <c>VectorSink</c>: the vectors in slot order, then <see cref="Finish"/>. Dispose without Finish
/// closes the file (the caller removes it).</summary>
internal sealed class OxvVectorSink : IDisposable
{
    private const int BlockSize = OxvSegmentBuilder.BlockSize;
    private readonly FileStream _file;
    private readonly BufferedStream _out;
    private long _at;
    private readonly string _path;
    private readonly OxvSegmentBuilder.Header _header;
    private readonly OxvSegmentSpec _spec;
    private readonly int _bytesPerVector;
    private readonly OxvPackageCounts _counts;
    private readonly ulong _expected;
    private ulong _written;
    private readonly Crc32 _block = new();
    private int _inBlock;
    private readonly List<uint> _blockCrcs;
    private byte[][]? _sectionSha256;
    private IncrementalHash? _vectorsSha256;
    private MemoryStream? _scales;
    private byte[]? _windows;
    private byte[] _occurrences;
    private byte[] _bookHashes;
    private bool _closed;

    internal OxvVectorSink(FileStream file, string path, OxvSegmentBuilder.Header header, OxvSegmentSpec spec, OxvCodecSpec codec, ulong crcCount,
        uint slotCount, bool compacted, byte[]? windows, byte[] occurrences, byte[] bookHashes, ulong scalesLen)
    {
        _file = file;
        _out = new BufferedStream(file, 4 << 20);
        _path = path;
        _header = header;
        _spec = spec;
        _bytesPerVector = codec.BytesPerVector;
        _counts = new OxvPackageCounts(header.BookCount, header.SlotCount, header.ExtraCount, header.ForeignCount, header.TombstoneCount);
        _expected = slotCount;
        _blockCrcs = new List<uint>((int)Math.Min(crcCount, int.MaxValue));
        _sectionSha256 = compacted ? new byte[header.Sections.Length][] : null;
        if (_sectionSha256 != null) for (int i = 0; i < _sectionSha256.Length; i++) _sectionSha256[i] = new byte[32];
        _vectorsSha256 = compacted ? IncrementalHash.CreateHash(HashAlgorithmName.SHA256) : null;
        _scales = codec.HasVectorScales ? new MemoryStream(checked((int)scalesLen)) : null;
        _windows = windows;
        _occurrences = occurrences;
        _bookHashes = bookHashes;
    }

    private void WriteAll(ReadOnlySpan<byte> bytes) { _out.Write(bytes); _at += bytes.Length; }

    private void PadTo(ulong offset)
    {
        Span<byte> zeros = stackalloc byte[4096];
        zeros.Clear();
        while ((ulong)_at < offset) WriteAll(zeros[..(int)Math.Min(offset - (ulong)_at, 4096UL)]);
    }

    private static IEnumerable<uint> BlockCrcs(byte[] bytes)
    {
        for (int at = 0; at < bytes.Length; at += BlockSize)
            yield return OxvSegmentBuilder.Crc32Of(bytes.AsSpan(at, Math.Min(BlockSize, bytes.Length - at)));
    }

    /// <summary>The rest of writer.rs <c>write</c>: the header's room, the small tables, BLOCK_CRCS' room, hints and keys.</summary>
    internal void WriteTables(byte[][] contents, byte[] hintBytes, byte[] keyBytes)
    {
        var s = _header.Sections;
        WriteAll(new byte[OxvSegmentBuilder.HeaderLen]);
        for (int i = 0; i < contents.Length; i++)
        {
            PadTo(s[i].Offset);
            WriteAll(contents[i]);
            s[i].Crc32 = OxvSegmentBuilder.Crc32Of(contents[i]);
            if (_sectionSha256 != null) _sectionSha256[i] = SHA256.HashData(contents[i]);
        }
        if (_sectionSha256 != null)
        {
            _sectionSha256[8] = SHA256.HashData(hintBytes);
            _sectionSha256[9] = SHA256.HashData(keyBytes);
        }
        _blockCrcs.AddRange(BlockCrcs(hintBytes));
        _blockCrcs.AddRange(BlockCrcs(keyBytes));
        PadTo(s[7].Offset);
        for (ulong n = 0; n < s[7].Length; n += 4096) WriteAll(new byte[(int)Math.Min(4096, s[7].Length - n)]);
        PadTo(s[8].Offset);
        WriteAll(hintBytes);
        PadTo(s[9].Offset);
        WriteAll(keyBytes);
        PadTo(s[10].Offset);
    }

    /// <summary>writer.rs <c>push_encoded</c>.</summary>
    public void PushEncoded(ReadOnlySpan<byte> encoded, float? scale)
    {
        if (_scales != null && !(scale is { } sc && float.IsFinite(sc) && sc >= 0))
            throw new ArgumentException("this codec needs each vector's scale, finite and not negative");
        if (_scales == null && scale != null) throw new ArgumentException("this codec has no scale per vector");
        if (encoded.Length != _bytesPerVector)
            throw new ArgumentException($"a vector of this codec is {_bytesPerVector} bytes, and this one is {encoded.Length}");
        if (_written == _expected) throw new ArgumentException($"the segment has {_expected} slot(s), and every one has its vector");
        WriteAll(encoded);
        _vectorsSha256?.AppendData(encoded);
        if (_scales != null)
        {
            Span<byte> b = stackalloc byte[4];
            BinaryPrimitives.WriteSingleLittleEndian(b, scale!.Value);
            _scales.Write(b);
        }
        var rest = encoded;
        while (!rest.IsEmpty)
        {
            int take = Math.Min(rest.Length, BlockSize - _inBlock);
            _block.Append(rest[..take]);
            _inBlock += take;
            rest = rest[take..];
            if (_inBlock == BlockSize)
            {
                _blockCrcs.Add(_block.GetCurrentHashAsUInt32());
                _block.Reset();
                _inBlock = 0;
            }
        }
        _written++;
    }

    private void PutSection(ushort kind, byte[] bytes)
    {
        int entry = Array.FindIndex(_header.Sections, e => e.Kind == kind);
        if (entry < 0) throw new InvalidOperationException("the section is laid out");
        PadTo(_header.Sections[entry].Offset);
        WriteAll(bytes);
        _blockCrcs.AddRange(BlockCrcs(bytes));
        if (_sectionSha256 != null) _sectionSha256[entry] = SHA256.HashData(bytes);
    }

    /// <summary>writer.rs <c>finish</c>.</summary>
    public OxvWrittenSegment Finish()
    {
        if (_written != _expected) throw new ArgumentException($"the segment has {_expected} slot(s), and {_written} vector(s) arrived");
        if (_inBlock > 0) _blockCrcs.Add(_block.GetCurrentHashAsUInt32());
        if (_scales != null) { var sc = _scales.ToArray(); _scales = null; PutSection(OxvSegmentBuilder.SVectorScales, sc); }
        if (_windows != null) { var w = _windows; _windows = null; PutSection(OxvSegmentBuilder.SSlotWindows, w); }
        if (_occurrences.Length > 0) { var o = _occurrences; _occurrences = []; PutSection(OxvSegmentBuilder.SOccurrences, o); }
        if (_header.Sections.Any(e => e.Kind == OxvSegmentBuilder.SBookHashes)) { var h = _bookHashes; _bookHashes = []; PutSection(OxvSegmentBuilder.SBookHashes, h); }
        var crcBytes = new byte[_blockCrcs.Count * 4];
        for (int i = 0; i < _blockCrcs.Count; i++) BinaryPrimitives.WriteUInt32LittleEndian(crcBytes.AsSpan(i * 4), _blockCrcs[i]);
        ref var crcEntry = ref _header.Sections[7];
        if ((ulong)crcBytes.Length != crcEntry.Length) throw new ArgumentException("the block checksums do not fill their section");
        crcEntry.Crc32 = OxvSegmentBuilder.Crc32Of(crcBytes);
        ulong crcOffset = crcEntry.Offset;
        if (_sectionSha256 != null && _vectorsSha256 != null)
        {
            var digests = _sectionSha256;
            _sectionSha256 = null;
            digests[7] = SHA256.HashData(crcBytes);
            digests[10] = _vectorsSha256.GetHashAndReset();
            _vectorsSha256.Dispose();
            _vectorsSha256 = null;
            _header.SegmentId = OxvSegmentBuilder.CompactedSegmentId(_header, digests);
        }
        _out.Flush();
        _file.Seek((long)crcOffset, SeekOrigin.Begin);
        _file.Write(crcBytes);
        _file.Seek(0, SeekOrigin.Begin);
        _file.Write(_header.Encode());
        _file.Flush(true);
        _file.Seek(0, SeekOrigin.Begin);
        using var hasher = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[1 << 20];
        ulong size = 0;
        while (true)
        {
            int read = _file.Read(buffer);
            if (read == 0) break;
            hasher.AppendData(buffer, 0, read);
            size += (ulong)read;
        }
        Dispose();
        return new OxvWrittenSegment(_path, size, hasher.GetHashAndReset(), _header.SegmentId, _spec, _counts);
    }

    /// <summary>Closes the file without finishing it.</summary>
    internal void Abandon() => Dispose();

    public void Dispose()
    {
        if (_closed) return;
        _closed = true;
        _vectorsSha256?.Dispose();
        // after a failed write the buffered rest is lost with the file, which the caller removes
        try { _out.Dispose(); } catch (IOException) { }
        finally { _file.Dispose(); }
    }
}
