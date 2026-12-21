using System.Buffers.Binary;
using System.Text;

namespace KitveiHakodesh.Semantic.ChunkKeys;

/// <summary>The library the store is built from, read one book at a time (the caller reads seforim.db).</summary>
public interface IChunkKeyLibrary
{
    /// <summary>Every book to key (small metadata: ids only).</summary>
    IReadOnlyList<long> BookIds();

    /// <summary>One book's rows in <c>lineIndex, id</c> order with their notes; empty for a book without lines.</summary>
    IReadOnlyList<ChunkKeyRow> RowsOfBook(long bookId);
}

/// <summary>One book's keys as stored: per row its line id and its keys (one per newline piece).</summary>
public sealed class ChunkKeyBook
{
    internal ChunkKeyBook(long bookId, int firstRow, long[] lineIds, int[] keyOffsets, ulong[] keys)
    {
        BookId = bookId;
        FirstRow = firstRow;
        LineIds = lineIds;
        KeyOffsets = keyOffsets;
        Keys = keys;
    }

    public long BookId { get; }
    /// <summary>The book row of <c>LineIds[0]</c> (0 for a whole book).</summary>
    public int FirstRow { get; }
    /// <summary>Each row's line id, in <c>lineIndex, id</c> order.</summary>
    public long[] LineIds { get; }
    /// <summary>Row <c>i</c>'s keys are <c>Keys[KeyOffsets[i] .. KeyOffsets[i + 1]]</c> (offsets relative to this read).</summary>
    public int[] KeyOffsets { get; }
    public ulong[] Keys { get; }
    public int RowCount => LineIds.Length;
    public ReadOnlySpan<ulong> KeysOfRow(int i) => Keys.AsSpan(KeyOffsets[i], KeyOffsets[i + 1] - KeyOffsets[i]);
}

/// <summary>Progress of a store build.</summary>
public readonly record struct ChunkKeyBuildProgress(int BooksDone, int BooksTotal, long Rows);

/// <summary>
/// Otzaria's chunk keys of a whole library (<see cref="OtzariaChunker"/>), in one file of the semantic data
/// folder (path given by the caller), owned by the semantic search: never part of the full-text index. Built
/// book by book (<see cref="Build"/>: crash-safe, cancellable, with progress), read lazily: the directory of
/// books (ids and offsets) on open, then only the rows a search asks for, by seek.
/// <para>Format (little-endian): header <c>"KHCK"</c>, u32 version, u64 recipe identity, u32 identity length,
/// library identity (UTF-8), u32 book count, u64 directory offset; per book a block: i64 line ids (rows),
/// u32 key offsets (rows + 1, from the block's first key), u64 keys; at the end the directory sorted by book id:
/// (i64 book id, i64 block offset, i32 rows, i32 keys).</para>
/// </summary>
public sealed class ChunkKeyStore : IDisposable
{
    private const uint Magic = 0x4B43484B; // "KHCK"
    private const uint Version = 1;
    private const int DirEntry = 24;

    private readonly FileStream _file;
    private readonly long[] _bookIds;
    private readonly long[] _offsets;
    private readonly int[] _rows;
    private readonly int[] _keys;
    private readonly object _lock = new();

    private ChunkKeyStore(FileStream file, string libraryIdentity, long[] bookIds, long[] offsets, int[] rows, int[] keys)
    {
        _file = file;
        LibraryIdentity = libraryIdentity;
        _bookIds = bookIds;
        _offsets = offsets;
        _rows = rows;
        _keys = keys;
    }

    /// <summary>The caller's identity of the library the keys were built from.</summary>
    public string LibraryIdentity { get; }

    public int BookCount => _bookIds.Length;

    /// <summary>The newest build at <paramref name="path"/> (files <c>path.&lt;n&gt;</c>) made from
    /// <paramref name="libraryIdentity"/> by this recipe; null when there is none (missing, of another library or
    /// recipe, or damaged: build it again). Older builds are deleted when no open store holds them.</summary>
    public static ChunkKeyStore? Open(string path, string libraryIdentity)
    {
        var builds = Builds(path);
        for (int i = builds.Count - 1; i >= 0; i--)
        {
            var store = OpenFile(builds[i].File, libraryIdentity);
            if (store == null) continue;
            DeleteQuietly(builds.Take(i).Select(b => b.File));
            return store;
        }
        return null;
    }

    private static ChunkKeyStore? OpenFile(string path, string libraryIdentity)
    {
        FileStream? fs = null;
        try
        {
            fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, 1, FileOptions.RandomAccess);
            var head = new byte[20];
            fs.ReadExactly(head);
            if (BinaryPrimitives.ReadUInt32LittleEndian(head) != Magic
                || BinaryPrimitives.ReadUInt32LittleEndian(head.AsSpan(4)) != Version
                || BinaryPrimitives.ReadUInt64LittleEndian(head.AsSpan(8)) != OtzariaChunker.ProductionIdentity)
                return Fail();
            int idLen = BinaryPrimitives.ReadInt32LittleEndian(head.AsSpan(16));
            if (idLen < 0 || idLen > 1 << 20) return Fail();
            var idBytes = new byte[idLen + 12];
            fs.ReadExactly(idBytes);
            string identity = Encoding.UTF8.GetString(idBytes, 0, idLen);
            if (identity != libraryIdentity) return Fail();
            int books = BinaryPrimitives.ReadInt32LittleEndian(idBytes.AsSpan(idLen));
            long dirAt = BinaryPrimitives.ReadInt64LittleEndian(idBytes.AsSpan(idLen + 4));
            if (books < 0 || dirAt < 0 || dirAt + (long)books * DirEntry != fs.Length) return Fail();
            var dir = new byte[books * DirEntry];
            fs.Position = dirAt;
            fs.ReadExactly(dir);
            var ids = new long[books];
            var offsets = new long[books];
            var rows = new int[books];
            var keys = new int[books];
            long blockEnd = 20 + idLen + 12;
            for (int i = 0; i < books; i++)
            {
                var e = dir.AsSpan(i * DirEntry);
                ids[i] = BinaryPrimitives.ReadInt64LittleEndian(e);
                offsets[i] = BinaryPrimitives.ReadInt64LittleEndian(e[8..]);
                rows[i] = BinaryPrimitives.ReadInt32LittleEndian(e[16..]);
                keys[i] = BinaryPrimitives.ReadInt32LittleEndian(e[20..]);
                // blocks in order after the header, none past the directory
                if ((i > 0 && ids[i] <= ids[i - 1]) || rows[i] < 0 || keys[i] < 0
                    || offsets[i] < blockEnd || offsets[i] > dirAt
                    || BlockBytes(rows[i], keys[i]) > dirAt - offsets[i]) return Fail();
                blockEnd = offsets[i] + BlockBytes(rows[i], keys[i]);
            }
            return new ChunkKeyStore(fs, identity, ids, offsets, rows, keys);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return Fail();
        }

        ChunkKeyStore? Fail()
        {
            fs?.Dispose();
            return null;
        }
    }

    /// <summary>The builds at <paramref name="path"/> (<c>path.&lt;n&gt;</c>), oldest first.</summary>
    private static List<(string File, long N)> Builds(string path)
    {
        string full = Path.GetFullPath(path);
        string? dir = Path.GetDirectoryName(full);
        if (dir == null || !Directory.Exists(dir)) return new List<(string, long)>();
        string prefix = Path.GetFileName(full) + ".";
        return Directory.EnumerateFiles(dir, prefix + "*")
            .Where(f => Path.GetFileName(f).Length > prefix.Length && Path.GetFileName(f).StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            .Select(f => (File: f, N: long.TryParse(Path.GetFileName(f).AsSpan(prefix.Length), System.Globalization.NumberStyles.None, null, out long n) ? n : -1))
            .Where(b => b.N >= 0).OrderBy(b => b.N).ToList();
    }

    private static void DeleteQuietly(IEnumerable<string> files)
    {
        foreach (var f in files)
            try { File.Delete(f); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    private static long BlockBytes(int rows, int keys) => rows * 8L + (rows + 1) * 4L + keys * 8L;

    /// <summary>The books the store holds, by id (ascending).</summary>
    public IReadOnlyList<long> BookIds => _bookIds;

    /// <summary>Whether the store holds <paramref name="bookId"/>, and its row count.</summary>
    public bool TryGetRowCount(long bookId, out int rows)
    {
        int at = Array.BinarySearch(_bookIds, bookId);
        rows = at >= 0 ? _rows[at] : 0;
        return at >= 0;
    }

    /// <summary>One book's keys (all its rows), or null when the store does not hold it or it is damaged.</summary>
    public ChunkKeyBook? ReadBook(long bookId) =>
        TryGetRowCount(bookId, out int rows) ? ReadRows(bookId, 0, rows) : null;

    /// <summary>Rows <paramref name="firstRow"/>..+<paramref name="count"/> of a book (clamped to the book), or null
    /// when the store does not hold it or its bytes are damaged (build the store again). Reads only those rows' bytes.</summary>
    public ChunkKeyBook? ReadRows(long bookId, int firstRow, int count)
    {
        int at = Array.BinarySearch(_bookIds, bookId);
        if (at < 0) return null;
        int rows = _rows[at];
        firstRow = Math.Clamp(firstRow, 0, rows);
        count = Math.Clamp(count, 0, rows - firstRow);
        long block = _offsets[at];
        var lineIds = new long[count];
        var offsets = new int[count + 1];
        ulong[] keys;
        lock (_lock)
        {
            var idBytes = new byte[count * 8];
            ReadAt(block + firstRow * 8L, idBytes);
            for (int i = 0; i < count; i++) lineIds[i] = BinaryPrimitives.ReadInt64LittleEndian(idBytes.AsSpan(i * 8));
            var offBytes = new byte[(count + 1) * 4];
            ReadAt(block + rows * 8L + firstRow * 4L, offBytes);
            int baseKey = BinaryPrimitives.ReadInt32LittleEndian(offBytes);
            if (baseKey < 0 || baseKey > _keys[at]) return null;
            for (int i = 0; i <= count; i++)
            {
                int o = BinaryPrimitives.ReadInt32LittleEndian(offBytes.AsSpan(i * 4));
                if (o < baseKey + (i > 0 ? offsets[i - 1] : 0) || o > _keys[at]) return null;
                offsets[i] = o - baseKey;
            }
            int n = offsets[count];
            var keyBytes = new byte[n * 8];
            ReadAt(block + rows * 8L + (rows + 1) * 4L + baseKey * 8L, keyBytes);
            keys = new ulong[n];
            for (int i = 0; i < n; i++) keys[i] = BinaryPrimitives.ReadUInt64LittleEndian(keyBytes.AsSpan(i * 8));
        }
        return new ChunkKeyBook(bookId, firstRow, lineIds, offsets, keys);
    }

    private void ReadAt(long position, byte[] buffer)
    {
        _file.Position = position;
        _file.ReadExactly(buffer);
    }

    public void Dispose() => _file.Dispose();

    /// <summary>
    /// Builds the store at <paramref name="path"/> from <paramref name="library"/>: books read one by one
    /// (a bounded batch keyed in parallel, written in order), into <c>path + ".tmp"</c>, flushed, then renamed to
    /// a new name <c>path.&lt;n&gt;</c> (one past the newest build), so no file an open store reads is ever
    /// replaced; older builds are then deleted unless an open store holds them (the next build or
    /// <see cref="Open"/> retries). A cancelled or failed build leaves the previous builds as they were.
    /// One build at a time per path (the caller's to ensure).
    /// </summary>
    public static void Build(string path, string libraryIdentity, IChunkKeyLibrary library,
        IProgress<ChunkKeyBuildProgress>? progress = null, CancellationToken ct = default)
    {
        string tmp = path + ".tmp";
        string? dirName = Path.GetDirectoryName(Path.GetFullPath(path));
        if (dirName != null) Directory.CreateDirectory(dirName);
        var books = library.BookIds().Distinct().OrderBy(b => b).ToArray();
        var dir = new List<(long Id, long Offset, int Rows, int Keys)>(books.Length);
        long totalRows = 0;
        try
        {
            using (var fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
            {
                var idBytes = Encoding.UTF8.GetBytes(libraryIdentity);
                var head = new byte[20 + idBytes.Length + 12];
                BinaryPrimitives.WriteUInt32LittleEndian(head, Magic);
                BinaryPrimitives.WriteUInt32LittleEndian(head.AsSpan(4), Version);
                BinaryPrimitives.WriteUInt64LittleEndian(head.AsSpan(8), OtzariaChunker.ProductionIdentity);
                BinaryPrimitives.WriteInt32LittleEndian(head.AsSpan(16), idBytes.Length);
                idBytes.CopyTo(head, 20);
                fs.Write(head); // book count and directory offset written at the end
                const long BatchBytes = 64L << 20;
                const int BatchBooks = 256;
                int next = 0;
                var batch = new List<(long Id, IReadOnlyList<ChunkKeyRow> Rows)>();
                while (next < books.Length)
                {
                    batch.Clear();
                    long bytes = 0;
                    while (next < books.Length && batch.Count < BatchBooks && bytes < BatchBytes)
                    {
                        ct.ThrowIfCancellationRequested();
                        var rows = library.RowsOfBook(books[next]);
                        foreach (var r in rows) bytes += r.Content.Length + 16;
                        batch.Add((books[next], rows));
                        next++;
                    }
                    var keyed = new ulong[batch.Count][][];
                    Parallel.For(0, batch.Count, new ParallelOptions { CancellationToken = ct },
                        i => keyed[i] = OtzariaChunker.BookChunkKeys(batch[i].Rows));
                    for (int b = 0; b < batch.Count; b++)
                    {
                        var (id, offset, rowCount, keyCount) = WriteBlock(fs, batch[b].Id, batch[b].Rows, keyed[b]);
                        dir.Add((id, offset, rowCount, keyCount));
                        totalRows += rowCount;
                    }
                    progress?.Report(new ChunkKeyBuildProgress(next, books.Length, totalRows));
                }
                ct.ThrowIfCancellationRequested();
                long dirAt = fs.Position;
                var entry = new byte[DirEntry];
                foreach (var (id, offset, rowCount, keyCount) in dir)
                {
                    BinaryPrimitives.WriteInt64LittleEndian(entry, id);
                    BinaryPrimitives.WriteInt64LittleEndian(entry.AsSpan(8), offset);
                    BinaryPrimitives.WriteInt32LittleEndian(entry.AsSpan(16), rowCount);
                    BinaryPrimitives.WriteInt32LittleEndian(entry.AsSpan(20), keyCount);
                    fs.Write(entry);
                }
                var tail = new byte[12];
                BinaryPrimitives.WriteInt32LittleEndian(tail, dir.Count);
                BinaryPrimitives.WriteInt64LittleEndian(tail.AsSpan(4), dirAt);
                fs.Position = 20 + idBytes.Length;
                fs.Write(tail);
                fs.Flush(flushToDisk: true);
            }
            var older = Builds(path);
            long n = older.Count == 0 ? 1 : older[^1].N + 1;
            File.Move(tmp, path + "." + n.ToString(System.Globalization.CultureInfo.InvariantCulture));
            DeleteQuietly(older.Select(b => b.File));
        }
        catch
        {
            try { File.Delete(tmp); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
    }

    private static (long Id, long Offset, int Rows, int Keys) WriteBlock(Stream fs, long bookId, IReadOnlyList<ChunkKeyRow> rows, ulong[][] keys)
    {
        long offset = fs.Position;
        int keyCount = 0;
        foreach (var k in keys) keyCount = checked(keyCount + k.Length);
        var buf = new byte[BlockBytes(rows.Count, keyCount)];
        var span = buf.AsSpan();
        for (int i = 0; i < rows.Count; i++) BinaryPrimitives.WriteInt64LittleEndian(span[(i * 8)..], rows[i].LineId);
        int at = rows.Count * 8, sum = 0;
        for (int i = 0; i <= rows.Count; i++)
        {
            BinaryPrimitives.WriteInt32LittleEndian(span[(at + i * 4)..], sum);
            if (i < rows.Count) sum += keys[i].Length;
        }
        at += (rows.Count + 1) * 4;
        foreach (var row in keys)
            foreach (ulong k in row)
            {
                BinaryPrimitives.WriteUInt64LittleEndian(span[at..], k);
                at += 8;
            }
        fs.Write(buf);
        return (bookId, offset, rows.Count, keyCount);
    }
}
