using System.Diagnostics;
using static KitveiHakodesh.Semantic.Otzaria.SetFiles;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>The sidecar's <c>ScrubReport</c> (scrub.rs).</summary>
public sealed record VectorScrubReport(ulong Generation, uint Segments, ulong BytesChecked, ulong ElapsedMs, bool Superseded);

/// <summary>Otzaria's <c>SemanticGenerationRetireReport</c> (retire.rs).</summary>
public sealed record VectorRetireReport(ulong Generation, bool Retired, ulong? RetiredGeneration, ulong BytesFreed);

/// <summary>One segment of <see cref="VectorDirInfo"/> (Otzaria <c>SemanticSegmentInfo</c>, coverage.rs <c>DirSegmentInfo</c>).</summary>
public sealed record VectorDirSegmentInfo(string Id, string Kind, uint FromLibraryVersion, uint ToLibraryVersion, ulong Slots, ulong SlotsDead,
    ulong ForeignUnresolved, ulong Size);

/// <summary>Otzaria's <c>SemanticVectorsInfo</c> (coverage.rs <c>VectorsDirInfo</c>): what the set's small files say,
/// nothing opened. Present false = nothing installed, every other field empty.</summary>
public sealed record VectorDirInfo(bool Present, string IdentityDigest, string ModelFamilyId, uint LibraryVersion, string LibraryReleaseTag,
    ulong Generation, IReadOnlyList<VectorDirSegmentInfo> Segments, ulong SlotsLive, ulong SlotsDead, ulong BytesOnDisk, bool NeedsCompaction,
    bool RecoveredFromPrevious, ulong ChunkingIdentity, string SetKey)
{
    public static readonly VectorDirInfo None = new(false, "", "", 0, "", 0, [], 0, 0, 0, false, false, 0, "");
}

/// <summary>
/// A vector set verified, described and its fallback given up, on demand: ports of the engine's seforim-vectors
/// scrub.rs (<c>verifySemanticVectors</c>), install.rs <c>dir_info</c> / <c>generation_set_key</c>
/// (<c>SemanticVectorsInfo</c>) and retire.rs (<c>retirePreviousSemanticGeneration</c> /
/// <c>retirePreviousOpenedSemanticGeneration</c>), otzaria_search_engine 7.6.1 and the sidecar's segment_set.
/// </summary>
public static class VectorVerify
{
    /// <summary>Otzaria's <c>SET_LOCK_WAIT</c>: how long a retire waits for an install or compaction.</summary>
    private static readonly TimeSpan SetLockWait = TimeSpan.FromSeconds(1);

    private static VectorInstallException V1Artifact(string dir) =>
        Fail(VectorInstallKind.Incompatible, $"{dir} holds a version-1 artifact, which this build does not read");

    private static VectorInstallException NothingInstalled(string dir) =>
        Fail(VectorInstallKind.Missing, $"no semantic vectors are installed at {dir}");

    // ---- scrub ----

    /// <summary>segment_set::scrub: every block of every segment of the generation the set opens, checked against its
    /// CRC. A segment that fails is condemned (<c>segments/&lt;id&gt;.corrupt</c> naming the SHA-256 of the bytes that
    /// failed) and the verification fails <c>corrupt</c>; when those bytes are no longer the file's (an install replaced
    /// it meanwhile) nothing is condemned and the report says <c>Superseded</c>. <c>missing</c> when nothing is installed;
    /// a cancel records nothing.</summary>
    public static VectorScrubReport Scrub(string dir, CancellationToken cancel = default)
    {
        var started = Stopwatch.StartNew();
        if (!Directory.Exists(dir) || (ReadPointer(dir, "CURRENT").IsNone && ReadPointer(dir, "PREVIOUS").IsNone))
        {
            if (File.Exists(Path.Combine(dir, "manifest.json"))) throw V1Artifact(dir);
            throw NothingInstalled(dir);
        }
        // A set that does not open (a file it names gone or unreadable included) is damage.
        VectorSet set;
        try { set = VectorSet.Open(dir); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { throw Fail(VectorInstallKind.Corrupt, $"{dir}: {e.Message}"); }
        using (set)
        {
            if (set.Entries.Count == 0) throw Fail(VectorInstallKind.Incompatible, $"{dir} is a single segment, not a vector set");
            var segments = set.Segments;
            ulong bytesChecked = 0;
            VectorScrubReport Report(bool superseded) =>
                new(set.Generation, (uint)segments.Length, bytesChecked, (ulong)started.ElapsedMilliseconds, superseded);
            // The ids the open read: no second read of the pointers.
            for (int i = 0; i < segments.Length; i++)
            {
                string id = set.Entries[i].Id;
                try { bytesChecked += VerifyBlocks(segments[i], cancel).Bytes; }
                catch (VectorInstallException e)
                {
                    // The bytes that failed are the ones mapped, whatever the path holds now.
                    string failed = Sha256Hex(segments[i]);
                    if (!Condemn(dir, id, failed, e.Message, cancel)) return Report(true);
                    throw Fail(VectorInstallKind.Corrupt, $"segment {id} was found damaged and is condemned: {e.Message}");
                }
            }
            return Report(false);
        }
    }

    // ---- info ----

    /// <summary>segment_set::info's <c>usable</c> + <c>refuse_a_v1_artifact</c>: the readable, uncondemned generation
    /// (CURRENT's, else PREVIOUS's) and whether it is PREVIOUS's; null when nothing is installed.</summary>
    private static (SetDocument Doc, bool Recovered)? ReadableGeneration(string dir)
    {
        var current = ReadPointer(dir, "CURRENT");
        var previous = ReadPointer(dir, "PREVIOUS");
        if (current.IsNone && previous.IsNone)
        {
            if (File.Exists(Path.Combine(dir, "manifest.json"))) throw V1Artifact(dir);
            return null;
        }
        SetDocument? Usable(PointerRead p)
        {
            if (p.Value is not { } ptr) return null;
            var d = ReadGeneration(dir, ptr);
            return d != null && !d.Segments.Any(s => Condemned(dir, s.Id, s.Sha256)) ? d : null;
        }
        if (Usable(current) is { } c) return (c, false);
        if (Usable(previous) is { } pv) return (pv, true);
        throw Fail(VectorInstallKind.Corrupt, $"{dir}: neither CURRENT nor PREVIOUS names a generation that can be read");
    }

    /// <summary>coverage.rs <c>dir_info</c>: segment_set::info + <c>info_of</c> from set.json alone.</summary>
    public static VectorDirInfo DirInfo(string dir)
    {
        if (ReadableGeneration(dir) is not var (d, recovered)) return VectorDirInfo.None;
        var segments = d.Segments.Select(s => new VectorDirSegmentInfo(s.Id, s.Kind, s.From, s.To, s.Slots, s.Del.Count, s.Links?.Count ?? 0, s.Size))
            .ToList();
        ulong slots = 0, dead = 0, bytes = 0;
        foreach (var s in segments) { slots += s.Slots; dead += s.SlotsDead; bytes += s.Size; }
        var sizes = segments.Select(s => s.Size).ToList();
        string family = d.Identity.Pointer("/model/family_id")?.AsStr ?? "";
        ulong chunking = d.Identity.Pointer("/model/chunking_identity") is JNum { Kind: JNum.K.Pos } n ? n.Pos : 0;
        return new VectorDirInfo(true, d.IdentityDigest, family, d.LibraryVersion, d.LibraryReleaseTag, d.Generation, segments,
            slots > dead ? slots - dead : 0, dead, bytes, CompactionWanted(sizes, slots, dead), recovered, chunking, SetKeyOf(d));
    }

    /// <summary>Otzaria's <c>SemanticCoveredBooks::set_key</c> of the generation a reader opened: the identity digest,
    /// then <c>:&lt;sha256&gt;/&lt;dead slots&gt;</c> per segment. Null when no pointer names it any more, or its set.json
    /// does not read.</summary>
    public static string? GenerationSetKey(string dir, ulong generation)
    {
        foreach (var name in new[] { "CURRENT", "PREVIOUS" })
            if (ReadPointer(dir, name).Value is { } p && p.Generation == generation && ReadGeneration(dir, p) is { } d) return SetKeyOf(d);
        return null;
    }

    private static string SetKeyOf(SetDocument d) =>
        d.IdentityDigest + string.Concat(d.Segments.Select(s => $":{s.Sha256}/{s.Del.Count}"));

    // ---- retire ----

    /// <summary>segment_set::retire_previous: gives up PREVIOUS once CURRENT opened and every block of its segments
    /// verified, then collects the garbage. A refusal changes nothing: <c>missing</c>, <c>corrupt</c> (the live
    /// generation does not open or fails: the fallback is kept), <c>busy</c> (after waiting a second), or a cancel.</summary>
    public static VectorRetireReport RetirePrevious(string dir, CancellationToken cancel = default) => Retire(dir, null, cancel);

    /// <summary>segment_set::retire_previous_for_open_generation: as <see cref="RetirePrevious"/>, only when CURRENT is
    /// opened (the generation a session serves); another CURRENT leaves the fallback and reports Retired false.</summary>
    public static VectorRetireReport RetirePreviousForOpenGeneration(string dir, ulong opened, CancellationToken cancel = default) =>
        Retire(dir, opened, cancel);

    /// <summary>The lock, waited for up to <see cref="SetLockWait"/> (Otzaria's <c>waiting_for_set_lock</c>).</summary>
    private static SetLock TakeLock(string dir, CancellationToken cancel)
    {
        var started = Stopwatch.StartNew();
        while (true)
        {
            try { return SetLock.Take(dir); }
            catch (VectorInstallException e) when (e.Kind == VectorInstallKind.Busy && started.Elapsed < SetLockWait)
            {
                cancel.ThrowIfCancellationRequested();
                Thread.Sleep(25);
            }
        }
    }

    /// <summary>Bytes of every generation directory and segment file of the set.</summary>
    private static ulong Footprint(string dir)
    {
        static ulong Tree(string path)
        {
            ulong sum = 0;
            IEnumerable<FileSystemInfo> entries;
            try { entries = new DirectoryInfo(path).EnumerateFileSystemInfos().ToList(); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return 0; }
            foreach (var e in entries)
            {
                try
                {
                    if (e.Attributes.HasFlag(FileAttributes.Directory) && e.LinkTarget == null) sum += Tree(e.FullName);
                    else if (e is FileInfo f) sum += (ulong)f.Length;
                }
                catch (Exception x) when (x is IOException or UnauthorizedAccessException) { }
            }
            return sum;
        }
        ulong gens = 0;
        try
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(dir).ToList())
                if (Path.GetFileName(path).StartsWith("gen-", StringComparison.Ordinal)) gens += Tree(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return gens + Tree(Path.Combine(dir, "segments"));
    }

    private static VectorRetireReport Retire(string dir, ulong? opened, CancellationToken cancel)
    {
        if (!Directory.Exists(dir)) throw NothingInstalled(dir);
        using var setLock = TakeLock(dir, cancel);
        var current = ReadPointer(dir, "CURRENT");
        var previous = ReadPointer(dir, "PREVIOUS");
        if (current.IsNone && previous.IsNone)
        {
            if (File.Exists(Path.Combine(dir, "manifest.json"))) throw V1Artifact(dir);
            throw NothingInstalled(dir);
        }
        VectorInstallException LiveFails(string why) =>
            Fail(VectorInstallKind.Corrupt, $"the live generation does not open ({why}); the one before it is kept");
        if (current.Error) throw LiveFails("CURRENT does not read");
        var pointer = current.Value ?? throw LiveFails("there is no CURRENT");
        VectorRetireReport Unchanged(ulong? retiredGeneration) => new(pointer.Generation, false, retiredGeneration, 0);
        // Not the generation the session serves: nothing to verify, nothing changes.
        if (opened is { } g && g != pointer.Generation) return Unchanged(null);
        var document = ReadGeneration(dir, pointer) ?? throw LiveFails($"its set.json, gen {pointer.Generation}, does not read");
        if (document.Segments.FirstOrDefault(s => Condemned(dir, s.Id, s.Sha256)) is { } bad) throw LiveFails($"segment {bad.Id} was found damaged");
        VectorSet set;
        try { set = VectorSet.Open(dir); }
        catch (Exception e) when (e is not OperationCanceledException) { throw LiveFails(e.Message); }
        using (set)
        {
            if (set.Generation != pointer.Generation || set.Recovered)
                throw LiveFails($"generation {set.Generation} opened instead of {pointer.Generation}");
            foreach (var segment in set.Segments)
            {
                try { VerifyBlocks(segment, cancel); }
                catch (VectorInstallException e) { throw LiveFails(e.Message); }
            }
        }
        if (previous.IsNone) return Unchanged(null);
        ulong? retiredGeneration = previous.Value?.Generation; // null when PREVIOUS did not read
        cancel.ThrowIfCancellationRequested();
        ulong before = Footprint(dir);
        File.Delete(Path.Combine(dir, "PREVIOUS"));
        SyncDir(dir);
        CollectGarbage(dir);
        ulong after = Footprint(dir);
        return new VectorRetireReport(pointer.Generation, true, retiredGeneration, before > after ? before - after : 0);
    }
}
