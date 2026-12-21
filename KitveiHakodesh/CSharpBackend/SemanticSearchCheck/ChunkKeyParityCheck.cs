using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Semantic.ChunkKeys;

/// <summary>The C# chunker and chunk-key store (KitveiHakodesh.Semantic\ChunkKeys) against the engine's own code
/// at the pin (seforim-vectors <c>book_line_columns</c> + otzaria-compat <c>book_content_fingerprint</c> = every
/// column <c>BookChunkKeys</c> writes into the full-text index: chunk_key, line_hash, line_check, window_keys,
/// text_hash), run as chunkkey-ref (SemanticSearchCheck\chunkkey-ref, Rust) over a pipe:
/// <list type="bullet">
/// <item><c>Fuzz</c>: generated books (markup, scripts, entities, notes, data URIs, surrogates, BOMs, newlines).</item>
/// <item><c>Library</c>: every book of a real seforim.db: the store built by the C# chunker, read back, equal to the
/// engine's keys for every row; build time, compute time of both chunkers, read timings.</item>
/// </list></summary>
internal static class ChunkKeyParityCheck
{
    /// <summary>The engine's keys of one book, through chunkkey-ref.</summary>
    internal sealed class RustReference : IDisposable
    {
        private readonly Process _process;
        private readonly BufferedStream _in;
        private readonly BufferedStream _out;
        public long Nanoseconds { get; private set; }

        public RustReference(string exe)
        {
            _process = Process.Start(new ProcessStartInfo(exe)
            {
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                UseShellExecute = false,
            }) ?? throw new InvalidOperationException("chunkkey-ref did not start");
            _in = new BufferedStream(_process.StandardInput.BaseStream, 1 << 20);
            _out = new BufferedStream(_process.StandardOutput.BaseStream, 1 << 20);
        }

        public ChunkKeyColumns Columns(IReadOnlyList<ChunkKeyRow> rows)
        {
            var b4 = new byte[8];
            void U32(uint v) { BinaryPrimitives.WriteUInt32LittleEndian(b4, v); _in.Write(b4, 0, 4); }
            void I64(long v) { BinaryPrimitives.WriteInt64LittleEndian(b4, v); _in.Write(b4, 0, 8); }
            U32((uint)rows.Count);
            foreach (var r in rows) { U32((uint)r.Content.Length); _in.Write(r.Content); }
            var notes = rows.SelectMany(r => r.Notes).ToList();
            U32((uint)notes.Count);
            foreach (var n in notes)
            {
                I64(n.LineIndex);
                I64(n.CharPos);
                _in.WriteByte(n.HasMarker ? (byte)1 : (byte)0);
                byte[] body = Encoding.UTF8.GetBytes(n.Body);
                U32((uint)body.Length);
                _in.Write(body);
            }
            _in.Flush();
            uint ReadU32() { _out.ReadExactly(b4.AsSpan(0, 4)); return BinaryPrimitives.ReadUInt32LittleEndian(b4); }
            ulong ReadU64() { _out.ReadExactly(b4); return BinaryPrimitives.ReadUInt64LittleEndian(b4); }
            Nanoseconds += (long)ReadU64();
            ulong textHash = ReadU64();
            int count = (int)ReadU32();
            var pieceOffsets = new int[count + 1];
            var chunk = new List<ulong>();
            var hash = new List<ulong>();
            var check = new List<uint>();
            var windowOffsets = new List<int> { 0 };
            var windows = new List<ulong>();
            for (int i = 0; i < count; i++)
            {
                int pieces = (int)ReadU32();
                for (int k = 0; k < pieces; k++)
                {
                    chunk.Add(ReadU64());
                    hash.Add(ReadU64());
                    check.Add(ReadU32());
                    int w = (int)ReadU32();
                    for (int j = 0; j < w; j++) windows.Add(ReadU64());
                    windowOffsets.Add(windows.Count);
                }
                pieceOffsets[i + 1] = chunk.Count;
            }
            return new ChunkKeyColumns(pieceOffsets, chunk.ToArray(), hash.ToArray(), check.ToArray(), windowOffsets.ToArray(), windows.ToArray(), textHash);
        }

        public void Dispose()
        {
            try
            {
                _in.Write(BitConverter.GetBytes(uint.MaxValue));
                _in.Flush();
                _process.StandardInput.Close();
                _process.WaitForExit(10_000);
            }
            finally { _process.Dispose(); }
        }
    }

    private static string Piece(ChunkKeyColumns c, int p) =>
        $"{c.ChunkKeys[p]:x16}/{c.LineHashes[p]:x16}/{c.LineChecks[p]:x8}/[{string.Join(',', c.WindowKeys[c.WindowOffsets[p]..c.WindowOffsets[p + 1]].Select(k => k.ToString("x16")))}]";

    private static string Row(ChunkKeyColumns c, int r) =>
        string.Join(' ', Enumerable.Range(c.PieceOffsets[r], c.PieceOffsets[r + 1] - c.PieceOffsets[r]).Select(p => Piece(c, p)));

    /// <summary>Row-by-row comparison of every column (pieces: chunk_key / line_hash / line_check / window_keys) and the
    /// book's text_hash; the first differences are printed. Returns the rows that differ (+1 for the text hash).</summary>
    internal static int Compare(string what, IReadOnlyList<ChunkKeyRow> rows, ChunkKeyColumns expected, ChunkKeyColumns got, ref int printed)
    {
        int bad = 0;
        if (expected.PieceOffsets.Length != rows.Count + 1 || got.PieceOffsets.Length != rows.Count + 1)
        {
            Console.WriteLine($"FAIL {what}: {rows.Count} rows, engine {expected.PieceOffsets.Length - 1}, c# {got.PieceOffsets.Length - 1}");
            return rows.Count + 1;
        }
        if (expected.TextHash != got.TextHash)
        {
            bad++;
            if (printed++ < 20) Console.WriteLine($"FAIL {what} text_hash: engine {expected.TextHash:x16} c# {got.TextHash:x16}");
        }
        for (int i = 0; i < rows.Count; i++)
        {
            string e = Row(expected, i), g = Row(got, i);
            if (e == g) continue;
            bad++;
            if (printed++ < 20)
                Console.WriteLine($"FAIL {what} row {i} (line {rows[i].LineId}):\n  engine {e}\n  c#     {g}\n  content {Convert.ToBase64String(rows[i].Content.AsSpan(0, Math.Min(600, rows[i].Content.Length)))} notes {rows[i].Notes.Count}");
        }
        return bad;
    }

    public static int Fuzz(string refExe, int books, int seed)
    {
        var rnd = new Random(seed);
        using var rust = new RustReference(refExe);
        int badRows = 0, printed = 0;
        long rows = 0, keys = 0, nonZero = 0, windows = 0, hashed = 0;
        for (int b = 0; b < books; b++)
        {
            var book = FuzzBook(rnd);
            var expected = rust.Columns(book);
            var got = OtzariaChunker.BookColumns(book);
            badRows += Compare($"fuzz book {b}", book, expected, got, ref printed);
            rows += book.Count;
            keys += got.ChunkKeys.Length;
            nonZero += got.ChunkKeys.Count(k => k != 0);
            windows += got.WindowKeys.Length;
            hashed += got.LineHashes.Count(h => h != 0);
        }
        Console.WriteLine($"fuzz: {books} books, {rows} rows, {keys} keys ({nonZero} embedded), {windows} window keys, {hashed} line hashes, {badRows} rows differ");
        return badRows == 0 ? 0 : 1;
    }

    private static readonly string[] Pieces =
    {
        "שלום", "עולם", "בראשית", "ספר", "דברי", "חכמים", "ותלמידיהם", "מ\u05B0\u05BCה", "\u05D0\u05B8\u05DE\u05B7\u05E8", "ע\u0591ל",
        "\uFB2A\uFB4B\uFB1D", "\uFB1E", "\u05BE", "\u05F4", "\u05F3", " ", "  ", "\t", "\u00A0", "\u2003", "\u200F", "\uFEFF", "\u034F",
        "<b>", "</b>", "<br>", "<br/>", "<p>", "</p>", "<h2>", "</h2>", "<sup>", "</sup>", "<SUP>", "<sub>", "</sub>", "<span class=\"x\">", "</span>",
        "<sup class=\"footnote-marker\">1</sup>", "<sup class=\"footnote-marker\">*</sup>", "<i class=\"footnote\">גוף</i>", "<I CLASS = \"a footnote b\">x</I>",
        "&nbsp;", "&thinsp;", "&amp;", "&#1488;", "&x", "&;", "&&nbsp;;", "<", ">", "<<b>", "<>",
        "data:", "data:image/png;base64," + new string('A', 70), "data:" + new string('b', 10),
        "\u0130", "\u03A3\u0391", "\u216B", "\u0915\u093F", "\u0639\u064E", "\u0661\u0662", "\u00B2", "\u1E9E", "\u0345", "\U00010400\U00010428",
        "אבגדהוזחטיכלמנסעפצקרשת", "ארוךמאודבליםרווחיםכללוגםעודקצת", "\u05D0\u05B4\u05E9\u05C1", "\u202B", "\u2066",
        "abc", "XYZ", "123", "_", "-", "\U0001F600", "\U00010400", "\u0300", "x\u0301", "\n", "\n\n", "<h1>כותרת</h1>",
    };

    private static List<ChunkKeyRow> FuzzBook(Random rnd)
    {
        int rowCount = rnd.Next(0, 14);
        var rows = new List<ChunkKeyRow>();
        long lineIndex = 0;
        for (int r = 0; r < rowCount; r++)
        {
            var sb = new StringBuilder();
            if (r == 0 && rnd.Next(6) == 0) sb.Append('\uFEFF');
            if (rnd.Next(5) == 0) sb.Append("<h").Append(rnd.Next(1, 4)).Append('>');
            int len = rnd.Next(0, rnd.Next(4) == 0 ? (rnd.Next(3) == 0 ? 700 : 220) : 16);
            bool longLine = rnd.Next(8) == 0; // one long line: windows past the first
            if (longLine) len = rnd.Next(150, 600);
            for (int i = 0; i < len; i++)
            {
                string piece = Pieces[rnd.Next(Pieces.Length)];
                if (longLine && piece.Contains('\n')) piece = rnd.Next(2) == 0 ? " " : "שורה";
                sb.Append(piece);
            }
            string text = sb.ToString();
            byte[] content = Encoding.UTF8.GetBytes(text);
            if (rnd.Next(25) == 0 && content.Length > 2) content[rnd.Next(content.Length)] = (byte)rnd.Next(0x80, 0x100); // invalid UTF-8
            var notes = new List<ChunkKeyNote>();
            int pieces = 1 + text.Count(c => c == '\n');
            if (rnd.Next(3) == 0)
            {
                int n = rnd.Next(1, 4);
                long at = lineIndex + rnd.Next(0, pieces + 1);
                for (int k = 0; k < n; k++)
                    notes.Add(new ChunkKeyNote(at + (rnd.Next(4) == 0 ? 1 : 0), rnd.Next(4) == 0 ? -1 : rnd.Next(0, text.Length + 3),
                        rnd.Next(2) == 0, rnd.Next(3) == 0 ? "\uFEFFהערה " + k : "הערה <b>קצרה</b> " + k));
                notes.Sort((a, c) => a.LineIndex.CompareTo(c.LineIndex));
            }
            lineIndex += pieces;
            rows.Add(new ChunkKeyRow(r + 1, content, notes));
        }
        return rows;
    }

    /// <summary>A library read through a caller's per-book reader (the check's seforim.db adapter).</summary>
    internal sealed class Library(IReadOnlyList<long> books, Func<long, IReadOnlyList<ChunkKeyRow>> rows) : IChunkKeyLibrary
    {
        public IReadOnlyList<long> BookIds() => books;
        public IReadOnlyList<ChunkKeyRow> RowsOfBook(long bookId) => rows(bookId);
        // the check's corpus reads a book whole: sliced here (the app's library reads the rows alone)
        public IReadOnlyList<ChunkKeyRow> RowsOfBook(long bookId, int firstRow, int count)
        {
            var all = rows(bookId);
            int start = Math.Min(firstRow, all.Count);
            return [.. all.Skip(start).Take(Math.Min(count, all.Count - start))];
        }
    }

    static bool SameRow(ChunkKeyRow a, ChunkKeyRow b) =>
        a.LineId == b.LineId && a.Content.AsSpan().SequenceEqual(b.Content) && a.Notes.SequenceEqual(b.Notes);

    /// <summary>The store over a whole library against the engine's keys of every book.</summary>
    public static int RunLibrary(IChunkKeyLibrary library, string refExe, string storePath, string identity)
    {
        int failures = 0;
        var sw = Stopwatch.StartNew();
        ChunkKeyBuildProgress last = default;
        ChunkKeyStore.Build(storePath, identity, library, new Progress<ChunkKeyBuildProgress>(p => last = p));
        double buildS = sw.Elapsed.TotalSeconds;
        Console.WriteLine($"store build: {buildS:F1} s, {Directory.EnumerateFiles(Path.GetDirectoryName(storePath)!, Path.GetFileName(storePath) + ".*").Sum(f => new FileInfo(f).Length) >> 20} MB, {last.BooksDone}/{last.BooksTotal} books");
        sw.Restart();
        using var store = ChunkKeyStore.Open(storePath, identity) ?? throw new InvalidOperationException("the store did not open");
        Console.WriteLine($"store open: {sw.Elapsed.TotalMilliseconds:F1} ms, {store.BookCount} books");
        if (ChunkKeyStore.Open(storePath, identity + "x") != null) { failures++; Console.WriteLine("FAIL the store opened for another library"); }

        using var rust = new RustReference(refExe);
        long rows = 0, keys = 0, windows = 0, csharpTicks = 0, readTicks = 0, rangeTicks = 0, windowTicks = 0;
        int badRows = 0, printed = 0, reads = 0;
        var readMs = new List<double>();
        var rnd = new Random(11);
        foreach (long book in library.BookIds())
        {
            var bookRows = library.RowsOfBook(book);
            var expected = rust.Columns(bookRows);
            long t0 = Stopwatch.GetTimestamp();
            OtzariaChunker.BookColumns(bookRows);
            csharpTicks += Stopwatch.GetTimestamp() - t0;
            t0 = Stopwatch.GetTimestamp();
            var stored = store.ReadBook(book);
            long took = Stopwatch.GetTimestamp() - t0;
            readTicks += took;
            readMs.Add(took * 1000.0 / Stopwatch.Frequency);
            if (stored == null) { failures++; Console.WriteLine($"FAIL book {book} not in the store"); continue; }
            if (!stored.LineIds.SequenceEqual(bookRows.Select(r => r.LineId))) { failures++; Console.WriteLine($"FAIL book {book}: line ids differ"); }
            badRows += Compare($"book {book}", bookRows, expected, stored.Columns, ref printed);
            if (bookRows.Count > 0)
            {
                int first = rnd.Next(bookRows.Count), count = Math.Min(50, bookRows.Count - first);
                t0 = Stopwatch.GetTimestamp();
                var part = store.ReadRows(book, first, count)!;
                rangeTicks += Stopwatch.GetTimestamp() - t0;
                reads++;
                for (int i = 0; i < count; i++)
                    if (part.LineIds[i] != bookRows[first + i].LineId || Row(part.Columns, i) != Row(expected, first + i))
                    { failures++; Console.WriteLine($"FAIL book {book}: rows {first}+{i} read as a range differ"); break; }
                // the library's windowed read: the same rows as the whole book's, cut
                t0 = Stopwatch.GetTimestamp();
                var window = library.RowsOfBook(book, first, count + 1);
                windowTicks += Stopwatch.GetTimestamp() - t0;
                int expect = Math.Min(count + 1, bookRows.Count - first);
                if (window.Count != expect) { failures++; Console.WriteLine($"FAIL book {book}: window {first}+{count + 1} read {window.Count} rows, not {expect}"); }
                else
                    for (int i = 0; i < expect; i++)
                        if (!SameRow(window[i], bookRows[first + i]))
                        { failures++; Console.WriteLine($"FAIL book {book}: window row {first}+{i} differs from the whole book's"); break; }
            }
            rows += bookRows.Count;
            keys += expected.ChunkKeys.Length;
            windows += expected.WindowKeys.Length;
        }
        readMs.Sort();
        double P(double q) => readMs.Count == 0 ? 0 : readMs[Math.Min(readMs.Count - 1, (int)(q * readMs.Count))];
        double f = 1000.0 / Stopwatch.Frequency;
        Console.WriteLine($"library: {store.BookCount} books, {rows} rows, {keys} lines keyed, {windows} window keys, {badRows} rows differ");
        Console.WriteLine($"compute, one thread: engine (Rust) {rust.Nanoseconds / 1e9:F1} s, c# {csharpTicks * f / 1000:F1} s");
        Console.WriteLine($"read a whole book: total {readTicks * f:F0} ms, median {P(0.5):F3} ms, p99 {P(0.99):F3} ms, max {P(1):F2} ms");
        Console.WriteLine($"read 50 rows: {reads} reads, mean {(reads == 0 ? 0 : rangeTicks * f / reads):F3} ms");
        Console.WriteLine($"library window of 51 rows: {reads} reads, mean {(reads == 0 ? 0 : windowTicks * f / reads):F3} ms");
        if (badRows > 0) failures++;

        // A rebuild while the store is open (the app searching while vectors update): the open store keeps
        // reading, the next Open gets the new build.
        var some = library.BookIds().Take(20).ToList();
        ChunkKeyStore.Build(storePath, identity + "-rebuilt", new Library(some, library.RowsOfBook));
        var again = store.ReadBook(some[0]);
        if (again == null || again.RowCount != library.RowsOfBook(some[0]).Count) { failures++; Console.WriteLine("FAIL the open store stopped reading after a rebuild"); }
        using (var rebuilt = ChunkKeyStore.Open(storePath, identity + "-rebuilt"))
        {
            Console.WriteLine($"rebuild while open: reopened {rebuilt?.BookCount} books");
            if (rebuilt == null || rebuilt.BookCount != some.Count) { failures++; Console.WriteLine("FAIL the rebuilt store did not open"); }
        }
        return failures == 0 ? 0 : 1;
    }
}
