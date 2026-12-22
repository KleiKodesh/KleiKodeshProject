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

    /// <summary>Rows <paramref name="firstRow"/> .. <paramref name="firstRow"/> + <paramref name="count"/> of one book
    /// (same order as <see cref="RowsOfBook(long)"/>, cut at its end): the resolver's windowed read of the rows it
    /// recomputes keys from (a library over seforim.db reads only those rows).</summary>
    IReadOnlyList<ChunkKeyRow> RowsOfBook(long bookId, int firstRow, int count);
}

/// <summary>Rows of one book as stored: per row its line id and its Otzaria lines (newline pieces), per piece the
/// columns <c>BookChunkKeys</c> writes (see <see cref="ChunkKeyColumns"/>); offsets are relative to this read.</summary>
public sealed class ChunkKeyBook
{
    internal ChunkKeyBook(long bookId, int firstRow, long[] lineIds, ChunkKeyColumns columns)
    {
        BookId = bookId;
        FirstRow = firstRow;
        LineIds = lineIds;
        Columns = columns;
    }

    public long BookId { get; }
    /// <summary>The book row of <c>LineIds[0]</c> (0 for a whole book).</summary>
    public int FirstRow { get; }
    /// <summary>Each row's line id, in <c>lineIndex, id</c> order.</summary>
    public long[] LineIds { get; }
    /// <summary>The rows' columns; <c>TextHash</c> is the whole book's.</summary>
    public ChunkKeyColumns Columns { get; }
    public int RowCount => LineIds.Length;
    /// <summary>Row <c>i</c>'s <c>chunk_key</c> values, one per piece.</summary>
    public ReadOnlySpan<ulong> KeysOfRow(int i) =>
        Columns.ChunkKeys.AsSpan(Columns.PieceOffsets[i], Columns.PieceOffsets[i + 1] - Columns.PieceOffsets[i]);
}

/// <summary>Progress of a store build.</summary>
public readonly record struct ChunkKeyBuildProgress(int BooksDone, int BooksTotal, long Rows);

/// <summary>
/// Otzaria's chunk keys of a whole library (<see cref="OtzariaChunker"/>), in one file of the semantic data
/// folder (path given by the caller), owned by the semantic search: never part of the full-text index. Built
/// book by book (<see cref="Build"/>: crash-safe, cancellable, with progress), read lazily: the directory of
/// books (ids and offsets) on open, then only the rows a search asks for, by seek.
/// <para>Format (little-endian): header <c>"KHCK"</c>, u32 version, u64 recipe identity, u32 identity length,
/// library identity (UTF-8), u32 book count, u64 directory offset; per book a block of R rows, P pieces, W window
/// keys: i64 line ids [R], i32 piece offsets [R + 1], u64 chunk keys [P], u64 line hashes [P], u32 line checks [P],
/// i32 window offsets [P + 1], u64 window keys [W]; at the end the directory sorted by book id: (i64 book id,
/// i64 block offset, i32 R, i32 P, i32 W, i32 0, u64 text hash).</para>
/// </summary>
public sealed class ChunkKeyStore : IDisposable
{
    private const uint Magic = 0x4B43484B; // "KHCK"
    private const uint Version = 2;
    private const int DirEntry = 40;

    private readonly FileStream _file;
    private readonly long[] _bookIds;
    private readonly long[] _offsets;
    private readonly int[] _rows;
    private readonly int[] _pieces;
    private readonly int[] _windows;
    private readonly ulong[] _textHashes;
    private readonly object _lock = new();

    private ChunkKeyStore(FileStream file, string libraryIdentity, long[] bookIds, long[] offsets, int[] rows, int[] pieces,
        int[] windows, ulong[] textHashes)
    {
        _file = file;
        LibraryIdentity = libraryIdentity;
        _bookIds = bookIds;
        _offsets = offsets;
        _rows = rows;
        _pieces = pieces;
        _windows = windows;
        _textHashes = textHashes;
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
            var pieces = new int[books];
            var windows = new int[books];
            var textHashes = new ulong[books];
            long blockEnd = 20 + idLen + 12;
            for (int i = 0; i < books; i++)
            {
                var e = dir.AsSpan(i * DirEntry);
                ids[i] = BinaryPrimitives.ReadInt64LittleEndian(e);
                offsets[i] = BinaryPrimitives.ReadInt64LittleEndian(e[8..]);
                rows[i] = BinaryPrimitives.ReadInt32LittleEndian(e[16..]);
                pieces[i] = BinaryPrimitives.ReadInt32LittleEndian(e[20..]);
                windows[i] = BinaryPrimitives.ReadInt32LittleEndian(e[24..]);
                textHashes[i] = BinaryPrimitives.ReadUInt64LittleEndian(e[32..]);
                // blocks in order after the header, none past the directory
                if ((i > 0 && ids[i] <= ids[i - 1]) || rows[i] < 0 || pieces[i] < 0 || windows[i] < 0
                    || offsets[i] < blockEnd || offsets[i] > dirAt
                    || BlockBytes(rows[i], pieces[i], windows[i]) > dirAt - offsets[i]) return Fail();
                blockEnd = offsets[i] + BlockBytes(rows[i], pieces[i], windows[i]);
            }
            return new ChunkKeyStore(fs, identity, ids, offsets, rows, pieces, windows, textHashes);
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

    private static long BlockBytes(int rows, int pieces, int windows) =>
        rows * 8L + (rows + 1) * 4L + pieces * 20L + (pieces + 1) * 4L + windows * 8L;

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
        int rows = _rows[at], pieces = _pieces[at], windows = _windows[at];
        firstRow = Math.Clamp(firstRow, 0, rows);
        count = Math.Clamp(count, 0, rows - firstRow);
        long block = _offsets[at];
        long pieceOffsAt = block + rows * 8L;
        long chunkAt = pieceOffsAt + (rows + 1) * 4L;
        long hashAt = chunkAt + pieces * 8L;
        long checkAt = hashAt + pieces * 8L;
        long winOffsAt = checkAt + pieces * 4L;
        long winAt = winOffsAt + (pieces + 1) * 4L;
        lock (_lock)
        {
            var lineIds = new long[count];
            var b = ReadAt(block + firstRow * 8L, count * 8);
            for (int i = 0; i < count; i++) lineIds[i] = BinaryPrimitives.ReadInt64LittleEndian(b.AsSpan(i * 8));
            var pieceOffsets = ReadOffsets(pieceOffsAt + firstRow * 4L, count + 1, pieces, out int p0);
            if (pieceOffsets == null) return null;
            int pn = pieceOffsets[count];
            var chunk = ReadU64(chunkAt + p0 * 8L, pn);
            var hash = ReadU64(hashAt + p0 * 8L, pn);
            var check = new uint[pn];
            b = ReadAt(checkAt + p0 * 4L, pn * 4);
            for (int i = 0; i < pn; i++) check[i] = BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(i * 4));
            var windowOffsets = ReadOffsets(winOffsAt + p0 * 4L, pn + 1, windows, out int w0);
            if (windowOffsets == null) return null;
            var win = ReadU64(winAt + w0 * 8L, windowOffsets[pn]);
            return new ChunkKeyBook(bookId, firstRow, lineIds,
                new ChunkKeyColumns(pieceOffsets, chunk, hash, check, windowOffsets, win, _textHashes[at]));
        }
    }

    /// <summary>Offsets read at <paramref name="position"/>, made relative to the first; null unless they rise and
    /// stay within <paramref name="max"/>.</summary>
    private int[]? ReadOffsets(long position, int count, int max, out int first)
    {
        var b = ReadAt(position, count * 4);
        var offsets = new int[count];
        first = BinaryPrimitives.ReadInt32LittleEndian(b);
        int previous = first;
        for (int i = 0; i < count; i++)
        {
            int o = BinaryPrimitives.ReadInt32LittleEndian(b.AsSpan(i * 4));
            if (o < previous || o > max) return null;
            offsets[i] = o - first;
            previous = o;
        }
        return first < 0 ? null : offsets;
    }

    private ulong[] ReadU64(long position, int count)
    {
        var b = ReadAt(position, count * 8);
        var v = new ulong[count];
        for (int i = 0; i < count; i++) v[i] = BinaryPrimitives.ReadUInt64LittleEndian(b.AsSpan(i * 8));
        return v;
    }

    private byte[] ReadAt(long position, int length)
    {
        var buffer = new byte[length];
        _file.Position = position;
        _file.ReadExactly(buffer);
        return buffer;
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
        var dir = new List<(long Id, long Offset, int Rows, int Pieces, int Windows, ulong TextHash)>(books.Length);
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
                    var keyed = new ChunkKeyColumns[batch.Count];
                    Parallel.For(0, batch.Count, new ParallelOptions { CancellationToken = ct },
                        i => keyed[i] = OtzariaChunker.BookColumns(batch[i].Rows));
                    for (int b = 0; b < batch.Count; b++)
                    {
                        dir.Add(WriteBlock(fs, batch[b].Id, batch[b].Rows, keyed[b]));
                        totalRows += batch[b].Rows.Count;
                    }
                    progress?.Report(new ChunkKeyBuildProgress(next, books.Length, totalRows));
                }
                ct.ThrowIfCancellationRequested();
                long dirAt = fs.Position;
                var entry = new byte[DirEntry];
                foreach (var d in dir)
                {
                    BinaryPrimitives.WriteInt64LittleEndian(entry, d.Id);
                    BinaryPrimitives.WriteInt64LittleEndian(entry.AsSpan(8), d.Offset);
                    BinaryPrimitives.WriteInt32LittleEndian(entry.AsSpan(16), d.Rows);
                    BinaryPrimitives.WriteInt32LittleEndian(entry.AsSpan(20), d.Pieces);
                    BinaryPrimitives.WriteInt32LittleEndian(entry.AsSpan(24), d.Windows);
                    BinaryPrimitives.WriteInt32LittleEndian(entry.AsSpan(28), 0);
                    BinaryPrimitives.WriteUInt64LittleEndian(entry.AsSpan(32), d.TextHash);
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

    private static (long Id, long Offset, int Rows, int Pieces, int Windows, ulong TextHash) WriteBlock(
        Stream fs, long bookId, IReadOnlyList<ChunkKeyRow> rows, ChunkKeyColumns c)
    {
        long offset = fs.Position;
        int p = c.ChunkKeys.Length, w = c.WindowKeys.Length;
        var buf = new byte[BlockBytes(rows.Count, p, w)];
        var span = buf.AsSpan();
        int at = 0;
        foreach (var r in rows) { BinaryPrimitives.WriteInt64LittleEndian(span[at..], r.LineId); at += 8; }
        foreach (int o in c.PieceOffsets) { BinaryPrimitives.WriteInt32LittleEndian(span[at..], o); at += 4; }
        foreach (ulong k in c.ChunkKeys) { BinaryPrimitives.WriteUInt64LittleEndian(span[at..], k); at += 8; }
        foreach (ulong h in c.LineHashes) { BinaryPrimitives.WriteUInt64LittleEndian(span[at..], h); at += 8; }
        foreach (uint k in c.LineChecks) { BinaryPrimitives.WriteUInt32LittleEndian(span[at..], k); at += 4; }
        foreach (int o in c.WindowOffsets) { BinaryPrimitives.WriteInt32LittleEndian(span[at..], o); at += 4; }
        foreach (ulong k in c.WindowKeys) { BinaryPrimitives.WriteUInt64LittleEndian(span[at..], k); at += 8; }
        fs.Write(buf);
        return (bookId, offset, rows.Count, p, w, c.TextHash);
    }
}
