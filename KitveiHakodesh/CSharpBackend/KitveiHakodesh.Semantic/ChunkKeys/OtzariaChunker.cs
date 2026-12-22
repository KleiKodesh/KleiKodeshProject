using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Semantic.ChunkKeys;

/// <summary>One <c>line_note</c> row of a book (engine chunker.rs <c>BookNote</c>).</summary>
/// <param name="LineIndex"><c>line.lineIndex</c> of the note's line.</param>
/// <param name="CharPos">UTF-16 offset in the stored line, an entity counting one; -1 if absent.</param>
/// <param name="HasMarker">The note has a marker in the line.</param>
/// <param name="Body">The body HTML as stored (zstd decoded).</param>
public sealed record ChunkKeyNote(long LineIndex, long CharPos, bool HasMarker, string Body);

/// <summary>One row of a book: a line's raw content as stored (zstd decoded, UTF-8, empty for NULL) and its
/// notes (<c>lineIndex, noteIndex</c> order).</summary>
public sealed record ChunkKeyRow(long LineId, byte[] Content, IReadOnlyList<ChunkKeyNote> Notes);

/// <summary>One book's columns as <c>BookChunkKeys</c> writes them. Row <c>r</c>'s Otzaria lines (newline pieces)
/// are <c>PieceOffsets[r] .. PieceOffsets[r + 1]</c>; per piece its <c>chunk_key</c> (0 = not embedded),
/// <c>line_hash</c>, <c>line_check</c>, and its <c>window_keys</c> <c>WindowKeys[WindowOffsets[p] .. WindowOffsets[p + 1]]</c>;
/// <c>TextHash</c> the book's <c>text_hash</c> (0 = none).</summary>
public sealed record ChunkKeyColumns(int[] PieceOffsets, ulong[] ChunkKeys, ulong[] LineHashes, uint[] LineChecks,
    int[] WindowOffsets, ulong[] WindowKeys, ulong TextHash);

/// <summary>
/// Otzaria's chunk keys per book line, ported step for step from the engine's Rust
/// (SeforimLibrarySearchEngine <c>semantic/seforim-vectors/src/chunker.rs</c> at app pin a0979552:
/// <c>book_column_values</c> = what <c>SeforimIndexWriter.BookChunkKeys</c> writes into the index's
/// <c>chunk_key</c> column). Each Rust function is cited by name. Strings are UTF-16 here where the Rust
/// works on UTF-8 bytes: every index the Rust takes is at an ASCII character or a char boundary, so the
/// UTF-16 positions mark the same places; counts of characters count Unicode scalars as the Rust does.
/// </summary>
public static class OtzariaChunker
{
    // ChunkerConfig::production (semantic_keys.rs production_chunking): only window 0 makes the chunk_key.
    private const int MinMeaningfulChars = 20;
    private const int ContextWindowLines = 2;
    private const int MaxChunkChars = 512;
    private const int MinEmbeddableChars = 5;
    private const string PassagePrefix = "[PASSAGE] ";

    /// <summary>ChunkerConfig::production().identity() (chunker.rs <c>ChunkerConfig::identity</c>).</summary>
    public static ulong ProductionIdentity { get; } = ComputeProductionIdentity();

    private static readonly UTF8Encoding Utf8 = new(false, false);

    /// <summary>chunker.rs <c>book_column_values</c>: each row's <c>chunk_key</c> values, one per newline piece
    /// of the book's lines, in order: the production key's <c>column_value</c> where the recipe embeds the line,
    /// 0 where it does not.</summary>
    public static ulong[][] BookChunkKeys(IReadOnlyList<ChunkKeyRow> rows)
    {
        var c = BookColumns(rows);
        var outRows = new ulong[rows.Count][];
        for (int r = 0; r < rows.Count; r++) outRows[r] = c.ChunkKeys[c.PieceOffsets[r]..c.PieceOffsets[r + 1]];
        return outRows;
    }

    /// <summary>Every column <c>BookChunkKeys</c> writes for a book (otzaria-semantic chunk_columns.rs
    /// <c>set_book_chunk_keys</c>: chunker.rs <c>book_line_columns</c> per line, <c>book_content_fingerprint</c>
    /// per book).</summary>
    public static ChunkKeyColumns BookColumns(IReadOnlyList<ChunkKeyRow> rows)
    {
        var lines = BookLines(rows, out ulong textHash);
        var pieceOffsets = new int[rows.Count + 1];
        foreach (var l in lines) pieceOffsets[l.Row + 1]++;
        for (int r = 0; r < rows.Count; r++) pieceOffsets[r + 1] += pieceOffsets[r];
        int n = lines.Count;
        var chunk = new ulong[n];
        var hash = new ulong[n];
        var check = new uint[n];
        var windowOffsets = new int[n + 1];
        var windows = new List<ulong>();
        int piece = 0, lastRow = -1;
        for (int i = 0; i < n; i++)
        {
            var line = lines[i];
            piece = line.Row == lastRow ? piece + 1 : 0;
            lastRow = line.Row;
            string? t = EmbeddedText(lines, i);
            chunk[i] = t == null ? 0 : ColumnValue(t);
            hash[i] = LineDedupHash(line.Text);
            check[i] = line.Check;
            if (piece <= byte.MaxValue) LongLineWindowKeys(line.Text, (byte)piece, windows);
            windowOffsets[i + 1] = windows.Count;
        }
        return new ChunkKeyColumns(pieceOffsets, chunk, hash, check, windowOffsets, windows.ToArray(), textHash);
    }

    /// <summary>One line of a book as Otzaria indexes it (chunker.rs <c>BookLine</c>).</summary>
    internal readonly record struct BookLine(int Row, string Text, ulong Section, uint Check);

    /// <summary>ChunkKey::of(text).column_value(): the first eight bytes of SHA-256(UTF-8), big-endian.</summary>
    internal static ulong ColumnValue(string embeddedText)
    {
        int max = Utf8.GetMaxByteCount(embeddedText.Length);
        byte[]? rented = max > 1024 ? System.Buffers.ArrayPool<byte>.Shared.Rent(max) : null;
        Span<byte> buf = rented ?? stackalloc byte[max];
        int n = Utf8.GetBytes(embeddedText, buf);
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(buf[..n], hash);
        if (rented != null) System.Buffers.ArrayPool<byte>.Shared.Return(rented);
        return BinaryPrimitives.ReadUInt64BigEndian(hash);
    }

    private static ulong ComputeProductionIdentity()
    {
        // min_meaningful, context, max_chunk, min_embeddable, chunking 2, embedding text 2, normalization 1,
        // then (version >= 2) window_chars 512, overlap 128, max windows 6: u64 LE each.
        ulong[] fields = { 20, 2, 512, 5, 2, 2, 1, 512, 128, 6 };
        var bytes = new byte[fields.Length * 8];
        for (int i = 0; i < fields.Length; i++) BinaryPrimitives.WriteUInt64LittleEndian(bytes.AsSpan(i * 8), fields[i]);
        return BinaryPrimitives.ReadUInt64LittleEndian(SHA256.HashData(bytes));
    }

    // ------------------------------------------------------------------------------------------------
    // Chunker::embedded_text (production: chunking 2, embedding text 2, normalization 1)
    // ------------------------------------------------------------------------------------------------

    internal static string? EmbeddedText(IReadOnlyList<BookLine> lines, int index)
    {
        string text = lines[index].Text;
        int charCount = ScalarCount(text.AsSpan().Trim());
        if (charCount < MinEmbeddableChars) return null;
        string embedding = charCount < MinMeaningfulChars ? BuildContextText(lines, index) : text;
        ReadOnlySpan<char> truncated = TruncateToChars(embedding.AsSpan().Trim(), MaxChunkChars);
        // normalization 1 = as supplied
        ReadOnlySpan<char> trimmed = truncated.Trim();
        if (trimmed.IsEmpty) return null;
        // EmbeddingTextRecipe::passage_text version 2: the role prefix before the trimmed text
        return string.Concat(PassagePrefix, trimmed);
    }

    /// <summary>chunker.rs <c>build_context_text</c> (not complete): the line and up to two neighbours on each
    /// side within its section, joined with spaces.</summary>
    private static string BuildContextText(IReadOnlyList<BookLine> lines, int index)
    {
        ulong section = lines[index].Section;
        int start = index;
        for (int k = 0; k < ContextWindowLines; k++)
        {
            if (start == 0 || lines[start - 1].Section != section) break;
            start--;
        }
        int end = index;
        for (int k = 0; k < ContextWindowLines; k++)
        {
            if (end + 1 >= lines.Count || lines[end + 1].Section != section) break;
            end++;
        }
        if (start == end) return lines[index].Text;
        var sb = new StringBuilder();
        for (int i = start; i <= end; i++)
        {
            if (i > start) sb.Append(' ');
            sb.Append(lines[i].Text);
        }
        return sb.ToString();
    }

    /// <summary>Unicode scalars in a span (a surrogate pair counts one, as Rust's <c>chars().count()</c>).</summary>
    internal static int ScalarCount(ReadOnlySpan<char> s)
    {
        int n = s.Length;
        for (int i = 0; i + 1 < s.Length; i++)
            if (char.IsHighSurrogate(s[i]) && char.IsLowSurrogate(s[i + 1])) { n--; i++; }
        return n;
    }

    /// <summary>chunker.rs <c>truncate_to_chars</c>: the first <paramref name="maxChars"/> scalars.</summary>
    internal static ReadOnlySpan<char> TruncateToChars(ReadOnlySpan<char> s, int maxChars)
    {
        int seen = 0;
        for (int i = 0; i < s.Length; i++)
        {
            if (seen == maxChars) return s[..i];
            if (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) i++;
            seen++;
        }
        return s;
    }

    // ------------------------------------------------------------------------------------------------
    // Book text: chunker.rs book_lines / book_lines_from (first_line 0)
    // ------------------------------------------------------------------------------------------------

    internal static List<BookLine> BookLines(IReadOnlyList<ChunkKeyRow> rows) => BookLines(rows, out _);

    /// <summary>chunker.rs <c>book_lines</c>, and the book's <c>textHash</c> (fingerprint.rs
    /// <c>book_content_fingerprint</c>: FNV-1a over the same joined text; 0 = none).</summary>
    internal static List<BookLine> BookLines(IReadOnlyList<ChunkKeyRow> rows, out ulong textHash) =>
        BookLinesFrom(rows, 0, out textHash);

    /// <summary>chunker.rs <c>book_lines_from</c>: rows further in their book, <c>rows[0]</c> at book line
    /// <paramref name="firstLine"/> (a BOM is stripped only at line 0; sections counted from <c>rows[0]</c>).</summary>
    internal static List<BookLine> BookLinesFrom(IReadOnlyList<ChunkKeyRow> rows, long firstLine, out ulong textHash)
    {
        var result = new List<BookLine>(rows.Count);
        textHash = 0;
        if (rows.Count == 0) return result;
        // The notes as the Rust takes them: every row's notes, in row order.
        var notes = new List<ChunkKeyNote>();
        foreach (var row in rows) notes.AddRange(row.Notes);
        bool hasNotes = notes.Count > 0;
        int nextNote = 0;
        long textLine = firstLine;
        bool firstRowBom = false, hasDataUri = false;
        var text = new StringBuilder();
        var rowOfLine = new List<int>(rows.Count);
        for (int r = 0; r < rows.Count; r++)
        {
            if (r > 0) text.Append('\n');
            string s = Utf8.GetString(rows[r].Content);
            if (hasNotes)
            {
                string rowText = r == 0 && firstLine == 0 && s.Length > 0 && s[0] == '\uFEFF' ? s[1..] : s;
                long nextLine = textLine + 1 + Count(rowText, '\n');
                Dictionary<long, List<ChunkKeyNote>>? bookNotes = null;
                while (nextNote < notes.Count && notes[nextNote].LineIndex < nextLine)
                {
                    var n = notes[nextNote];
                    if (n.LineIndex >= textLine)
                    {
                        bookNotes ??= new Dictionary<long, List<ChunkKeyNote>>();
                        if (!bookNotes.TryGetValue(n.LineIndex, out var list)) bookNotes[n.LineIndex] = list = new List<ChunkKeyNote>();
                        list.Add(n);
                    }
                    nextNote++;
                }
                string? rehydrated = bookNotes == null ? null : RehydrateRow(rowText, textLine, bookNotes);
                textLine = nextLine;
                s = rehydrated ?? rowText;
            }
            if (s.Contains("data:", StringComparison.Ordinal)) hasDataUri = true;
            firstRowBom |= r == 0 && firstLine == 0 && s.Length > 0 && s[0] == '\uFEFF';
            string prepared = StripDataUrisForIndex(s);
            int pieces = 1 + Count(prepared, '\n');
            for (int k = 0; k < pieces; k++) rowOfLine.Add(r);
            text.Append(prepared);
        }
        string all = text.ToString();
        int from = firstRowBom && hasDataUri ? 1 : 0;
        textHash = Fingerprint(all, from);
        ulong section = 0;
        int line = 0;
        while (line < rowOfLine.Count)
        {
            int nl = all.IndexOf('\n', from);
            int end = nl < 0 ? all.Length : nl;
            ReadOnlySpan<char> raw = all.AsSpan(from, end - from);
            if (raw.StartsWith("<h", StringComparison.Ordinal)) section++;
            result.Add(new BookLine(rowOfLine[line], NormalizeTextForIndexing(raw), section, LineCheck(raw)));
            line++;
            if (nl < 0) break;
            from = nl + 1;
        }
        return result;
    }

    private static int Count(string s, char c)
    {
        int n = 0;
        foreach (char x in s) if (x == c) n++;
        return n;
    }

    /// <summary>line_source.rs <c>strip_data_uris_for_index</c>: every <c>data:</c> with at least 64 payload
    /// characters is removed with its payload.</summary>
    internal static string StripDataUrisForIndex(string text)
    {
        const string Scheme = "data:";
        const int MinPayload = 64;
        static bool IsPayload(char c) => char.IsAsciiLetterOrDigit(c) || c is '+' or '/' or ';' or ',' or '=' or '.' or '-';
        int matchStart = text.IndexOf(Scheme, StringComparison.Ordinal);
        if (matchStart < 0) return text;
        StringBuilder? sb = null;
        int copiedUpTo = 0;
        while (true)
        {
            int end = matchStart + Scheme.Length;
            while (end < text.Length && IsPayload(text[end])) end++;
            if (end - matchStart - Scheme.Length >= MinPayload)
            {
                sb ??= new StringBuilder(text.Length);
                sb.Append(text, copiedUpTo, matchStart - copiedUpTo);
                copiedUpTo = end;
            }
            int next = text.IndexOf(Scheme, end, StringComparison.Ordinal);
            if (next < 0) break;
            matchStart = next;
        }
        if (copiedUpTo == 0) return text;
        sb!.Append(text, copiedUpTo, text.Length - copiedUpTo);
        return sb.ToString();
    }

    private const ulong FnvOffset = 0xcbf29ce484222325;
    private const ulong FnvPrime = 0x100000001b3;

    /// <summary>fingerprint.rs <c>book_content_fingerprint</c> after the read: FNV-1a over the UTF-8 of the joined
    /// text, its BOM skipped (<paramref name="skipChars"/> 1) when the first row starts with one and a row holds
    /// <c>data:</c>; 0 (none) when nothing is left; a hash of 0 is 1.</summary>
    private static ulong Fingerprint(string all, int skipChars)
    {
        ulong h = FnvOffset;
        Span<byte> buf = stackalloc byte[4];
        long bytes = 0;
        foreach (var rune in all.AsSpan(skipChars).EnumerateRunes())
        {
            int n = rune.EncodeToUtf8(buf);
            for (int i = 0; i < n; i++) h = (h ^ buf[i]) * FnvPrime;
            bytes += n;
        }
        return bytes == 0 ? 0 : Math.Max(h, 1);
    }

    private static readonly uint[] CrcTable = MakeCrcTable();

    private static uint[] MakeCrcTable()
    {
        var t = new uint[256];
        for (uint i = 0; i < 256; i++)
        {
            uint c = i;
            for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320 ^ (c >> 1) : c >> 1;
            t[i] = c;
        }
        return t;
    }

    /// <summary>line_source.rs <c>line_check</c>: CRC-32 (IEEE) of the UTF-8 of the line as the indexing path handed it
    /// to the normalizer.</summary>
    internal static uint LineCheck(ReadOnlySpan<char> raw)
    {
        uint c = 0xFFFFFFFF;
        Span<byte> buf = stackalloc byte[4];
        foreach (var rune in raw.EnumerateRunes())
        {
            int n = rune.EncodeToUtf8(buf);
            for (int i = 0; i < n; i++) c = CrcTable[(c ^ buf[i]) & 0xFF] ^ (c >> 8);
        }
        return ~c;
    }

    /// <summary>search_engine.rs <c>line_dedup_hash</c>: FNV-1a over the line's Hebrew letters, ASCII letters / digits
    /// (lower-cased) and other alphanumerics (lower-cased, Rust's tables); 0 = fewer than 12 Hebrew letters; a hash of
    /// 0 is 1.</summary>
    internal static ulong LineDedupHash(string normalized)
    {
        ulong h = FnvOffset;
        int letters = 0;
        Span<byte> buf = stackalloc byte[4];
        void Feed(int cp, Span<byte> b)
        {
            int n = new Rune(cp).EncodeToUtf8(b);
            for (int i = 0; i < n; i++) h = (h ^ b[i]) * FnvPrime;
        }
        foreach (var rune in normalized.AsSpan().EnumerateRunes())
        {
            int c = rune.Value;
            if (c >= 0x05D0 && c <= 0x05EA) { letters++; Feed(c, buf); continue; }
            if (c < 128)
            {
                if (char.IsAsciiLetterOrDigit((char)c)) Feed(char.ToLowerInvariant((char)c), buf);
                continue;
            }
            if (!RustUnicode.IsAlphanumeric(c)) continue;
            if (c == 0x0130) { Feed('i', buf); Feed(0x0307, buf); }
            else Feed(RustUnicode.ToLower(c), buf);
        }
        if (letters < 12) return 0;
        return h == 0 ? 1 : h;
    }

    /// <summary>chunker.rs <c>book_line_columns</c> <c>window_keys</c>: the windows past the first of the line standing
    /// alone (Chunker::embedded_windows, production: a line of more than 512 characters), each as
    /// <c>window_column_value(key, piece, window)</c>.</summary>
    private static void LongLineWindowKeys(string text, byte piece, List<ulong> output)
    {
        var trimmed = text.AsSpan().Trim();
        if (ScalarCount(trimmed) <= MaxChunkChars) return; // n < min_meaningful or n <= max_chunk_chars: window 0 only
        var alone = new[] { new BookLine(0, text, 0, 0) };
        string? first = EmbeddedText(alone, 0);
        if (first == null) return;
        var chars = new List<int>(trimmed.Length);
        foreach (var r in trimmed.EnumerateRunes()) chars.Add(r.Value);
        var keys = new List<ulong> { ColumnValue(first) };
        var full = new List<string> { first };
        var spans = WindowSpans(chars, MaxChunkChars, WindowChars, WindowOverlapChars, MaxWindowsPerLine);
        var sb = new StringBuilder();
        for (int ordinal = 1; ordinal < spans.Count; ordinal++)
        {
            var (start, end) = spans[ordinal];
            sb.Clear();
            for (int k = start; k < end; k++) sb.Append(char.ConvertFromUtf32(chars[k]));
            var pieceText = sb.ToString().AsSpan().Trim();
            if (pieceText.IsEmpty) continue;
            string passage = string.Concat(PassagePrefix, pieceText);
            // ChunkKey equality is over all 16 bytes: compare the texts (same text = same key).
            if (full.Contains(passage)) continue;
            full.Add(passage);
            ulong key = ColumnValue(passage);
            output.Add((key & ~0xFFFFUL) | ((ulong)piece << 8) | (byte)ordinal);
        }
    }

    private const int WindowChars = 512;
    private const int WindowOverlapChars = 128;
    private const int MaxWindowsPerLine = 6;

    /// <summary>chunker.rs <c>window_spans</c> (over scalars).</summary>
    private static List<(int Start, int End)> WindowSpans(List<int> chars, int first, int length, int overlap, int maxWindows)
    {
        int n = chars.Count;
        var spans = new List<(int, int)> { (0, Math.Min(n, first)) };
        while (true)
        {
            var (previousStart, previousEnd) = spans[^1];
            if (previousEnd >= n || spans.Count >= maxWindows) break;
            int start = Math.Max(Math.Max(previousEnd - overlap, 0), previousStart + 1);
            if (chars[start - 1] != ' ')
                for (int at = start; at < previousEnd; at++)
                    if (chars[at] == ' ') { start = at + 1; break; }
            int end = Math.Min(n, start + length);
            if (end < n)
            {
                int from = start + length / 2;
                if (from <= end)
                    for (int at = end; at >= from; at--)
                        if (chars[at] == ' ') { end = at; break; }
            }
            spans.Add((start, end));
        }
        return spans;
    }

    // ------------------------------------------------------------------------------------------------
    // Footnotes put back (inline_notes.rs, as chunker.rs ports it)
    // ------------------------------------------------------------------------------------------------

    private const string JsSpace = @"[\t\n\x0B\x0C\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]";
    // (?-u:\b): an ASCII word boundary (a non-ASCII character is no word character).
    private const string B = @"(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]))";
    private const string TagI = "[iI]";
    private const string Class = "[cC][lL][aA][sS][sS]";
    private const string Footnote = "[fF][oO][oO][tT][nN][oO][tT][eE]";
    private const string Sup = "[sS][uU][pP]";
    private const RegexOptions Opts = RegexOptions.CultureInvariant | RegexOptions.Singleline;

    private static readonly Regex BodyRe = new(
        "<" + TagI + B + "[^>]*" + B + Class + JsSpace + "*=" + JsSpace + "*\"[^\"]*" + B + Footnote + B + "[^\"]*\"[^>]*>(.*?)</" + TagI + ">", Opts);
    private static readonly Regex SupRe = new("<" + Sup + B + "[^>]*>.*?</" + Sup + ">", Opts);
    private static readonly Regex MarkerRe = new(
        "<" + Sup + B + "[^>]*" + B + Footnote + "-[mM][aA][rR][kK][eE][rR]" + B + "[^>]*>.*?</" + Sup + ">", Opts);
    // `^` of the Rust (matched on the text after a marker) is `\G` at that position here.
    private static readonly Regex BodyStartRe = new(
        @"\G" + JsSpace + "*<" + TagI + B + "[^>]*" + B + Class + JsSpace + "*=" + JsSpace + "*\"[^\"]*" + B + Footnote + B, Opts);

    private static readonly string[] InlineTagNames =
    {
        "b", "i", "em", "strong", "u", "s", "strike", "span", "sup", "sub", "small", "big", "font", "del", "ins", "a",
        "abbr", "acronym", "cite", "code", "dfn", "kbd", "q", "samp", "tt", "var", "mark", "bdi", "bdo", "ruby", "rt", "rp",
    };

    private readonly record struct Range(int Start, int End);

    private readonly record struct Insertion(int At, bool SplitsChar) : IComparable<Insertion>
    {
        public int CompareTo(Insertion o) => At != o.At ? At.CompareTo(o.At) : SplitsChar.CompareTo(o.SplitsChar);
    }

    /// <summary>inline_notes.rs <c>rehydrate_row</c>.</summary>
    private static string? RehydrateRow(string row, long firstLine, Dictionary<long, List<ChunkKeyNote>> notes)
    {
        if (!row.Contains('\n'))
            return notes.TryGetValue(firstLine, out var ns) ? RehydrateInlineNotes(row, ns) : null;
        bool changed = false;
        string[] lines = row.Split('\n');
        for (int n = 0; n < lines.Length; n++)
        {
            if (!notes.TryGetValue(firstLine + n, out var ns)) continue;
            string? s = RehydrateInlineNotes(lines[n], ns);
            if (s != null) { changed = true; lines[n] = s; }
        }
        return changed ? string.Join('\n', lines) : null;
    }

    /// <summary>inline_notes.rs <c>has_rehydrated_body</c>.</summary>
    private static bool HasRehydratedBody(string html, List<Range> sups)
    {
        int s = 0;
        for (var m = BodyRe.Match(html); m.Success; m = m.NextMatch())
        {
            while (s < sups.Count && sups[s].End <= m.Index) s++;
            if (!(s < sups.Count && sups[s].Start <= m.Index)) return true;
        }
        return false;
    }

    /// <summary>inline_notes.rs <c>stripped_markers</c>.</summary>
    private static List<Range> StrippedMarkers(string html)
    {
        var list = new List<Range>();
        for (var m = MarkerRe.Match(html); m.Success; m = m.NextMatch())
        {
            int end = m.Index + m.Length;
            if (!BodyStartRe.IsMatch(html, end)) list.Add(new Range(m.Index, end));
        }
        return list;
    }

    /// <summary>inline_notes.rs <c>raw_insertion_point</c> (UTF-16 positions, as the stored offsets count).</summary>
    private static Insertion RawInsertionPoint(string html, long visible)
    {
        int len = html.Length;
        var endOfLine = new Insertion(len, false);
        long seen = 0;
        int i = 0;
        while (i < len && seen < visible)
        {
            char c = html[i];
            if (c == '<')
            {
                int close = html.IndexOf('>', i);
                if (close < 0) return endOfLine;
                i = close + 1;
                continue;
            }
            if (c == '&')
            {
                int end = html.IndexOf(';', i + 1);
                i = end >= 0 && end - i < 10 ? end + 1 : i + 1;
            }
            else
            {
                if (char.IsHighSurrogate(c) && i + 1 < len && char.IsLowSurrogate(html[i + 1]))
                {
                    if (seen + 1 == visible) return new Insertion(i, true);
                    seen++;
                    i += 2;
                }
                else i++;
            }
            seen++;
        }
        if (seen < visible) return endOfLine;
        return new Insertion(AfterInlineClosings(html, i), false);
    }

    private static bool AsciiEqualsIgnoreCase(ReadOnlySpan<char> a, string b)
    {
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++)
        {
            char x = a[i], y = b[i];
            if (x == y) continue;
            if (x < 128 && y < 128 && char.ToLowerInvariant(x) == char.ToLowerInvariant(y)) continue;
            return false;
        }
        return true;
    }

    private static bool IsListed(string[] names, ReadOnlySpan<char> name)
    {
        foreach (var n in names) if (AsciiEqualsIgnoreCase(name, n)) return true;
        return false;
    }

    /// <summary>inline_notes.rs <c>after_inline_closings</c>.</summary>
    private static int AfterInlineClosings(string html, int at)
    {
        while (string.CompareOrdinal(html, at, "</", 0, 2) == 0 && at + 2 <= html.Length)
        {
            int close = html.IndexOf('>', at);
            if (close < 0) break;
            var name = html.AsSpan(at + 2, close - at - 2).TrimEnd();
            if (!IsListed(InlineTagNames, name)) break;
            at = close + 1;
        }
        return at;
    }

    /// <summary>inline_notes.rs <c>only_tags_between</c>.</summary>
    private static bool OnlyTagsBetween(string html, int at, int end)
    {
        while (at < end)
        {
            if (html[at] != '<') return false;
            int close = html.IndexOf('>', at, end - at);
            if (close < 0) return false;
            at = close + 1;
        }
        return at == end;
    }

    /// <summary>inline_notes.rs <c>rehydrate_inline_notes</c>.</summary>
    private static string? RehydrateInlineNotes(string line, List<ChunkKeyNote> notes)
    {
        if (notes.Count == 0) return null;
        var sups = new List<Range>();
        for (var m = SupRe.Match(line); m.Success; m = m.NextMatch()) sups.Add(new Range(m.Index, m.Index + m.Length));
        if (HasRehydratedBody(line, sups)) return null;
        var markers = StrippedMarkers(line);
        int anchoredSeen = 0;
        (long CharPos, Insertion At)? previous = null;
        var inserts = new List<(Insertion At, int Order)>(notes.Count);
        for (int order = 0; order < notes.Count; order++)
        {
            var note = notes[order];
            Range? marker = note.HasMarker && anchoredSeen < markers.Count ? markers[anchoredSeen] : null;
            Insertion at;
            if (note.CharPos >= 0)
            {
                at = RawInsertionPoint(line, note.CharPos);
                // sups.partition_point(|s| s.end <= at)
                int lo = 0, hi = sups.Count;
                while (lo < hi) { int mid = (lo + hi) >> 1; if (sups[mid].End <= at.At) lo = mid + 1; else hi = mid; }
                Range? inside = lo < sups.Count && sups[lo].Start < at.At ? sups[lo] : null;
                Range? emptyMarker = marker is { } mk && at.At <= mk.Start && OnlyTagsBetween(line, at.At, mk.Start) ? mk : null;
                var sup = inside ?? emptyMarker;
                if (sup is { } sp) at = new Insertion(AfterInlineClosings(line, sp.End), false);
            }
            else if (marker is { } mk2) at = new Insertion(mk2.End, false);
            else at = new Insertion(line.Length, false);
            if (note.CharPos >= 0)
            {
                if (previous is { } p && p.CharPos == note.CharPos && p.At.CompareTo(at) > 0) at = p.At;
                previous = (note.CharPos, at);
            }
            else previous = null;
            if (note.HasMarker) anchoredSeen++;
            inserts.Add((at, order));
        }
        inserts.Sort((a, b) => a.At.CompareTo(b.At) != 0 ? a.At.CompareTo(b.At) : a.Order.CompareTo(b.Order));
        var sb = new StringBuilder(line.Length + 64 * notes.Count);
        int last = 0;
        for (int n = 0; n < inserts.Count; n++)
        {
            var (insert, order) = inserts[n];
            sb.Append(line, last, insert.At - last);
            last = insert.At;
            if (insert.SplitsChar && (n == 0 || inserts[n - 1].At != insert)) sb.Append('\uFFFD');
            sb.Append("<i class=\"footnote\">").Append(notes[order].Body).Append("</i>");
            if (insert.SplitsChar && !(n + 1 < inserts.Count && inserts[n + 1].At == insert))
            {
                sb.Append('\uFFFD');
                if (insert.At < line.Length)
                    last += char.IsHighSurrogate(line[insert.At]) && insert.At + 1 < line.Length && char.IsLowSurrogate(line[insert.At + 1]) ? 2 : 1;
            }
        }
        sb.Append(line, last, line.Length - last);
        return sb.ToString();
    }

    // ------------------------------------------------------------------------------------------------
    // Line normalization (hebrew_query.rs normalize_text_for_indexing, LINE_TEXT_VERSION 4)
    // ------------------------------------------------------------------------------------------------

    /// <summary>hebrew_query.rs <c>normalize_text_for_indexing</c>: HTML stripped (breaking tags become a
    /// space), presentation forms folded, attached marks dropped, whitespace collapsed and trimmed.</summary>
    internal static string NormalizeTextForIndexing(ReadOnlySpan<char> input)
    {
        var n = new Normalizer(input.Length);
        ForEachHtmlStrippedPiece(input, ref n);
        return n.Out.ToString();
    }

    private ref struct Normalizer
    {
        public StringBuilder Out;
        private bool _pendingSpace;
        public Normalizer(int capacity) { Out = new StringBuilder(capacity); _pendingSpace = false; }

        public void Piece(ReadOnlySpan<char> piece)
        {
            foreach (char c in piece)
            {
                string? folded = FoldPresentationForm(c);
                if (folded != null) foreach (char f in folded) Push(f);
                else Push(c);
            }
        }

        private void Push(char c)
        {
            if (IsAttachedMark(c)) return;
            if (char.IsWhiteSpace(c))
            {
                if (Out.Length > 0) _pendingSpace = true;
            }
            else
            {
                if (_pendingSpace) { Out.Append(' '); _pendingSpace = false; }
                Out.Append(c);
            }
        }
    }

    private static bool IsAttachedMark(char c) =>
        c >= '\u0591' && c <= '\u05C7' && c != '\u05BE' && c != '\u05C0' && c != '\u05C3' && c != '\u05C6';

    private static bool IsWordMark(char c) => IsAttachedMark(c) || (c >= '\u0300' && c <= '\u036F') || c == '\uFB1E';

    private static bool IsInvisibleChar(char c) =>
        (c >= '\u200B' && c <= '\u200F') || (c >= '\u202A' && c <= '\u202E') || (c >= '\u2066' && c <= '\u2069') || c == '\uFEFF';

    /// <summary>hebrew_query.rs <c>fold_presentation_form</c>.</summary>
    private static string? FoldPresentationForm(char c) => c switch
    {
        '\uFB1D' => "\u05D9\u05B4",
        '\uFB1E' => "",
        '\uFB1F' => "\u05F2\u05B7",
        '\uFB20' => "\u05E2",
        '\uFB21' => "\u05D0",
        '\uFB22' => "\u05D3",
        '\uFB23' => "\u05D4",
        '\uFB24' => "\u05DB",
        '\uFB25' => "\u05DC",
        '\uFB26' => "\u05DD",
        '\uFB27' => "\u05E8",
        '\uFB28' => "\u05EA",
        '\uFB2A' => "\u05E9\u05C1",
        '\uFB2B' => "\u05E9\u05C2",
        '\uFB2C' => "\u05E9\u05BC\u05C1",
        '\uFB2D' => "\u05E9\u05BC\u05C2",
        '\uFB2E' => "\u05D0\u05B7",
        '\uFB2F' => "\u05D0\u05B8",
        '\uFB30' => "\u05D0\u05BC",
        '\uFB31' => "\u05D1\u05BC",
        '\uFB32' => "\u05D2\u05BC",
        '\uFB33' => "\u05D3\u05BC",
        '\uFB34' => "\u05D4\u05BC",
        '\uFB35' => "\u05D5\u05BC",
        '\uFB36' => "\u05D6\u05BC",
        '\uFB38' => "\u05D8\u05BC",
        '\uFB39' => "\u05D9\u05BC",
        '\uFB3A' => "\u05DA\u05BC",
        '\uFB3B' => "\u05DB\u05BC",
        '\uFB3C' => "\u05DC\u05BC",
        '\uFB3E' => "\u05DE\u05BC",
        '\uFB40' => "\u05E0\u05BC",
        '\uFB41' => "\u05E1\u05BC",
        '\uFB43' => "\u05E3\u05BC",
        '\uFB44' => "\u05E4\u05BC",
        '\uFB46' => "\u05E6\u05BC",
        '\uFB47' => "\u05E7\u05BC",
        '\uFB48' => "\u05E8\u05BC",
        '\uFB49' => "\u05E9\u05BC",
        '\uFB4A' => "\u05EA\u05BC",
        '\uFB4B' => "\u05D5\u05B9",
        '\uFB4C' => "\u05D1\u05BF",
        '\uFB4D' => "\u05DB\u05BF",
        '\uFB4E' => "\u05E4\u05BF",
        '\uFB4F' => "\u05D0\u05DC",
        _ => null,
    };

    private static readonly string[] SpaceEntities = { "&nbsp;", "&thinsp;", "&ensp;", "&emsp;" };

    private static int SpaceEntityLen(ReadOnlySpan<char> at)
    {
        foreach (var e in SpaceEntities) if (at.StartsWith(e, StringComparison.Ordinal)) return e.Length;
        return 0;
    }

    /// <summary>hebrew_query.rs <c>for_each_html_stripped_piece_at</c>.</summary>
    private static void ForEachHtmlStrippedPiece(ReadOnlySpan<char> text, ref Normalizer f)
    {
        if (text.IndexOfAny('<', '&') < 0)
        {
            f.Piece(text);
            return;
        }
        int copied = 0, i = 0;
        while (i < text.Length)
        {
            string replacement;
            int next;
            if (text[i] == '<')
            {
                int close = text[(i + 1)..].IndexOf('>');
                if (close >= 0)
                {
                    replacement = TagBreaksWord(text, i, i + 1 + close) ? " " : "";
                    next = i + close + 2;
                }
                else { replacement = "<"; next = i + 1; }
            }
            else if (text[i] == '&')
            {
                int len = SpaceEntityLen(text[i..]);
                if (len > 0) { replacement = " "; next = i + len; }
                else
                {
                    int j = i + 1, semi = -1;
                    while (j < text.Length)
                    {
                        if (text[j] == ';') { semi = j; break; }
                        if (text[j] == '&') { int l = SpaceEntityLen(text[j..]); j += l > 0 ? l : 1; }
                        else j++;
                    }
                    if (semi > i + 1) { replacement = ""; next = semi + 1; }
                    else { replacement = "&"; next = i + 1; }
                }
            }
            else
            {
                i++;
                continue;
            }
            if (copied < i) f.Piece(text[copied..i]);
            if (replacement.Length > 0) f.Piece(replacement);
            i = next;
            copied = next;
        }
        if (copied < text.Length) f.Piece(text[copied..]);
    }

    private static readonly string[] BreakingTagNames =
    {
        "address", "article", "aside", "blockquote", "br", "caption", "center", "dd", "div", "dl", "dt", "figcaption",
        "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre",
        "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
    };

    private static readonly string[] ScriptTagNames = { "sub", "sup" };

    /// <summary>hebrew_query.rs <c>tag_name</c>: (closing, name), or none.</summary>
    private static bool TagName(ReadOnlySpan<char> body, out bool closing, out ReadOnlySpan<char> name)
    {
        closing = body.Length > 0 && body[0] == '/';
        var rest = closing ? body[1..] : body;
        int len = 0;
        while (len < rest.Length && char.IsAsciiLetterOrDigit(rest[len])) len++;
        name = rest[..len];
        return len >= 1 && len <= 10;
    }

    private static bool IsHebrewLetter(char c) => c >= '\u05D0' && c <= '\u05EA';

    /// <summary>hebrew_query.rs <c>is_script_letter</c>.</summary>
    private static bool IsScriptLetter(char c)
    {
        string? folded = FoldPresentationForm(c);
        if (folded == null) return IsHebrewLetter(c);
        if (folded.Length == 0 || !IsHebrewLetter(folded[0])) return false;
        for (int i = 1; i < folded.Length; i++) if (!IsAttachedMark(folded[i])) return false;
        return true;
    }

    /// <summary>hebrew_query.rs <c>tag_breaks_word</c>.</summary>
    private static bool TagBreaksWord(ReadOnlySpan<char> source, int lt, int gt)
    {
        if (!TagName(source[(lt + 1)..gt], out bool closing, out var name)) return false;
        if (IsListed(BreakingTagNames, name)) return true;
        if (!IsListed(ScriptTagNames, name)) return false;
        int oLt, oGt;
        bool open;
        if (closing) open = ScriptOpenBefore(source, lt, out oLt, out oGt);
        else { open = true; oLt = lt; oGt = gt; }
        return !(open && IsWordInternalScript(source, oLt, oGt));
    }

    /// <summary>hebrew_query.rs <c>script_open_before</c>.</summary>
    private static bool ScriptOpenBefore(ReadOnlySpan<char> source, int lt, out int openLt, out int openGt)
    {
        openLt = openGt = 0;
        var before = TrimScriptContextEnd(source[..lt]);
        if (before.IsEmpty || !IsScriptLetter(before[^1])) return false;
        int f = TrimScriptFormattingEnd(before[..^1]).Length;
        int gt = f - 1;
        if (gt < 0 || source[gt] != '>') return false;
        int l = source[..gt].LastIndexOf('<');
        if (l < 0) return false;
        if (source[(l + 1)..gt].Contains('>')) return false;
        openLt = l;
        openGt = gt;
        return true;
    }

    /// <summary>hebrew_query.rs <c>is_inline_tag</c>.</summary>
    private static bool IsInlineTag(ReadOnlySpan<char> body) =>
        !(TagName(body, out _, out var n) && (IsListed(BreakingTagNames, n) || IsListed(ScriptTagNames, n)));

    private static bool IsScriptInvisible(char c) => IsInvisibleChar(c) || c == '\u034F' || c == '\uFB1E';

    private static ReadOnlySpan<char> TrimStart(ReadOnlySpan<char> s, Func<char, bool> p)
    {
        int i = 0;
        while (i < s.Length && p(s[i])) i++;
        return s[i..];
    }

    private static ReadOnlySpan<char> TrimEnd(ReadOnlySpan<char> s, Func<char, bool> p)
    {
        int e = s.Length;
        while (e > 0 && p(s[e - 1])) e--;
        return s[..e];
    }

    private static readonly Func<char, bool> ScriptInvisible = IsScriptInvisible;
    private static readonly Func<char, bool> WordMark = IsWordMark;

    /// <summary>hebrew_query.rs <c>trim_script_formatting_start</c>.</summary>
    private static ReadOnlySpan<char> TrimScriptFormattingStart(ReadOnlySpan<char> source)
    {
        while (true)
        {
            source = TrimStart(source, ScriptInvisible);
            if (source.IsEmpty || source[0] != '<') break;
            var body = source[1..];
            int gt = body.IndexOf('>');
            if (gt < 0) break;
            if (!IsInlineTag(body[..gt])) break;
            source = body[(gt + 1)..];
        }
        return source;
    }

    /// <summary>hebrew_query.rs <c>trim_script_formatting_end</c>.</summary>
    private static ReadOnlySpan<char> TrimScriptFormattingEnd(ReadOnlySpan<char> source)
    {
        while (true)
        {
            source = TrimEnd(source, ScriptInvisible);
            if (source.IsEmpty || source[^1] != '>') break;
            var body = source[..^1];
            int lt = body.LastIndexOf('<');
            if (lt < 0) break;
            if (body[(lt + 1)..].Contains('>') || !IsInlineTag(body[(lt + 1)..])) break;
            source = body[..lt];
        }
        return source;
    }

    /// <summary>hebrew_query.rs <c>trim_script_context_end</c>.</summary>
    private static ReadOnlySpan<char> TrimScriptContextEnd(ReadOnlySpan<char> source)
    {
        while (true)
        {
            var trimmed = TrimEnd(TrimScriptFormattingEnd(source), WordMark);
            if (trimmed.Length == source.Length) return source;
            source = trimmed;
        }
    }

    /// <summary>hebrew_query.rs <c>trim_script_context_start</c>.</summary>
    private static ReadOnlySpan<char> TrimScriptContextStart(ReadOnlySpan<char> source)
    {
        while (true)
        {
            var trimmed = TrimStart(TrimScriptFormattingStart(source), WordMark);
            if (trimmed.Length == source.Length) return source;
            source = trimmed;
        }
    }

    /// <summary>hebrew_query.rs <c>marks_footnote</c>.</summary>
    private static bool MarksFootnote(ReadOnlySpan<char> attributes)
    {
        const string Word = "footnote-marker";
        static bool IsWord(char c) => (c < 128 && char.IsAsciiLetterOrDigit(c)) || c == '_';
        int from = 0;
        while (from <= attributes.Length - Word.Length)
        {
            int i = -1;
            for (int k = from; k <= attributes.Length - Word.Length; k++)
                if (AsciiEqualsIgnoreCase(attributes.Slice(k, Word.Length), Word)) { i = k; break; }
            if (i < 0) return false;
            bool before = i > 0 && IsWord(attributes[i - 1]);
            bool after = i + Word.Length < attributes.Length && IsWord(attributes[i + Word.Length]);
            if (!before && !after) return true;
            from = i + Word.Length;
        }
        return false;
    }

    /// <summary>hebrew_query.rs <c>is_word_internal_script</c>.</summary>
    private static bool IsWordInternalScript(ReadOnlySpan<char> source, int lt, int gt)
    {
        if (!TagName(source[(lt + 1)..gt], out bool closing, out var name) || closing) return false;
        if (MarksFootnote(source[(lt + 1)..gt])) return false;
        var before = TrimScriptContextEnd(source[..lt]);
        if (before.IsEmpty || !IsScriptLetter(before[^1])) return false;
        var content = TrimScriptFormattingStart(source[(gt + 1)..]);
        if (content.IsEmpty || !IsScriptLetter(content[0])) return false;
        var rest = TrimScriptContextStart(content[1..]);
        if (rest.IsEmpty || rest[0] != '<') return false;
        var close = rest[1..];
        int closeGt = close.IndexOf('>');
        if (closeGt < 0) return false;
        if (!(TagName(close[..closeGt], out bool c2, out var n2) && c2 && AsciiEqualsIgnoreCase(n2, name.ToString()))) return false;
        var after = TrimScriptContextStart(close[(closeGt + 1)..]);
        return !after.IsEmpty && IsScriptLetter(after[0]);
    }
}
