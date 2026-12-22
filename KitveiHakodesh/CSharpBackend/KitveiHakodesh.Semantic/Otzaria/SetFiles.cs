using System.Buffers.Binary;
using System.IO.Hashing;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace KitveiHakodesh.Semantic.Otzaria;

/// <summary>Why an install, compaction or verification refused (install.rs <c>Kind</c>, Otzaria's error classes).</summary>
public enum VectorInstallKind { Corrupt, Incompatible, NotPublished, Busy, NoSpace, Invalid, Internal, Missing }

/// <summary>install.rs <c>fail</c>: <c>vector install [&lt;kind&gt;]: ...</c>.</summary>
public sealed class VectorInstallException(VectorInstallKind kind, string message)
    : Exception($"vector install [{SetFiles.Tag(kind)}]: {message}")
{
    public VectorInstallKind Kind { get; } = kind;
}

/// <summary>
/// The vector set's files as install.rs (Otzaria's sidecar files.rs / mod.rs) keeps them: pointers, generation
/// documents, derived files, verdicts, the lock, atomic writes, recovery and garbage. Shared by install, compact,
/// scrub and retire.
/// </summary>
internal static unsafe class SetFiles
{
    public const string SetFormat = "otzaria-vector-set";
    public const int BlockSize = 1 << 20;
    public const ushort SBlockCrcs = 0x007F;
    public const ushort SectionBlockSummed = 2;
    private static readonly byte[] DelMagic = "OXVDEL1\n"u8.ToArray();
    private static readonly byte[] LinksMagic = "OXVLNK1\n"u8.ToArray();

    public static string Tag(VectorInstallKind k) => k switch
    {
        VectorInstallKind.Corrupt => "corrupt",
        VectorInstallKind.Incompatible => "incompatible",
        VectorInstallKind.NotPublished => "not_published",
        VectorInstallKind.Busy => "busy",
        VectorInstallKind.NoSpace => "no_space",
        VectorInstallKind.Invalid => "invalid",
        VectorInstallKind.Internal => "internal",
        _ => "missing",
    };

    public static VectorInstallException Fail(VectorInstallKind k, string msg) => new(k, msg);

    /// <summary>install.rs <c>error_kind</c>: null for a cancel.</summary>
    public static VectorInstallKind? ErrorKind(Exception e) => e switch
    {
        OperationCanceledException => null,
        VectorInstallException v => v.Kind,
        IOException io when IsDiskFull(io) => VectorInstallKind.NoSpace,
        IOException or UnauthorizedAccessException => VectorInstallKind.Internal,
        ArgumentException => VectorInstallKind.Invalid,
        _ => VectorInstallKind.Corrupt, // a segment that does not open as one
    };

    /// <summary>Rust's <c>io::ErrorKind::StorageFull</c>: Windows ERROR_DISK_FULL / ERROR_HANDLE_DISK_FULL (HRESULT
    /// 0x8007xxxx), Unix ENOSPC (.NET puts the errno itself in HResult). A quota (EDQUOT) is Rust's QuotaExceeded,
    /// not StorageFull, so not here either.</summary>
    public static bool IsDiskFull(IOException e) => OperatingSystem.IsWindows()
        ? (e.HResult & 0xFFFF0000) == 0x80070000 && (e.HResult & 0xFFFF) is 0x70 or 0x27
        : e.HResult == 28;

    /// <summary>Rust's <c>io::ErrorKind::QuotaExceeded</c>: Windows ERROR_DISK_QUOTA_EXCEEDED, Unix EDQUOT (Linux 122,
    /// macOS 69). Only the expansion counts it as <c>no_space</c>, as install.rs <c>expand_segment</c> does.</summary>
    public static bool IsQuotaExceeded(IOException e) => OperatingSystem.IsWindows()
        ? (e.HResult & 0xFFFF0000) == 0x80070000 && (e.HResult & 0xFFFF) == 0x50F
        : e.HResult == (OperatingSystem.IsMacOS() ? 69 : 122);

    public static string Hex(ReadOnlySpan<byte> b) => Convert.ToHexStringLower(b);
    public static string Sha256Hex(ReadOnlySpan<byte> b) => Convert.ToHexStringLower(SHA256.HashData(b));

    /// <summary>Opened as Rust's std opens files: every share mode, so others may read, write, rename and delete.</summary>
    public static FileStream Open(string path, FileMode mode, FileAccess access) =>
        new(path, mode, access, FileShare.ReadWrite | FileShare.Delete, 1, FileOptions.None);

    /// <summary>std::fs::read: the whole file, opened with every share mode (File.ReadAllBytes shares Read only, which on
    /// Windows makes an install's rename over CURRENT / PREVIOUS / set.json fail while a reader has it open).</summary>
    public static byte[] ReadAll(string path)
    {
        using var file = Open(path, FileMode.Open, FileAccess.Read);
        long length = file.Length;
        if (length > Array.MaxLength) throw new IOException($"{path}: too large to read whole");
        var bytes = new byte[length];
        file.ReadExactly(bytes);
        return bytes;
    }

    public static string HashFile(string path, CancellationToken cancel)
    {
        using var file = Open(path, FileMode.Open, FileAccess.Read);
        using var hasher = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buf = new byte[1 << 20];
        while (true)
        {
            cancel.ThrowIfCancellationRequested();
            int n = file.Read(buf);
            if (n == 0) break;
            hasher.AppendData(buf, 0, n);
        }
        return Hex(hasher.GetHashAndReset());
    }

    public static void CopyChecked(string from, string to, CancellationToken cancel)
    {
        using var input = Open(from, FileMode.Open, FileAccess.Read);
        using var output = Open(to, FileMode.Create, FileAccess.Write);
        var buf = new byte[1 << 20];
        while (true)
        {
            cancel.ThrowIfCancellationRequested();
            int n = input.Read(buf);
            if (n == 0) break;
            output.Write(buf, 0, n);
        }
        output.Flush(true);
    }

    // ---- segment blocks ----

    /// <summary>reader.rs <c>verify_blocks</c> (with the bytes of the block-summed sections).</summary>
    public static (ulong Blocks, ulong Bytes) VerifyBlocks(Oxv segment, CancellationToken cancel) =>
        VerifyBlocks(segment.Base, segment.Size, cancel);

    public static (ulong Blocks, ulong Bytes) VerifyBlocks(byte* p, long size, CancellationToken cancel)
    {
        var b = new ReadOnlySpan<byte>(p, (int)Math.Min(size, 4096));
        int sections = (int)Oxv.U32(b, 28);
        var summed = new List<(ushort Kind, long Off, long Len)>();
        (long Off, long Len, ulong Count)? crcs = null;
        for (int i = 0; i < sections; i++)
        {
            int at = 224 + i * 40;
            ushort kind = Oxv.U16(b, at), flags = Oxv.U16(b, at + 2);
            long off = (long)Oxv.U64(b, at + 8), len = (long)Oxv.U64(b, at + 16);
            ulong count = Oxv.U64(b, at + 24);
            if (kind == SBlockCrcs) crcs = (off, len, count);
            else if ((flags & SectionBlockSummed) != 0) summed.Add((kind, off, len));
        }
        ulong blocks = 0, summedBytes = 0;
        foreach (var s in summed) { blocks += (ulong)((s.Len + BlockSize - 1) / BlockSize); summedBytes += (ulong)s.Len; }
        if (crcs is not { } c) throw Fail(VectorInstallKind.Corrupt, "the segment has no BLOCK_CRCS section");
        if (c.Count != blocks || (ulong)c.Len != blocks * 4)
            throw Fail(VectorInstallKind.Corrupt, $"it carries {c.Count} block CRC(s) for {blocks} block(s)");
        int index = 0;
        foreach (var (kind, off, len) in summed)
        {
            int n = 0;
            for (long at = off; at < off + len; at += BlockSize, n++)
            {
                cancel.ThrowIfCancellationRequested();
                int take = (int)Math.Min(BlockSize, off + len - at);
                uint actual = Crc32.HashToUInt32(new ReadOnlySpan<byte>(p + at, take));
                uint expected = BinaryPrimitives.ReadUInt32LittleEndian(new ReadOnlySpan<byte>(p + c.Off + index * 4L, 4));
                if (actual != expected)
                    throw Fail(VectorInstallKind.Corrupt,
                        $"block {n} of section {"0x" + kind.ToString("x4")} hashes to CRC {actual:x8}, and the segment declares {expected:x8}");
                index++;
            }
        }
        return (blocks, summedBytes);
    }

    /// <summary>SHA-256 of mapped bytes (a segment may pass 2 GiB).</summary>
    public static string Sha256Hex(byte* p, long len)
    {
        using var h = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        for (long at = 0; at < len; at += 1 << 30) h.AppendData(new ReadOnlySpan<byte>(p + at, (int)Math.Min(1 << 30, len - at)));
        return Hex(h.GetHashAndReset());
    }

    public static string Sha256Hex(Oxv segment) => Sha256Hex(segment.Base, segment.Size);

    // ---- derived files ----

    /// <summary>files.rs <c>Deleted::encode</c>: (bytes, crc, dead).</summary>
    public static (byte[] Bytes, uint Crc, ulong Dead) EncodeDeleted(ulong slots, ulong[] words)
    {
        ulong dead = 0;
        foreach (ulong w in words) dead += (ulong)System.Numerics.BitOperations.PopCount(w);
        var bytes = new byte[8 + 16 + words.Length * 8 + 4];
        DelMagic.CopyTo(bytes, 0);
        BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(8), slots);
        BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(16), dead);
        for (int i = 0; i < words.Length; i++) BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(24 + i * 8), words[i]);
        uint crc = Crc32.HashToUInt32(bytes.AsSpan(0, bytes.Length - 4));
        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(bytes.Length - 4), crc);
        return (bytes, crc, dead);
    }

    /// <summary>files.rs <c>encode_links</c>: (bytes, crc, unresolved).</summary>
    public static (byte[] Bytes, uint Crc, ulong Unresolved) EncodeLinks(OxvLink[] links)
    {
        var bytes = new byte[8 + 8 + links.Length * 8 + 4];
        LinksMagic.CopyTo(bytes, 0);
        BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(8), (ulong)links.Length);
        ulong unresolved = 0;
        for (int i = 0; i < links.Length; i++)
        {
            var at = bytes.AsSpan(16 + i * 8);
            BinaryPrimitives.WriteUInt16LittleEndian(at, links[i].Seg);
            BinaryPrimitives.WriteUInt16LittleEndian(at[2..], links[i].Flags);
            BinaryPrimitives.WriteUInt32LittleEndian(at[4..], links[i].Slot);
            if ((links[i].Flags & OxvLink.Unresolved) != 0) unresolved++;
        }
        uint crc = Crc32.HashToUInt32(bytes.AsSpan(0, bytes.Length - 4));
        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(bytes.Length - 4), crc);
        return (bytes, crc, unresolved);
    }

    // ---- documents ----

    internal sealed record Pointer(ulong Generation, string Set, string SetSha256)
    {
        public JValue ToJson() => SerdeJson.Struct().F("generation", Generation).F("set", Set).F("set_sha256", SetSha256);
    }

    internal sealed class DerivedFile
    {
        public string File = "";
        public uint Crc32;
        public ulong Count;
        public JValue ToJson() => SerdeJson.Struct().F("file", File).F("crc32", Crc32).F("count", Count);
        public static DerivedFile Read(JValue? v)
        {
            var o = SerdeJson.Obj(v, "DerivedFile");
            return new DerivedFile { File = SerdeJson.Str(o, "file"), Crc32 = SerdeJson.U32(o, "crc32"), Count = SerdeJson.U64(o, "count") };
        }
    }

    internal sealed class SetSegment
    {
        public string Id = "", File = "", Kind = "", Sha256 = "";
        public uint From, To;
        public ulong Size, Slots;
        public string? PackageDigest;
        public JValue Provenance = JValue.Null;
        public DerivedFile Del = new();
        public DerivedFile? Links;

        public SetSegment Clone() => new()
        {
            Id = Id, File = File, Kind = Kind, Sha256 = Sha256, From = From, To = To, Size = Size, Slots = Slots,
            PackageDigest = PackageDigest, Provenance = Provenance,
            Del = new DerivedFile { File = Del.File, Crc32 = Del.Crc32, Count = Del.Count },
            Links = Links == null ? null : new DerivedFile { File = Links.File, Crc32 = Links.Crc32, Count = Links.Count },
        };

        public JValue ToJson()
        {
            var s = SerdeJson.Struct().F("id", Id).F("file", File).F("kind", Kind).F("from", From).F("to", To).F("sha256", Sha256)
                .F("size", Size).F("slots", Slots);
            if (PackageDigest != null) s.F("package_digest", PackageDigest);
            s.F("provenance", Provenance).F("del", Del.ToJson());
            if (Links != null) s.F("links", Links.ToJson());
            return s;
        }

        public static SetSegment Read(JValue v)
        {
            var o = SerdeJson.Obj(v, "SetSegment");
            var links = o.Field("links");
            return new SetSegment
            {
                Id = SerdeJson.Str(o, "id"), File = SerdeJson.Str(o, "file"), Kind = SerdeJson.Str(o, "kind"),
                From = SerdeJson.U32(o, "from"), To = SerdeJson.U32(o, "to"), Sha256 = SerdeJson.Str(o, "sha256"),
                Size = SerdeJson.U64(o, "size"), Slots = SerdeJson.U64(o, "slots"), PackageDigest = SerdeJson.OptStr(o, "package_digest"),
                Provenance = SerdeJson.Val(o, "provenance"), Del = DerivedFile.Read(o.Field("del") ?? throw new SerdeJsonException("missing field `del`")),
                Links = links is null or JNull ? null : DerivedFile.Read(links),
            };
        }
    }

    internal sealed class SetStats
    {
        public ulong Slots, SlotsDead, Foreign, ForeignUnresolved, Bytes;
        public JValue ToJson() => SerdeJson.Struct().F("slots", Slots).F("slots_dead", SlotsDead).F("foreign", Foreign)
            .F("foreign_unresolved", ForeignUnresolved).F("bytes", Bytes);
        public static SetStats Read(JValue? v)
        {
            var o = SerdeJson.Obj(v, "SetStats");
            return new SetStats
            {
                Slots = SerdeJson.U64(o, "slots"), SlotsDead = SerdeJson.U64(o, "slots_dead"), Foreign = SerdeJson.U64(o, "foreign"),
                ForeignUnresolved = SerdeJson.U64(o, "foreign_unresolved"), Bytes = SerdeJson.U64(o, "bytes"),
            };
        }
    }

    /// <summary>files.rs <c>SetDocument</c>, field for field.</summary>
    internal sealed class SetDocument
    {
        public string Format = SetFormat;
        public uint FormatVersion = 1;
        public ulong Generation;
        public JValue Identity = JValue.Null;
        public string IdentityDigest = "", CodecParamsSha256 = "", LibraryReleaseTag = "", CreatedAt = "";
        public uint LibraryVersion;
        public List<SetSegment> Segments = [];
        public SetStats Stats = new();

        public byte[] ToPrettyBytes()
        {
            var arr = new JArr(Segments.Select(s => s.ToJson()).ToList());
            var s = SerdeJson.Struct().F("format", Format).F("format_version", FormatVersion).F("generation", Generation)
                .F("identity", Identity).F("identity_digest", IdentityDigest).F("codec_params_sha256", CodecParamsSha256)
                .F("library_version", LibraryVersion).F("library_release_tag", LibraryReleaseTag).F("segments", arr)
                .F("stats", Stats.ToJson()).F("created_at", CreatedAt);
            return SerdeJson.ToVecPretty(s);
        }

        public static SetDocument Read(byte[] bytes)
        {
            var o = SerdeJson.Obj(SerdeJson.Parse(bytes), "SetDocument");
            var segs = o.Field("segments") as JArr ?? throw new SerdeJsonException("segments");
            return new SetDocument
            {
                Format = SerdeJson.Str(o, "format"), FormatVersion = SerdeJson.U32(o, "format_version"), Generation = SerdeJson.U64(o, "generation"),
                Identity = SerdeJson.ReqVal(o, "identity"), IdentityDigest = SerdeJson.Str(o, "identity_digest"),
                CodecParamsSha256 = SerdeJson.Str(o, "codec_params_sha256"), LibraryVersion = SerdeJson.U32(o, "library_version"),
                LibraryReleaseTag = SerdeJson.Str(o, "library_release_tag"), Segments = segs.Items.Select(SetSegment.Read).ToList(),
                Stats = SetStats.Read(o.Field("stats") ?? throw new SerdeJsonException("missing field `stats`")),
                CreatedAt = SerdeJson.Str(o, "created_at"),
            };
        }
    }

    /// <summary>Ok(null) = no such file; Error = there but unreadable or not a pointer.</summary>
    public readonly record struct PointerRead(Pointer? Value, bool Error)
    {
        public bool IsNone => !Error && Value == null;
    }

    public static PointerRead ReadPointer(string dir, string name)
    {
        byte[] b;
        try { b = ReadAll(Path.Combine(dir, name)); }
        catch (FileNotFoundException) { return new(null, false); }
        catch (DirectoryNotFoundException) { return new(null, false); }
        catch (Exception) { return new(null, true); }
        try
        {
            var o = SerdeJson.Obj(SerdeJson.Parse(b), "Pointer");
            return new(new Pointer(SerdeJson.U64(o, "generation"), SerdeJson.Str(o, "set"), SerdeJson.Str(o, "set_sha256")), false);
        }
        catch (SerdeJsonException) { return new(null, true); }
    }

    public static SetDocument? ReadGeneration(string dir, Pointer p)
    {
        byte[] bytes;
        try { bytes = ReadAll(Path.Combine(dir, p.Set)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) { return null; }
        if (Sha256Hex(bytes) != p.SetSha256.ToLowerInvariant()) return null;
        SetDocument d;
        try { d = SetDocument.Read(bytes); }
        catch (SerdeJsonException) { return null; }
        return d.Format == SetFormat && d.Generation == p.Generation ? d : null;
    }

    public static string GenDir(ulong generation) => $"gen-{generation:D6}";

    private static ulong? GenNumber(string name)
    {
        if (!name.StartsWith("gen-", StringComparison.Ordinal)) return null;
        string d = name[4..];
        if (d.Length == 0 || d.Any(c => c is < '0' or > '9')) return null;
        return ulong.TryParse(d, out ulong n) ? n : null;
    }

    private static IEnumerable<string> Names(string dir)
    {
        try { return Directory.EnumerateFileSystemEntries(dir).Select(p => Path.GetFileName(p)).ToList(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return []; }
    }

    /// <summary>files.rs <c>generations_on_disk</c>.</summary>
    public static List<SetDocument> GenerationsOnDisk(string dir)
    {
        var documents = new List<SetDocument>();
        foreach (var name in Names(dir))
        {
            if (GenNumber(name) is not { } generation) continue;
            byte[] bytes;
            try { bytes = ReadAll(Path.Combine(dir, name, "set.json")); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { continue; }
            try
            {
                var d = SetDocument.Read(bytes);
                if (d.Format == SetFormat && d.Generation == generation) documents.Add(d);
            }
            catch (SerdeJsonException) { }
        }
        return documents;
    }

    /// <summary>files.rs <c>next_generation</c>.</summary>
    public static ulong NextGeneration(string dir)
    {
        ulong highest = 0;
        foreach (var name in Directory.EnumerateFileSystemEntries(dir).Select(p => Path.GetFileName(p)))
            if (name.StartsWith("gen-", StringComparison.Ordinal) && name.Length > 4 && name[4..].All(c => c is >= '0' and <= '9'))
                highest = Math.Max(highest, ulong.TryParse(name[4..], out ulong n) ? n : 0);
        foreach (var name in new[] { "CURRENT", "PREVIOUS" })
            if (ReadPointer(dir, name).Value is { } p) highest = Math.Max(highest, p.Generation);
        if (highest == ulong.MaxValue) throw Fail(VectorInstallKind.Internal, "no generation number is left");
        return highest + 1;
    }

    // ---- verdicts ----

    public static string VerdictPath(string dir, string id) => Path.Combine(dir, "segments", id + ".corrupt");

    private static byte[] VerdictBytes(string sha256, string reason) =>
        SerdeJson.ToVecPretty(SerdeJson.Struct().F("sha256", sha256).F("reason", reason));

    /// <summary>files.rs <c>clear_verdict</c>.</summary>
    public static bool ClearVerdict(string dir, string id)
    {
        string path = VerdictPath(dir, id);
        if (!File.Exists(path)) return false;
        try { File.Delete(path); }
        catch (DirectoryNotFoundException) { return false; }
        SyncDir(Path.Combine(dir, "segments"));
        return true;
    }

    /// <summary>files.rs <c>settle_verdict</c>.</summary>
    public static void SettleVerdict(string dir, string id, string sha256)
    {
        (ulong Generation, string Named)? other = null;
        foreach (var d in GenerationsOnDisk(dir))
        {
            var s = d.Segments.FirstOrDefault(s => s.Id == id && s.Sha256 != sha256);
            if (s != null) { other = (d.Generation, s.Sha256); break; }
        }
        if (other is not { } o) { ClearVerdict(dir, id); return; }
        string reason = $"segment {id} holds {sha256} now, and generation {o.Generation} names {o.Named}, which is gone";
        WriteAtomically(VerdictPath(dir, id), VerdictBytes(sha256, reason));
    }

    /// <summary>files.rs <c>condemn</c>: whether the verdict stands.</summary>
    public static bool Condemn(string dir, string id, string sha256, string reason, CancellationToken cancel)
    {
        WriteAtomically(VerdictPath(dir, id), VerdictBytes(sha256, reason));
        string held;
        try { held = HashFile(Path.Combine(dir, "segments", id + ".oxv"), cancel); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or OperationCanceledException) { return true; }
        if (held != sha256) { SettleVerdict(dir, id, held); return false; }
        return true;
    }

    public static bool Condemned(string dir, string id, string sha256) => VectorSet.Condemned(dir, id, sha256);

    // ---- writes ----

    /// <summary>package.rs <c>sync_dir</c>: Unix only, as in the sidecar.</summary>
    public static void SyncDir(string path)
    {
        if (OperatingSystem.IsWindows()) return;
        int fd = UnixOpen(path, 0 /* O_RDONLY */);
        if (fd < 0) throw new IOException($"{path}: open failed ({Marshal.GetLastPInvokeError()})");
        try { if (UnixFsync(fd) != 0) throw new IOException($"{path}: fsync failed ({Marshal.GetLastPInvokeError()})"); }
        finally { UnixClose(fd); }
    }

    [DllImport("libc", EntryPoint = "open", SetLastError = true)]
    private static extern int UnixOpen([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
    [DllImport("libc", EntryPoint = "fsync", SetLastError = true)]
    private static extern int UnixFsync(int fd);
    [DllImport("libc", EntryPoint = "close")]
    private static extern int UnixClose(int fd);

    /// <summary>std::fs::rename: replaces <paramref name="to"/> if it exists. On Windows as Rust's std does it: POSIX rename
    /// semantics (SetFileInformationByHandle, FileRenameInfoEx, REPLACE_IF_EXISTS | POSIX_SEMANTICS), so a reader that has
    /// the old file open (every share mode) does not make the replace fail; MoveFileEx (File.Move) where the volume does
    /// not support it or the target is on another volume. Compact's publish replaces as files.rs does (fs::rename): the set
    /// lock keeps any other writer out.</summary>
    public static void Rename(string from, string to)
    {
        if (OperatingSystem.IsWindows() && RenamePosix(from, to)) return;
        File.Move(from, to, overwrite: true);
    }

    /// <summary>False: this volume cannot (FAT, older Windows), so the caller falls back to MoveFileEx.</summary>
    private static unsafe bool RenamePosix(string from, string to)
    {
        const uint Delete = 0x00010000, Synchronize = 0x00100000, ShareAll = 7, OpenExisting = 3;
        const uint OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
        const int FileRenameInfoEx = 22, ReplaceIfExists = 1, PosixSemantics = 2;
        const int ErrorInvalidFunction = 1, ErrorNotSameDevice = 17, ErrorNotSupported = 50, ErrorInvalidParameter = 87;
        using var handle = CreateFileW(Path.GetFullPath(from), Delete | Synchronize, ShareAll, IntPtr.Zero, OpenExisting,
            OpenReparsePoint | BackupSemantics, IntPtr.Zero);
        if (handle.IsInvalid) return false; // File.Move reports why
        string target = Path.GetFullPath(to);
        if (!target.StartsWith(@"\\", StringComparison.Ordinal)) target = @"\\?\" + target;
        else if (!target.StartsWith(@"\\?\", StringComparison.Ordinal)) target = @"\\?\UNC\" + target[2..];
        // FILE_RENAME_INFO: Flags (4, padded to a pointer) + RootDirectory (a pointer) + FileNameLength (4) + FileName
        int lengthAt = 2 * IntPtr.Size, nameAt = lengthAt + 4;
        int nameBytes = target.Length * 2, size = nameAt + nameBytes + 2;
        var buffer = new byte[Math.Max(size, nameAt + 4)];
        fixed (byte* b = buffer)
        {
            *(uint*)b = ReplaceIfExists | PosixSemantics;
            *(uint*)(b + lengthAt) = (uint)nameBytes;
            fixed (char* name = target) Buffer.MemoryCopy(name, b + nameAt, nameBytes, nameBytes);
            if (SetFileInformationByHandle(handle, FileRenameInfoEx, b, (uint)buffer.Length)) return true;
        }
        int err = Marshal.GetLastPInvokeError();
        // another volume (a junction): MoveFileEx copies, as File.Move did here before
        if (err is ErrorInvalidParameter or ErrorNotSupported or ErrorInvalidFunction or ErrorNotSameDevice) return false;
        throw Marshal.GetExceptionForHR(unchecked((int)0x80070000 | err))!;
    }

    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32", SetLastError = true)]
    private static extern unsafe bool SetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle, int infoClass,
        byte* info, uint size);

    /// <summary>files.rs <c>write_atomically</c>: a temporary file, flushed, renamed into place.</summary>
    public static void WriteAtomically(string path, byte[] bytes)
    {
        string tmp = Path.Combine(Path.GetDirectoryName(path)!, Path.GetFileName(path) + $".{Environment.ProcessId}.tmp");
        try
        {
            using (var f = Open(tmp, FileMode.Create, FileAccess.Write))
            {
                f.Write(bytes);
                f.Flush(true);
            }
            if (Directory.Exists(path)) Directory.Delete(path);
            Rename(tmp, path);
        }
        catch
        {
            try { File.Delete(tmp); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            throw;
        }
        if (Path.GetDirectoryName(path) is { Length: > 0 } parent) SyncDir(parent);
    }

    // ---- the lock ----

    /// <summary>files.rs <c>SetLock</c>: one install at a time, never waiting behind another.</summary>
    internal sealed class SetLock : IDisposable
    {
        private readonly FileStream _file;
        private SetLock(FileStream f) { _file = f; }

        public static SetLock Take(string dir)
        {
            Directory.CreateDirectory(dir);
            FileStream file;
            try { file = Open(Path.Combine(dir, ".lock"), FileMode.OpenOrCreate, FileAccess.Write); }
            catch (IOException e) when (!OperatingSystem.IsWindows() && (e.HResult & 0xFFFF) is 11 or 35)
            {
                // .NET's own advisory lock on Unix opens refused while another holds the file locked
                throw Fail(VectorInstallKind.Busy, "another install or compaction of this vector set is running");
            }
            if (TryLock(file)) return new SetLock(file);
            file.Dispose();
            throw Fail(VectorInstallKind.Busy, "another install or compaction of this vector set is running");
        }

        public void Dispose()
        {
            try { Unlock(_file); } catch (IOException) { }
            _file.Dispose();
        }
    }

    /// <summary>std's <c>File::try_lock</c>, so this lock and the Rust engine's / Otzaria's exclude each other. Windows:
    /// std takes LockFileEx exclusive over bytes 0..u64::MAX, FileStream.Lock(0, long.MaxValue) takes LockFileEx over
    /// 0..2^63-1: the ranges overlap, so either refuses the other. Unix: std takes flock(LOCK_EX | LOCK_NB), which does not
    /// see FileStream.Lock's fcntl record locks, so flock is called here too.</summary>
    public static bool TryLock(FileStream f)
    {
        if (!OperatingSystem.IsWindows())
        {
            if (UnixFlock((int)f.SafeFileHandle.DangerousGetHandle(), LockEx | LockNb) == 0) return true;
            int errno = Marshal.GetLastPInvokeError();
            if (errno is 11 or 35 /* EWOULDBLOCK: Linux, macOS */) return false;
            throw new IOException($"flock failed ({errno})", errno);
        }
        try { f.Lock(0, long.MaxValue); return true; }
        catch (IOException e) when ((e.HResult & 0xFFFF) is 33 /* ERROR_LOCK_VIOLATION */ or 32 /* ERROR_SHARING_VIOLATION */) { return false; }
    }

    public static void Unlock(FileStream f)
    {
        if (!OperatingSystem.IsWindows()) { UnixFlock((int)f.SafeFileHandle.DangerousGetHandle(), LockUn); return; }
        f.Unlock(0, long.MaxValue);
    }

    private const int LockEx = 2, LockNb = 4, LockUn = 8;
    [DllImport("libc", EntryPoint = "flock", SetLastError = true)]
    private static extern int UnixFlock(int fd, int operation);

    // ---- recovery and garbage ----

    /// <summary>mod.rs <c>recover</c>: staging/, temporary pointer files and the garbage go. Called with the lock held.</summary>
    public static void Recover(string dir)
    {
        string staging = Path.Combine(dir, "staging");
        if (Directory.Exists(staging)) Directory.Delete(staging, true);
        else if (File.Exists(staging)) throw new IOException($"{staging} is not a directory");
        foreach (var path in Directory.EnumerateFileSystemEntries(dir).ToList())
        {
            string name = Path.GetFileName(path);
            bool temporary = new[] { "CURRENT", "PREVIOUS" }.Any(p =>
                name.StartsWith(p, StringComparison.Ordinal) && name[p.Length..] is var rest && rest.StartsWith('.') && rest.EndsWith(".tmp", StringComparison.Ordinal));
            if (temporary) File.Delete(path);
        }
        CollectGarbage(dir);
    }

    /// <summary>mod.rs <c>collect_garbage</c>: generations and segment files neither pointer names.</summary>
    public static void CollectGarbage(string dir)
    {
        var pointers = new[] { ReadPointer(dir, "CURRENT"), ReadPointer(dir, "PREVIOUS") };
        if (pointers[0].IsNone && pointers[1].Value != null) return;
        var gens = new HashSet<string>(StringComparer.Ordinal);
        var segs = new HashSet<string>(StringComparer.Ordinal);
        foreach (var p in pointers)
        {
            if (p.Error) return;
            if (p.Value is not { } ptr) continue;
            var d = ReadGeneration(dir, ptr);
            if (d == null) return;
            gens.Add(GenDir(ptr.Generation));
            foreach (var s in d.Segments) segs.Add(s.Id);
        }
        List<string> entries;
        try { entries = Directory.EnumerateFileSystemEntries(dir).ToList(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return; }
        foreach (var path in entries)
        {
            string name = Path.GetFileName(path);
            if (name.StartsWith("gen-", StringComparison.Ordinal) && !gens.Contains(name))
            {
                // Rust's fs::remove_dir_all: a directory goes (a link as a link), a plain file there stays
                try
                {
                    var info = new FileInfo(path);
                    if (info.LinkTarget != null) { if (info.Attributes.HasFlag(FileAttributes.Directory)) Directory.Delete(path); else File.Delete(path); }
                    else if (Directory.Exists(path)) Directory.Delete(path, true);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
        }
        try { entries = Directory.EnumerateFileSystemEntries(Path.Combine(dir, "segments")).ToList(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return; }
        foreach (var path in entries)
        {
            string name = Path.GetFileName(path);
            if (!segs.Contains(name.Split('.')[0]))
            {
                // Rust's fs::remove_file: a directory there stays
                try { File.Delete(path); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
        }
    }

    // ---- identity ----

    /// <summary>install.rs <c>falls_back_to</c>.</summary>
    public static bool FallsBackTo(JValue newer, JValue older)
    {
        static List<JValue> Pk(JValue v) => (v.Pointer("/model/query_packages") as JArr)?.Items ?? [];
        var np = Pk(newer);
        var op = Pk(older);
        bool shares = np.Any(a => op.Any(b => Equals(a.Get("checksum"), b.Get("checksum"))));
        bool passage = newer.Pointer("/model/query_max_tokens") is null or JNull
            || np.Any(a => a.Get("quantization")?.AsStr == "fp32" && op.Any(b => b.Equals(a)));
        static JValue Strip(JValue v)
        {
            if (v is not JObj o) return v;
            var s = o.Without("store");
            if (s.Get("model") is JObj m) s = s.With("model", m.Without("query_packages"));
            return s;
        }
        return shares && passage && Strip(newer).Equals(Strip(older));
    }

    /// <summary>package.rs <c>utc_timestamp</c>: <c>YYYY-MM-DDTHH:MM:SSZ</c>.</summary>
    public static string UtcTimestamp() =>
        DateTimeOffset.FromUnixTimeSeconds(Math.Max(0, DateTimeOffset.UtcNow.ToUnixTimeSeconds())).UtcDateTime
            .ToString("yyyy'-'MM'-'dd'T'HH':'mm':'ss'Z'", System.Globalization.CultureInfo.InvariantCulture);

    // ---- compaction policy ----

    public const int CompactMaxSegments = 4;
    public const double CompactMaxDeltaRatio = 0.20, CompactMaxDeadRatio = 0.05;

    /// <summary>install.rs <c>compaction_wanted</c>.</summary>
    public static bool CompactionWanted(IReadOnlyList<ulong> sizes, ulong slots, ulong dead)
    {
        if (sizes.Count > CompactMaxSegments) return true;
        ulong b = sizes.Count > 0 ? sizes[0] : 0;
        ulong deltas = 0;
        for (int i = 1; i < sizes.Count; i++) deltas += sizes[i];
        if (b > 0 && deltas > CompactMaxDeltaRatio * b) return true;
        return slots > 0 && dead > CompactMaxDeadRatio * slots;
    }

    public static bool NeedsCompaction(SetDocument d) =>
        CompactionWanted(d.Segments.Select(s => s.Size).ToList(), d.Stats.Slots, d.Stats.SlotsDead);

    public static void ReadExact(Stream s, Span<byte> into)
    {
        s.ReadExactly(into);
    }

    public static string Utf8(ReadOnlySpan<byte> b) => Encoding.UTF8.GetString(b);
}
