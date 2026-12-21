using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Semantic.ChunkKeys;

/// <summary>The C# chunker and chunk-key store (KitveiHakodesh.Semantic\ChunkKeys), C# alone (the engine's Rust side
/// left the app with part 5; the chunker was equal to it, every column BookChunkKeys wrote into the full-text index,
/// on 100,000 generated books and every book of the seforim-db mirror in run 50894979920, at the chunker code kept here):
/// <list type="bullet">
/// <item><c>Fuzz</c>: generated books (markup, scripts, entities, notes, data URIs, surrogates, BOMs, newlines): the
/// digest of every column equals <see cref="FuzzDigest"/>, the digest of the columns that run found equal to the Rust.</item>
/// <item><c>Library</c>: every book of a real seforim.db: the store built by the chunker, read back (whole, a range,
/// the library's own window read), equal to the chunker's columns for every row; build, compute and read timings.</item>
/// </list></summary>
internal static class ChunkKeyCheck
{
    /// <summary>SHA-256 of <see cref="Digest"/> over <c>chunkkey-fuzz 100000 1</c>'s books, from the chunker code that
    /// run 50894979920 found equal to the engine's Rust on these same books (chunk-key-parity: 0 rows differ; the same
    /// row, key, window and hash counts as here). The chunker has not changed since.</summary>
    internal const string FuzzDigest = "812ac32f4832fd6a8568eebb2d27c4f575f1925dbfbc08679afd31afb359ed22";

    /// <summary>Adds one book's columns, little-endian, to a running digest.</summary>
    internal static void Digest(System.Security.Cryptography.IncrementalHash h, ChunkKeyColumns c)
    {
        var b = new byte[8];
        void I(long v) { BinaryPrimitives.WriteInt64LittleEndian(b, v); h.AppendData(b); }
        void U(ulong v) { BinaryPrimitives.WriteUInt64LittleEndian(b, v); h.AppendData(b); }
        I(c.PieceOffsets.Length); foreach (int v in c.PieceOffsets) I(v);
        I(c.ChunkKeys.Length); foreach (ulong v in c.ChunkKeys) U(v);
        I(c.LineHashes.Length); foreach (ulong v in c.LineHashes) U(v);
        I(c.LineChecks.Length); foreach (uint v in c.LineChecks) I(v);
        I(c.WindowOffsets.Length); foreach (int v in c.WindowOffsets) I(v);
        I(c.WindowKeys.Length); foreach (ulong v in c.WindowKeys) U(v);
        U(c.TextHash);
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
            Console.WriteLine($"FAIL {what}: {rows.Count} rows, chunker {expected.PieceOffsets.Length - 1}, store {got.PieceOffsets.Length - 1}");
            return rows.Count + 1;
        }
        if (expected.TextHash != got.TextHash)
        {
            bad++;
            if (printed++ < 20) Console.WriteLine($"FAIL {what} text_hash: chunker {expected.TextHash:x16} store {got.TextHash:x16}");
        }
        for (int i = 0; i < rows.Count; i++)
        {
            string e = Row(expected, i), g = Row(got, i);
            if (e == g) continue;
            bad++;
            if (printed++ < 20)
                Console.WriteLine($"FAIL {what} row {i} (line {rows[i].LineId}):\n  chunker {e}\n  store   {g}\n  content {Convert.ToBase64String(rows[i].Content.AsSpan(0, Math.Min(600, rows[i].Content.Length)))} notes {rows[i].Notes.Count}");
        }
        return bad;
    }

    public static int Fuzz(int books, int seed)
    {
        var rnd = new Random(seed);
        using var digest = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);
        long rows = 0, keys = 0, nonZero = 0, windows = 0, hashed = 0;
        var sw = Stopwatch.StartNew();
        for (int b = 0; b < books; b++)
        {
            var book = FuzzBook(rnd);
            var got = OtzariaChunker.BookColumns(book);
            if (got.PieceOffsets.Length != book.Count + 1) { Console.WriteLine($"FAIL fuzz book {b}: {book.Count} rows, {got.PieceOffsets.Length - 1} in the columns"); return 1; }
            Digest(digest, got);
            rows += book.Count;
            keys += got.ChunkKeys.Length;
            nonZero += got.ChunkKeys.Count(k => k != 0);
            windows += got.WindowKeys.Length;
            hashed += got.LineHashes.Count(h => h != 0);
        }
        string hex = Convert.ToHexString(digest.GetHashAndReset()).ToLowerInvariant();
        Console.WriteLine($"fuzz: {books} books, {rows} rows, {keys} keys ({nonZero} embedded), {windows} window keys, {hashed} line hashes, {sw.Elapsed.TotalSeconds:F1} s, digest {hex}");
        if (books == 100_000 && seed == 1 && hex != FuzzDigest)
        {
            Console.WriteLine($"FAIL the columns changed: digest {hex}, the Rust-checked chunker's {FuzzDigest}");
            return 1;
        }
        return 0;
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

    /// <summary>The store over a whole library against the chunker's columns of every book.</summary>
    public static int RunLibrary(IChunkKeyLibrary library, string storePath, string identity)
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

        using var digest = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);
        long rows = 0, keys = 0, windows = 0, csharpTicks = 0, readTicks = 0, rangeTicks = 0, windowTicks = 0;
        int badRows = 0, printed = 0, reads = 0;
        var readMs = new List<double>();
        var rnd = new Random(11);
        foreach (long book in library.BookIds())
        {
            var bookRows = library.RowsOfBook(book);
            long t0 = Stopwatch.GetTimestamp();
            var expected = OtzariaChunker.BookColumns(bookRows);
            csharpTicks += Stopwatch.GetTimestamp() - t0;
            Digest(digest, expected);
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
        Console.WriteLine($"compute, one thread: {csharpTicks * f / 1000:F1} s; columns digest {Convert.ToHexString(digest.GetHashAndReset()).ToLowerInvariant()}");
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
