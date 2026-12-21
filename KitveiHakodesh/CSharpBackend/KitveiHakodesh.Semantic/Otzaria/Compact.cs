using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using static KitveiHakodesh.Semantic.Otzaria.SetFiles;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>compact.rs <c>CompactionPolicy</c>: every field the sidecar's default.</summary>
public sealed record VectorCompactionPolicy
{
    /// <summary>Compact once the deltas together are more than this fraction of the base.</summary>
    public double MaxDeltaRatio { get; init; } = 0.20;
    /// <summary>Compact once the set has more segments than this.</summary>
    public uint MaxSegments { get; init; } = 4;
    /// <summary>Compact once more than this fraction of the slots is dead.</summary>
    public double MaxDeadRatio { get; init; } = 0.05;
    /// <summary>Refuse to start without this many times the output's size free.</summary>
    public double MinFreeSpaceFactor { get; init; } = 1.15;
    /// <summary>Re-anchor every record on the live index, when it holds the set's library version.</summary>
    public bool RefreshHints { get; init; } = true;
    /// <summary>Compact whatever the thresholds say.</summary>
    public bool Force { get; init; }

    /// <summary>otzaria_search_engine <c>compaction_policy</c>: a ratio is a finite number from 0, the free-space factor one
    /// from 1; otherwise <c>invalid</c>, naming <c>policy.&lt;option&gt;</c>.</summary>
    public void Check()
    {
        foreach (var (name, value) in new[] { ("max_delta_ratio", MaxDeltaRatio), ("max_dead_ratio", MaxDeadRatio) })
            if (!(double.IsFinite(value) && value >= 0))
                throw Fail(VectorInstallKind.Invalid, $"policy.{name}: {Num(value)}, and a ratio is a finite number from 0");
        double factor = MinFreeSpaceFactor;
        if (!(double.IsFinite(factor) && factor >= 1))
            throw Fail(VectorInstallKind.Invalid,
                $"policy.min_free_space_factor: {Num(factor)}, and a compaction needs at least its output's size free: a finite number from 1");
    }

    private static string Num(double v) => v.ToString(CultureInfo.InvariantCulture);

    /// <summary>compact.rs <c>wants</c>: why this policy would compact a set of these segment sizes (base first) and
    /// live / dead slots, or null.</summary>
    public string? Wants(IReadOnlyList<ulong> sizes, ulong slotsLive, ulong slotsDead)
    {
        if (Force) return "forced";
        if (sizes.Count > MaxSegments) return $"{sizes.Count} segments, more than {MaxSegments}";
        ulong b = sizes.Count > 0 ? sizes[0] : 0;
        ulong deltas = 0;
        for (int i = 1; i < sizes.Count; i++) deltas += sizes[i];
        if (b > 0 && deltas > MaxDeltaRatio * b) return $"the deltas hold {deltas} bytes, more than {Num(MaxDeltaRatio)} of the base's {b}";
        ulong slots = slotsLive + slotsDead;
        if (slots > 0 && slotsDead > MaxDeadRatio * slots) return $"{slotsDead} of {slots} slots are dead, more than {Num(MaxDeadRatio)}";
        return null;
    }
}

/// <summary>compact.rs <c>CompactionReport</c>.</summary>
public sealed record VectorCompactionReport(bool Compacted, string Reason, ulong Generation, ulong BytesBefore, ulong BytesAfter, ulong SlotsBefore,
    ulong SlotsAfter, ulong RecordsPruned, ulong HintsRefreshed, ulong ElapsedMs);

/// <summary>resolve.rs <c>RecordRef</c>: one record of a key in a book.</summary>
public sealed record VectorRecordRef(string Book, uint Hint, byte Window, OxvKey? Anchor);

/// <summary>resolve.rs <c>LiveKeySource</c>: the application's live index as compaction asks it.</summary>
public interface IVectorLiveKeySource
{
    /// <summary>The library version the index holds.</summary>
    uint LibraryVersion { get; }

    /// <summary>Resolve and verify one occurrence within its book against the live index. Null: the source does not
    /// verify fully; empty: no live occurrence remains.</summary>
    List<VectorRecordRef>? ResolveRecord(OxvKey key, VectorRecordRef record, CancellationToken cancel) => null;

    /// <summary>Fills output with (ordinal, chunk key column value) for every live line of book (0 for a line that is not
    /// embedded); false when the index holds no such book.</summary>
    bool BookKeys(string book, List<(uint Ordinal, ulong Value)> output);
}

/// <summary>
/// Compaction: a set's segments merged into one, on the device, by file operations alone. A port of the engine's
/// seforim-vectors compact.rs (Otzaria's sidecar <c>segment_set/compact.rs</c>) step for step, on this library's
/// reader (<see cref="VectorSet"/>), writer (<see cref="OxvSegmentBuilder"/>) and install machinery (lock, recover,
/// generation commit, garbage). Vectors are copied byte for byte (every segment of a set shares one codec epoch), after
/// every block of every source is verified. Records are gathered book by book from the newest complete snapshot of each
/// key; vectors stay deduplicated: the first appearance takes a slot, later books an extra. The output's tables (keys,
/// hints, records of one book) are held in memory as the Rust writer holds them; the vectors stream from the mapped
/// sources into the new file. A full disk is <c>no_space</c>; a source block failing its CRC condemns that segment and
/// the compaction refuses with <c>corrupt</c>.
/// </summary>
public static class VectorCompact
{
    private const uint Unassigned = uint.MaxValue;
    private const string StagingDir = "staging";

    private sealed class RecordComparer : IComparer<(OxvKey Key, VectorRecordRef R)>
    {
        public static readonly RecordComparer Instance = new();
        public int Compare((OxvKey Key, VectorRecordRef R) a, (OxvKey Key, VectorRecordRef R) b)
        {
            int c = a.R.Hint.CompareTo(b.R.Hint); if (c != 0) return c;
            c = a.Key.CompareTo(b.Key); if (c != 0) return c;
            c = a.R.Window.CompareTo(b.R.Window); if (c != 0) return c;
            // Option<Key>: None first
            if (a.R.Anchor is not { } x) return b.R.Anchor is null ? 0 : -1;
            if (b.R.Anchor is not { } y) return 1;
            return x.CompareTo(y);
        }
    }

    /// <summary>compact.rs <c>sort_records</c>, then Vec::dedup.</summary>
    private static void SortDedup(List<(OxvKey Key, VectorRecordRef R)> records)
    {
        records.Sort(RecordComparer.Instance);
        int w = 0;
        for (int i = 0; i < records.Count; i++)
            if (w == 0 || !records[i].Equals(records[w - 1])) records[w++] = records[i];
        records.RemoveRange(w, records.Count - w);
    }

    private static int FindBook(Oxv segment, string name)
    {
        int lo = 0, hi = segment.Books.Length - 1;
        while (lo <= hi)
        {
            int m = (lo + hi) >>> 1;
            int c = Oxv.CompareOrdinalUtf8(segment.Books[m].Name, name);
            if (c == 0) return m;
            if (c < 0) lo = m + 1; else hi = m - 1;
        }
        return -1;
    }

    /// <summary>segment_set/mod.rs <c>book_source_hash</c>: the newest segment holding the book decides.</summary>
    internal static ulong? BookSourceHash(Oxv[] segments, string name)
    {
        for (int i = segments.Length - 1; i >= 0; i--)
            if (FindBook(segments[i], name) >= 0) return segments[i].BookSourceHash(name);
        return null;
    }

    /// <summary>segment_set/mod.rs <c>book_occurrences</c>: effective complete occurrences in a book; newest per-key
    /// snapshots replace every older location.</summary>
    internal static void BookOccurrences(VectorSet set, string name, List<(OxvKey Key, VectorRecordRef R)> output)
    {
        output.Clear();
        var segments = set.Segments;
        var links = set.Links;
        var records = new Dictionary<OxvKey, VectorRecordRef>();
        for (int seg = 0; seg < segments.Length; seg++)
        {
            var segment = segments[seg];
            int index = FindBook(segment, name);
            if (index < 0) continue;
            var book = segment.Books[index];
            var fresh = new Dictionary<OxvKey, VectorRecordRef>();
            void Add(OxvKey key, uint hint, byte window)
            {
                if (!fresh.TryGetValue(key, out var record)) fresh[key] = new VectorRecordRef(book.Name, hint, window, null);
                else if (hint < record.Hint) fresh[key] = record with { Hint = hint, Window = window };
            }
            for (uint slot = book.SlotStart; slot < book.SlotEnd; slot++)
                if (set.IsLive((ushort)seg, slot)) Add(segment.Key(slot), segment.Hint(slot), segment.SlotWindow(slot));
            for (uint extra = book.ExtraStart; extra < book.ExtraEnd; extra++)
            {
                var (slot, hint) = segment.Extra(extra);
                if (set.IsLive((ushort)seg, slot)) Add(segment.Key(slot), hint, segment.SlotWindow(slot));
            }
            for (uint foreign = book.ForeignStart; foreign < book.ForeignEnd; foreign++)
            {
                var (key, _, hint) = segment.ForeignRecord(foreign);
                if (foreign < links[seg].Length && links[seg][foreign] is { Resolved: true } l && set.IsLive(l.Seg, l.Slot))
                    Add(key, hint, segments[l.Seg].SlotWindow(l.Slot));
            }
            foreach (var kv in fresh) records[kv.Key] = kv.Value;
        }
        foreach (var (key, legacy) in records)
        {
            bool found = false;
            for (int i = segments.Length - 1; i >= 0; i--)
            {
                var segment = segments[i];
                if (segment.KeyOccurrences(key) is not { } snapshot) continue;
                foreach (var r in snapshot)
                {
                    string bookName = segment.Books[r.Book].Name;
                    if (bookName == name) output.Add((key, new VectorRecordRef(bookName, r.Hint, r.Window, r.Anchor)));
                }
                found = true;
                break;
            }
            if (!found) output.Add((key, legacy));
        }
        SortDedup(output);
    }

    /// <summary>compact.rs <c>compact</c>: merges the set at dir into one segment when policy asks. Locked throughout; the
    /// new generation replaces the old in one flip. Cancellable between blocks, books and every 4096 vectors; a cancelled
    /// or failed compaction leaves the set as it was.</summary>
    public static VectorCompactionReport Compact(string dir, VectorCompactionPolicy policy, IVectorLiveKeySource? live = null,
        CancellationToken cancel = default)
    {
        var started = Stopwatch.StartNew();
        policy.Check();
        using var setLock = SetLock.Take(dir);
        Recover(dir);
        try { return CompactLocked(dir, policy, live, cancel, started); }
        catch
        {
            try { Recover(dir); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }

    private static VectorCompactionReport CompactLocked(string dir, VectorCompactionPolicy policy, IVectorLiveKeySource? live,
        CancellationToken cancel, Stopwatch started)
    {
        var set = VectorSet.Open(dir);
        bool open = true;
        try
        {
            var basePointer = new[] { ReadPointer(dir, "CURRENT"), ReadPointer(dir, "PREVIOUS") }
                .Where(p => !p.Error).Select(p => p.Value).FirstOrDefault(p => p != null && p.Generation == set.Generation)
                ?? throw Fail(VectorInstallKind.Corrupt, "the set's pointer is gone");
            var document = ReadGeneration(dir, basePointer) ?? throw Fail(VectorInstallKind.Corrupt, "the set's generation does not read");
            var sizes = document.Segments.Select(s => s.Size).ToList();
            ulong slotsDead = document.Stats.SlotsDead;
            ulong slotsLive = document.Stats.Slots - slotsDead;
            ulong slotsBefore = slotsLive + slotsDead;
            ulong bytesBefore = document.Stats.Bytes;
            if (policy.Wants(sizes, slotsLive, slotsDead) is not { } reason)
                return new VectorCompactionReport(false, "no threshold of the policy is reached", document.Generation, bytesBefore, bytesBefore,
                    slotsBefore, slotsBefore, 0, 0, (ulong)started.ElapsedMilliseconds);
            var segments = set.Segments;
            var deleted = set.Deleted;
            int bytesPerVector = segments[0].Codec.BytesPerVector(segments[0].Dims);
            bool hasScales = segments[0].HasVectorScales;
            ulong width = (ulong)bytesPerVector + (hasScales ? 4UL : 0);
            ulong estimate = slotsLive * (width + 20) + (64 << 10);
            ulong needed = (ulong)(estimate * policy.MinFreeSpaceFactor);
            if (Space.Available(dir) is { } available && available < needed)
                throw Fail(VectorInstallKind.NoSpace, $"{needed} bytes are needed and {available} are free");

            // 0. Every block of every source. What is copied lands under CRCs computed afresh, so a source that fails is
            // condemned as a verification condemns it, and nothing is written.
            for (int i = 0; i < segments.Length; i++)
            {
                try { VerifyBlocks(segments[i], cancel); }
                catch (VectorInstallException e)
                {
                    Condemn(dir, document.Segments[i].Id, Sha256Hex(segments[i]), e.Message, cancel);
                    throw;
                }
            }

            // 1. Every live slot, by key, the newest segment's copy first.
            var liveSlots = new List<(OxvKey Key, ushort Seg, uint Slot)>((int)Math.Min(slotsLive, int.MaxValue));
            for (int seg = 0; seg < segments.Length; seg++)
            {
                var segment = segments[seg];
                for (uint slot = 0; slot < segment.SlotCount; slot++)
                {
                    int w = (int)(slot / 64);
                    bool dead = w < deleted[seg].Length && (deleted[seg][w] & (1UL << (int)(slot % 64))) != 0;
                    if (!dead) liveSlots.Add((segment.Key(slot), (ushort)seg, slot));
                }
            }
            liveSlots.Sort((a, b) =>
            {
                int c = a.Key.CompareTo(b.Key); if (c != 0) return c;
                c = b.Seg.CompareTo(a.Seg); if (c != 0) return c;
                return a.Slot.CompareTo(b.Slot);
            });
            {
                int w = 0;
                for (int i = 0; i < liveSlots.Count; i++)
                    if (w == 0 || !liveSlots[i].Key.Equals(liveSlots[w - 1].Key)) liveSlots[w++] = liveSlots[i];
                liveSlots.RemoveRange(w, liveSlots.Count - w);
            }
            var newSlot = new uint[liveSlots.Count];
            Array.Fill(newSlot, Unassigned);
            int FindLive(OxvKey key)
            {
                int lo = 0, hi = liveSlots.Count - 1;
                while (lo <= hi)
                {
                    int m = (lo + hi) >>> 1;
                    int c = liveSlots[m].Key.CompareTo(key);
                    if (c == 0) return m;
                    if (c < 0) lo = m + 1; else hi = m - 1;
                }
                return -1;
            }

            // 2. and 3. Records book by book, slots assigned as a build assigns them.
            var books = new List<(string Name, ushort Seg)>();
            for (int seg = 0; seg < segments.Length; seg++)
                foreach (var b in segments[seg].Books) books.Add((b.Name, (ushort)seg));
            books.Sort((a, b) => { int c = Oxv.CompareOrdinalUtf8(a.Name, b.Name); return c != 0 ? c : a.Seg.CompareTo(b.Seg); });

            bool refresh = policy.RefreshHints && live != null && live.LibraryVersion == document.LibraryVersion;
            var (codecId, epoch) = segments[0].CodecHeader;
            var codec = new OxvCodecSpec(codecId, (ushort)segments[0].Dims, segments[0].CodecParams.ToArray(), epoch.ToArray(), bytesPerVector,
                hasScales, segments[0].Format);
            var builder = new OxvSegmentBuilder(
                new OxvSegmentSpec(OxvPackageKind.Compacted, segments[0].IdentityDigest.ToArray(), 0, document.LibraryVersion,
                    document.LibraryReleaseTag), codec);
            builder.SetFormatVersion(segments[0].Format);
            var order = new List<(ushort Seg, uint Slot)>(liveSlots.Count);
            ulong pruned = 0, refreshed = 0;
            var liveLines = new List<(uint Ordinal, ulong Value)>();
            var records = new List<(OxvKey Key, VectorRecordRef R)>();
            int start = 0;
            while (start < books.Count)
            {
                cancel.ThrowIfCancellationRequested();
                string name = books[start].Name;
                int end = start;
                while (end < books.Count && books[end].Name == name) end++;
                BookOccurrences(set, name, records);
                start = end;
                if (refresh)
                {
                    var source = live!;
                    var resolved = new List<(OxvKey, VectorRecordRef)>();
                    liveLines.Clear();
                    bool hasKeys = source.BookKeys(name, liveLines);
                    var byKey = new Dictionary<ulong, List<uint>>();
                    if (hasKeys)
                        foreach (var (ordinal, value) in liveLines)
                            if (value != 0)
                            {
                                if (!byKey.TryGetValue(value, out var list)) byKey[value] = list = [];
                                list.Add(ordinal);
                            }
                    foreach (var (key, recordIn) in records)
                    {
                        var record = recordIn;
                        if (source.ResolveRecord(key, record, cancel) is { } verified)
                        {
                            if (verified.Count == 0) pruned++;
                            foreach (var f in verified)
                            {
                                var fresh = record.Anchor == null ? f with { Anchor = null } : f;
                                if (fresh.Hint != record.Hint) refreshed++;
                                resolved.Add((key, fresh));
                            }
                            continue;
                        }
                        ulong lookup = (record.Anchor ?? key).Lo; // ChunkKey::column_value: the first eight bytes, big-endian
                        if (byKey.TryGetValue(lookup, out var ordinals))
                        {
                            uint closest = ordinals[0];
                            foreach (uint o in ordinals)
                            {
                                uint d = o > record.Hint ? o - record.Hint : record.Hint - o, best = closest > record.Hint ? closest - record.Hint : record.Hint - closest;
                                if (d < best || (d == best && o < closest)) closest = o;
                            }
                            if (closest != record.Hint) { refreshed++; record = record with { Hint = closest }; }
                            resolved.Add((key, record));
                        }
                        else if (hasKeys && (record.Window == 0 || record.Window == Oxv.AliasWindow)) pruned++;
                        else resolved.Add((key, record));
                    }
                    records = resolved;
                }
                SortDedup(records);
                var primary = new List<(OxvKey, uint)>();
                var windows = new List<byte>();
                var extras = new List<(uint Hint, uint Slot)>();
                var occurrences = new List<OxvOccurrence>();
                var least = new Dictionary<OxvKey, byte>();
                foreach (var (key, record) in records)
                    least[key] = least.TryGetValue(key, out byte w) ? Math.Min(w, record.Window) : record.Window;
                var recorded = new HashSet<OxvKey>();
                var placed = new HashSet<OxvKey>();
                foreach (var (key, record) in records)
                {
                    if (record.Anchor is { } anchor) occurrences.Add(new OxvOccurrence(key, 0, record.Hint, anchor, record.Window));
                    if (!recorded.Add(key)) continue;
                    int position = FindLive(key);
                    if (position < 0) continue;
                    if (newSlot[position] == Unassigned)
                    {
                        newSlot[position] = (uint)order.Count;
                        var (_, seg, slot) = liveSlots[position];
                        order.Add((seg, slot));
                        primary.Add((key, record.Hint));
                        windows.Add(least[key]);
                    }
                    else
                    {
                        builder.MinimizeSlotWindow(newSlot[position], least[key]);
                        extras.Add((record.Hint, newSlot[position]));
                    }
                    placed.Add(key);
                }
                occurrences.RemoveAll(row => row.IsAlias && !placed.Contains(row.Key));
                builder.AddBookWindowedHashed(name, primary, windows, extras, [], BookSourceHash(segments, name));
                builder.AddOccurrences(name, occurrences);
            }
            newSlot = [];
            liveSlots = [];
            if (order.Count == 0) throw Fail(VectorInstallKind.Corrupt, $"{dir}: compacting would leave no record, which no set describes");

            // 4. The segment, vectors copied in the new slot order.
            string staging = Path.Combine(dir, StagingDir);
            Directory.CreateDirectory(staging);
            string partial = Path.Combine(staging, "compacted.oxv.partial");
            OxvWrittenSegment written;
            try
            {
                using var sink = builder.Write(partial);
                for (int index = 0; index < order.Count; index++)
                {
                    if (index % 4096 == 0) cancel.ThrowIfCancellationRequested();
                    var (seg, slot) = order[index];
                    var bytes = segments[seg].EncodedVector(slot, out float? scale);
                    sink.PushEncoded(bytes, scale);
                }
                written = sink.Finish();
            }
            catch (Exception e)
            {
                try { File.Delete(partial); } catch (Exception x) when (x is IOException or UnauthorizedAccessException) { }
                if (e is IOException io && IsDiskFull(io)) throw Fail(VectorInstallKind.NoSpace, $"writing {partial}: {e.Message}");
                throw;
            }

            // 5. Re-open it and compare a sample with its sources.
            using (var output = Oxv.Open(partial))
            {
                if (output.SlotCount != (uint)order.Count)
                    throw Fail(VectorInstallKind.Corrupt, "the compacted segment does not hold the slots it was given");
                ulong state = 0x9E37_79B9_7F4A_7C15UL ^ document.Generation;
                for (int n = 0; n < Math.Min(1000, order.Count); n++)
                {
                    state = unchecked(state * 6_364_136_223_846_793_005UL + 1_442_695_040_888_963_407UL);
                    int slot = (int)((state >> 33) % (ulong)order.Count);
                    var (seg, source) = order[slot];
                    var original = segments[seg];
                    var a = output.EncodedVector((uint)slot, out float? sa);
                    var b = original.EncodedVector(source, out float? sb);
                    if (!a.SequenceEqual(b) || !BitEqual(sa, sb) || !output.Key((uint)slot).Equals(original.Key(source)))
                        throw Fail(VectorInstallKind.Corrupt, $"slot {slot} of the compacted segment is not segment {seg}'s slot {source}");
                }
            }

            // 6. Publish it as a generation of its own; its id names its content.
            string id = Hex(written.SegmentId);
            string sha = Hex(written.Sha256);
            string file = $"segments/{id}.oxv";
            Directory.CreateDirectory(Path.Combine(dir, "segments"));
            string target = Path.Combine(dir, "segments", id + ".oxv");
            if (File.Exists(target))
            {
                string held = HashFile(target, CancellationToken.None);
                if (held != sha)
                    throw Fail(VectorInstallKind.Corrupt, $"segment {id} is served with SHA-256 {held}, and a compaction wrote other bytes under its name");
                File.Delete(partial);
            }
            else
            {
                Rename(partial, target);
                SyncDir(Path.Combine(dir, "segments"));
            }
            // files.rs place_segment: the verdict the new segment needs for the bytes it holds.
            SettleVerdict(dir, id, sha);
            var entry = new SetSegment
            {
                Id = id, File = file, Kind = "compacted", From = 0, To = document.LibraryVersion, Sha256 = sha, Size = written.Size,
                Slots = written.Counts.Slots, PackageDigest = null, Provenance = document.Segments[0].Provenance,
            };
            set.Dispose(); open = false; // Windows: the old segments' maps must close before the garbage goes
            var committed = Commit(dir, basePointer, document, entry);
            try { Directory.Delete(Path.Combine(dir, StagingDir)); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            return new VectorCompactionReport(true, reason, committed.Generation, bytesBefore, written.Size, slotsBefore, written.Counts.Slots, pruned,
                refreshed, (ulong)started.ElapsedMilliseconds);
        }
        catch (ArgumentException e)
        {
            // the writer's checks (Rust io::ErrorKind::InvalidInput, an I/O error there): internal
            throw Fail(VectorInstallKind.Internal, e.Message);
        }
        finally { if (open) set.Dispose(); }
    }

    private static bool BitEqual(float? a, float? b) =>
        a is { } x ? b is { } y && BitConverter.SingleToUInt32Bits(x) == BitConverter.SingleToUInt32Bits(y) : b is null;

    /// <summary>install.rs <c>NewGeneration::commit</c> for one compacted segment on its base.</summary>
    private static SetDocument Commit(string dir, Pointer basePointer, SetDocument old, SetSegment entry)
    {
        ulong generation = NextGeneration(dir);
        string genName = GenDir(generation);
        string genPath = Path.Combine(dir, genName);
        VectorInstall.CreateDirNew(genPath);
        SyncDir(dir);
        var words = new ulong[(entry.Slots + 63) / 64];
        var (bytes, crc, count) = EncodeDeleted(entry.Slots, words);
        string del = entry.Id + ".del";
        WriteAtomically(Path.Combine(genPath, del), bytes);
        entry.Del = new DerivedFile { File = del, Crc32 = crc, Count = count };
        var document = new SetDocument
        {
            Generation = generation, Identity = old.Identity, IdentityDigest = old.IdentityDigest, CodecParamsSha256 = old.CodecParamsSha256,
            LibraryVersion = old.LibraryVersion, LibraryReleaseTag = old.LibraryReleaseTag, Segments = [entry],
            Stats = new SetStats { Slots = entry.Slots, SlotsDead = count, Foreign = 0, ForeignUnresolved = 0, Bytes = entry.Size },
            CreatedAt = UtcTimestamp(),
        };
        byte[] setBytes = document.ToPrettyBytes();
        WriteAtomically(Path.Combine(genPath, "set.json"), setBytes);
        var pointer = new Pointer(generation, genName + "/set.json", Sha256Hex(setBytes));
        bool Usable(Pointer p) => ReadGeneration(dir, p) is { } older && FallsBackTo(document.Identity, older.Identity);
        var previous = ReadPointer(dir, "PREVIOUS");
        if (Usable(basePointer) && (previous.Error || previous.Value != basePointer))
            WriteAtomically(Path.Combine(dir, "PREVIOUS"), SerdeJson.ToVec(basePointer.ToJson()));
        WriteAtomically(Path.Combine(dir, "CURRENT"), SerdeJson.ToVec(pointer.ToJson()));
        // as install's commit: a PREVIOUS the new identity cannot fall back to goes
        if (ReadPointer(dir, "PREVIOUS").Value is { } p && !Usable(p))
        {
            try { File.Delete(Path.Combine(dir, "PREVIOUS")); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            try { SyncDir(dir); } catch (IOException) { }
        }
        CollectGarbage(dir);
        return document;
    }

    /// <summary>segment_set/space.rs: the free space of a directory's filesystem (to the caller), when known.</summary>
    internal static class Space
    {
        [DllImport("kernel32", EntryPoint = "GetDiskFreeSpaceExW", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetDiskFreeSpaceEx(string directory, out ulong freeToCaller, out ulong total, out ulong free);

        public static ulong? Available(string path)
        {
            if (OperatingSystem.IsWindows())
                return GetDiskFreeSpaceEx(path, out ulong freeToCaller, out _, out _) ? freeToCaller : null;
            try { return (ulong)new DriveInfo(Path.GetFullPath(path)).AvailableFreeSpace; }
            catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException) { return null; }
        }
    }
}
