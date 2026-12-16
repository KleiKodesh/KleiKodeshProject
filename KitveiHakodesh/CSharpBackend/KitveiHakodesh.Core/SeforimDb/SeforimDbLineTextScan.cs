using System;
using System.Collections.Generic;
using System.Threading;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The in-book / commentary search's fallback, natively: every occurrence of a query
    /// as a SUBSTRING of a line's text, with the SAME normalization the frontend's search
    /// and highlighter use (vue-frontend/src/utils/hebrewTextProcessing.ts:
    /// stripHtmlForSearch + removeDiacriticsForSearch) — tags skipped, an entity one
    /// character, Hebrew diacritics dropped, the maqaf a space, quote marks folded. The
    /// counts per line must equal the frontend's, because Enter walks occurrences by number.
    ///
    /// One pass per line: the HTML is walked once and each kept character feeds a KMP
    /// automaton; no stripped copy is built and nothing is kept past the call. A query of several
    /// words (in order, next to each other: <see cref="PhraseWords"/>) gathers the line's text in the
    /// matcher's reused buffer first. The page's side of it: vue-frontend searchPhrase.ts.
    /// </summary>
    public static class SeforimDbLineTextScan
    {
        /// <summary>A line holding the query, and how many times.</summary>
        public readonly struct LineHit
        {
            public LineHit(int lineIndex, int lineId, int count) { LineIndex = lineIndex; LineId = lineId; Count = count; }
            public int LineIndex { get; }
            public int LineId { get; }
            public int Count { get; }
        }

        /// <summary>The query as the search compares it: diacritics dropped, maqaf a space, quotes folded.</summary>
        public static string NormalizeQuery(string query)
        {
            var sb = new System.Text.StringBuilder(query.Length);
            foreach (char c in query.Trim())
            {
                if (IsIgnoredMark(c)) continue;
                sb.Append(FoldChar(c));
            }
            return sb.ToString();
        }

        /// <summary>
        /// A plain query's words, normalized: matched IN ORDER, each directly after the previous (only spaces,
        /// punctuation, an entity or a line-breaking tag between them). Punctuation on the sides where words meet is
        /// dropped; the query's outer ends stay as typed. Mirror of searchPhraseWords (vue-frontend searchPhrase.ts).
        /// </summary>
        public static string[] PhraseWords(string query)
        {
            string needle = NormalizeQuery(query).Trim();
            if (needle.Length == 0) return Array.Empty<string>();
            string[] tokens = needle.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (tokens.Length == 1) return tokens;
            var words = new List<string>(tokens.Length);
            for (int i = 0; i < tokens.Length; i++)
            {
                string token = tokens[i];
                int start = 0, end = token.Length;
                if (i > 0) while (start < end && !IsWordCharacter(token[start])) start++;
                // a geresh that closes a word belongs to it (an abbreviation)
                if (i < tokens.Length - 1) while (end > start && !IsWordCharacter(token[end - 1]) && token[end - 1] != '\'') end--;
                bool hasLetter = false;
                for (int at = start; at < end && !hasLetter; at++) hasLetter = IsWordCharacter(token[at]);
                if (hasLetter) words.Add(token.Substring(start, end - start));
            }
            return words.Count > 0 ? words.ToArray() : new[] { needle };
        }

        private static bool IsWordCharacter(char c) => char.IsLetter(c) || char.IsNumber(c);

        /// <summary>Tags that end a line of text (inline tags separate nothing).</summary>
        private static readonly HashSet<string> LineBreakTags = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "br", "p", "div", "li", "ul", "ol", "tr", "td", "th", "table", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "blockquote", "dd", "dt",
        };

        private static bool IsLineBreakTag(string html, int open, int close)
        {
            int start = open + 1;
            if (start < close && html[start] == '/') start++;
            int end = start;
            while (end < close && char.IsAsciiLetterOrDigit(html[end])) end++;
            return end > start && LineBreakTags.Contains(html.Substring(start, end - start));
        }

        /// <summary>A matcher for one query, reusable across lines: one normalized needle (a KMP pass, nothing
        /// buffered), or several words next to each other (<see cref="PhraseWords"/>: the line's text is gathered, then read).</summary>
        public sealed class Matcher
        {
            private readonly string[]? _words;      // several words; null: the one needle
            private char[] _text = Array.Empty<char>();
            private int _length;
            private readonly List<int> _breaks = new List<int>();   // text positions a line-breaking tag stands before, ascending
            private readonly string _needle;
            private readonly int[] _fail;
            private int _state;
            public int Count { get; private set; }

            public Matcher(string normalizedNeedle)
            {
                _needle = normalizedNeedle;
                _fail = BuildFailure(normalizedNeedle);
            }

            /// <summary>A matcher of a plain query's words (<see cref="PhraseWords"/>).</summary>
            public Matcher(string[] words) : this(string.Join(" ", words))
            {
                if (words.Length > 1) { _words = words; _text = new char[1024]; }
            }

            private Matcher(string normalizedNeedle, int[] fail, string[]? words)
            {
                _needle = normalizedNeedle; _fail = fail; _words = words;
                if (words != null) _text = new char[1024];
            }

            /// <summary>A matcher of the same needle sharing the built failure table, with its own state:
            /// one per thread when pieces are scanned in parallel (the state is not thread-safe).</summary>
            public Matcher CloneForThread() => new Matcher(_needle, _fail, _words);

            public bool IsEmpty => _needle.Length == 0;

            public void Reset() { _state = 0; Count = 0; _length = 0; _breaks.Clear(); }

            /// <summary>Feeds one normalized character.</summary>
            public void Feed(char c)
            {
                if (_words != null)
                {
                    if (_length == _text.Length) Array.Resize(ref _text, _length * 2);
                    _text[_length++] = c;
                    return;
                }
                while (_state > 0 && _needle[_state] != c) _state = _fail[_state - 1];
                if (_needle[_state] == c) _state++;
                if (_state == _needle.Length)
                {
                    Count++;
                    // Occurrences never overlap: the page marks them so, and Enter walks the marks by number.
                    _state = 0;
                }
            }

            /// <summary>A line-breaking tag stands here.</summary>
            public void FeedLineBreak() { if (_words != null) _breaks.Add(_length); }

            /// <summary>The line is fed: counts the phrases (a single needle was counted while fed).</summary>
            public void Finish()
            {
                if (_words == null) return;
                ReadOnlySpan<char> text = _text.AsSpan(0, _length);
                ReadOnlySpan<char> first = _words[0].AsSpan();
                int from = 0;
                while (from < text.Length)
                {
                    int at = text.Slice(from).IndexOf(first);
                    if (at < 0) return;
                    at += from;
                    int end = PhraseEnd(text, at + first.Length);
                    if (end >= 0) Count++;
                    from = end < 0 ? at + 1 : end;
                }
            }

            /// <summary>Where the words after the first end, read from the first word's end; -1 when they do not follow.</summary>
            private int PhraseEnd(ReadOnlySpan<char> text, int position)
            {
                for (int w = 1; w < _words!.Length; w++)
                {
                    bool separated = false;
                    for (; ; position++)
                    {
                        if (_breaks.Count > 0 && _breaks.BinarySearch(position) >= 0) separated = true;
                        if (position >= text.Length) return -1;
                        char c = text[position];
                        if (IsWordCharacter(c)) break;
                        // a quote mark alone does not part two words (it stands inside an abbreviation)
                        if (c != '"' && c != '\'') separated = true;
                    }
                    if (!separated || !text.Slice(position).StartsWith(_words[w].AsSpan())) return -1;
                    position += _words[w].Length;
                }
                return position;
            }

            private static int[] BuildFailure(string p)
            {
                var fail = new int[p.Length];
                for (int i = 1, k = 0; i < p.Length; i++)
                {
                    while (k > 0 && p[i] != p[k]) k = fail[k - 1];
                    if (p[i] == p[k]) k++;
                    fail[i] = k;
                }
                return fail;
            }
        }

        /// <summary>Occurrences of the matcher's needle in one line's HTML — the one-pass walk.</summary>
        public static int CountIn(string html, Matcher matcher)
        {
            matcher.Reset();
            int i = 0, length = html.Length;
            while (i < length)
            {
                char ch = html[i];
                if (ch == '<')
                {
                    int close = html.IndexOf('>', i + 1);
                    if (close < 0) break;
                    if (IsLineBreakTag(html, i, close)) matcher.FeedLineBreak();
                    i = close + 1;
                    continue;
                }
                if (ch == '>') { i++; continue; }   // a stray '>' outside a tag: dropped
                if (ch == '&')
                {
                    // An entity only when a ';' follows within 12 chars with no whitespace or tag.
                    int entityEnd = -1;
                    for (int j = i + 1; j < length && j <= i + 12; j++)
                    {
                        char c = html[j];
                        if (c == ';') { entityEnd = j; break; }
                        if (c == ' ' || c == '\t' || c == '\n' || c == '<') break;
                    }
                    if (entityEnd >= 0)
                    {
                        matcher.Feed(QuoteEntity(html, i, entityEnd - i + 1));
                        i = entityEnd + 1;
                        continue;
                    }
                    matcher.Feed('&');
                    i++;
                    continue;
                }
                if (!IsIgnoredMark(ch)) matcher.Feed(FoldChar(ch));
                i++;
            }
            matcher.Finish();
            return matcher.Count;
        }

        /// <summary>
        /// A line's HTML as the plain text the search reads: tags and other entities become a space (words never
        /// merge across them), diacritics and cantillation dropped, quotes / maqaf / presentation forms folded as in
        /// <see cref="CountIn"/>. The query language matches this, so pointed text matches a typed query.
        /// </summary>
        public static string SearchText(string html)
        {
            var sb = new System.Text.StringBuilder(html.Length);
            int i = 0, length = html.Length;
            while (i < length)
            {
                char ch = html[i];
                if (ch == '<')
                {
                    int close = html.IndexOf('>', i + 1);
                    if (close < 0) break;
                    sb.Append(' ');
                    i = close + 1;
                    continue;
                }
                if (ch == '>') { i++; continue; }
                if (ch == '&')
                {
                    int entityEnd = -1;
                    for (int j = i + 1; j < length && j <= i + 12; j++)
                    {
                        char c = html[j];
                        if (c == ';') { entityEnd = j; break; }
                        if (c == ' ' || c == '\t' || c == '\n' || c == '<') break;
                    }
                    if (entityEnd >= 0)
                    {
                        char folded = QuoteEntity(html, i, entityEnd - i + 1);
                        sb.Append(folded == '\0' ? ' ' : folded);
                        i = entityEnd + 1;
                        continue;
                    }
                }
                if (!IsIgnoredMark(ch)) sb.Append(FoldChar(ch));
                i++;
            }
            return sb.ToString();
        }

        /// <summary>Plain text (no markup: a PDF page) as the search reads it - diacritics dropped, quotes / maqaf /
        /// presentation forms folded as in <see cref="CountIn"/>. Matched with a <see cref="Matcher"/> of
        /// <see cref="NormalizeQuery"/>.</summary>
        public static string PlainSearchText(string text)
        {
            var sb = new System.Text.StringBuilder(text.Length);
            foreach (char ch in text)
                if (!IsIgnoredMark(ch)) sb.Append(FoldChar(ch));
            return sb.ToString();
        }

        /// <summary>Occurrences of the matcher's needle in text already read by <see cref="PlainSearchText"/>.</summary>
        public static int CountInPlain(string searchText, Matcher matcher)
        {
            matcher.Reset();
            foreach (char ch in searchText) matcher.Feed(ch);
            matcher.Finish();
            return matcher.Count;
        }

        /// <summary>Hebrew diacritics and cantillation dropped by the search (the maqaf is kept).</summary>
        private static bool IsIgnoredMark(char c) => c >= '֑' && c <= 'ׇ' && c != '־';

        /// <summary>Maqaf → space; every double-quote glyph → '"'; every single-quote glyph → '\''.</summary>
        private static char FoldChar(char c)
        {
            switch (c)
            {
                case '־': return ' ';
                case '"': case '״': case '“': case '”': case '„': return '"';
                case '\'': case '׳': case '‘': case '’': case '‚': case '`': return '\'';
                // Hebrew presentation forms (U+FB1D-FB4E: a letter with its dagesh or dot in ONE code point, as some
                // libraries store the Bible text) read as the plain letter, so a typed query matches them.
                case '\uFB1D': return '\u05D9';
                case '\uFB20': return '\u05E2';
                case '\uFB21': return '\u05D0';
                case '\uFB22': return '\u05D3';
                case '\uFB23': return '\u05D4';
                case '\uFB24': return '\u05DB';
                case '\uFB25': return '\u05DC';
                case '\uFB26': return '\u05DD';
                case '\uFB27': return '\u05E8';
                case '\uFB28': return '\u05EA';
                case '\uFB2A': return '\u05E9';
                case '\uFB2B': return '\u05E9';
                case '\uFB2C': return '\u05E9';
                case '\uFB2D': return '\u05E9';
                case '\uFB2E': return '\u05D0';
                case '\uFB2F': return '\u05D0';
                case '\uFB30': return '\u05D0';
                case '\uFB31': return '\u05D1';
                case '\uFB32': return '\u05D2';
                case '\uFB33': return '\u05D3';
                case '\uFB34': return '\u05D4';
                case '\uFB35': return '\u05D5';
                case '\uFB36': return '\u05D6';
                case '\uFB38': return '\u05D8';
                case '\uFB39': return '\u05D9';
                case '\uFB3A': return '\u05DA';
                case '\uFB3B': return '\u05DB';
                case '\uFB3C': return '\u05DC';
                case '\uFB3E': return '\u05DE';
                case '\uFB40': return '\u05E0';
                case '\uFB41': return '\u05E1';
                case '\uFB43': return '\u05E3';
                case '\uFB44': return '\u05E4';
                case '\uFB46': return '\u05E6';
                case '\uFB47': return '\u05E7';
                case '\uFB48': return '\u05E8';
                case '\uFB49': return '\u05E9';
                case '\uFB4A': return '\u05EA';
                case '\uFB4B': return '\u05D5';
                case '\uFB4C': return '\u05D1';
                case '\uFB4D': return '\u05DB';
                case '\uFB4E': return '\u05E4';
                default: return c;
            }
        }

        /// <summary>A quote entity becomes the folded quote; any other entity one sentinel char.</summary>
        private static char QuoteEntity(string html, int start, int count)
        {
            // &quot; &#34; &#x22; → '"'   &apos; &#39; &#x27; → '\''  (case-insensitive)
            string e = html.Substring(start, count).ToLowerInvariant();
            switch (e)
            {
                case "&quot;": case "&#34;": case "&#x22;": return '"';
                case "&apos;": case "&#39;": case "&#x27;": return '\'';
                default: return '\0';
            }
        }

        /// <summary>A hit with its book, for a scan over several books' ranges.</summary>
        public readonly struct RangeHit
        {
            public RangeHit(int bookId, int lineIndex, int lineId, int count) { BookId = bookId; LineIndex = lineIndex; LineId = lineId; Count = count; }
            public int BookId { get; }
            public int LineIndex { get; }
            public int LineId { get; }
            public int Count { get; }
        }

        /// <summary>Lines per piece of work: a book is read in pieces this long, two at a time.</summary>
        private const int PieceLines = 20000;
        /// <summary>At most this many reads run at once (the machine stays light).</summary>
        private const int Parallelism = 2;
        /// <summary>A book is read by listed indexes when its span holds this many times more lines than wanted.</summary>
        private const int SparseFactor = 4;

        /// <summary>
        /// Scans many (book, first, last) ranges — a commentary panel's lines — with ONE read
        /// per book over the span of its ranges, the hits filtered back to the exact ranges.
        /// Thousands of one-line ranges cost nothing extra. Output: books in first-seen order,
        /// each in reading order.
        /// </summary>
        /// <remarks><paramref name="matcher"/> is built once by the caller from the normalized query; each
        /// parallel piece takes its own <see cref="Matcher.CloneForThread"/>. <paramref name="ct"/> is checked
        /// before each piece and on every line read (a stale search stops at the service).</remarks>
        public static List<RangeHit> ScanRanges(SeforimDbQueries queries, IReadOnlyList<(int BookId, int FirstLineIndex, int LastLineIndex)> ranges, int versionId, Matcher matcher, CancellationToken ct)
        {
            var result = new List<RangeHit>();
            if (matcher.IsEmpty) return result;
            var bookOrder = new List<int>();
            var wanted = new Dictionary<int, List<(int First, int Last)>>();
            foreach (var (bookId, first, last) in ranges)
            {
                if (last < first) continue;
                if (!wanted.TryGetValue(bookId, out var list)) { list = new List<(int, int)>(); wanted[bookId] = list; bookOrder.Add(bookId); }
                list.Add((first, last));
            }
            // The work, read two pieces at a time: a book whose ranges cover most of its span is
            // read as a span cut into pieces; one whose ranges are a scattered few lines (a
            // commentary panel: hundreds of lines spread through a whole book) is read by the
            // listed line indexes instead, so the lines between them are never decoded.
            var pieces = new List<(int BookId, int First, int Last, List<int>? Indexes)>();
            // The merged text's scattered lines, from every book at once: ONE batched read for a
            // commentary panel's few hundred lines across a hundred books, not a read per book.
            var scattered = versionId == 0 ? new List<(int BookId, int LineIndex)>() : null;
            foreach (int bookId in bookOrder)
            {
                var list = wanted[bookId];
                list.Sort((a, b) => a.First.CompareTo(b.First));
                int spanFirst = list[0].First, spanLast = 0;
                long wantedLines = 0;
                foreach (var r in list) { if (r.Last > spanLast) spanLast = r.Last; wantedLines += r.Last - r.First + 1; }
                long spanLines = (long)spanLast - spanFirst + 1;
                if (wantedLines * SparseFactor < spanLines && scattered != null)
                {
                    foreach (var r in list) for (int li = r.First; li <= r.Last; li++) scattered.Add((bookId, li));
                }
                else if (wantedLines * SparseFactor < spanLines)
                {
                    var indexes = new List<int>((int)wantedLines);
                    foreach (var r in list) for (int li = r.First; li <= r.Last; li++) indexes.Add(li);
                    for (int at = 0; at < indexes.Count; at += PieceLines)
                        pieces.Add((bookId, 0, 0, indexes.GetRange(at, Math.Min(PieceLines, indexes.Count - at))));
                }
                else
                {
                    for (int at = spanFirst; at <= spanLast; at += PieceLines)
                        pieces.Add((bookId, at, Math.Min(spanLast, at + PieceLines - 1), null));
                }
            }
            // The scattered lines: one batched read, matched as they come.
            var scatteredHits = new Dictionary<(int BookId, int LineIndex), LineHit>();
            if (scattered != null && scattered.Count > 0)
            {
                ct.ThrowIfCancellationRequested();
                queries.ForEachLineByBookIndexes(scattered, (id, bookId, lineIndex, content) =>
                {
                    ct.ThrowIfCancellationRequested();
                    int count = CountIn(content, matcher);
                    if (count > 0) scatteredHits[(bookId, lineIndex)] = new LineHit(lineIndex, checked((int)id), count);
                });
            }
            var hitsPerPiece = new List<LineHit>[pieces.Count];
            System.Threading.Tasks.Parallel.For(0, pieces.Count, new System.Threading.Tasks.ParallelOptions { MaxDegreeOfParallelism = Parallelism, CancellationToken = ct }, i =>
            {
                ct.ThrowIfCancellationRequested();
                var (bookId, first, last, indexes) = pieces[i];
                var pieceMatcher = matcher.CloneForThread();
                hitsPerPiece[i] = indexes == null
                    ? Scan(queries, bookId, first, last, versionId, pieceMatcher, ct)
                    : ScanIndexes(queries, bookId, indexes, versionId, pieceMatcher, ct);
            });
            // The scattered hits in the order they were asked for, then the pieces' hits filtered
            // back to the exact ranges.
            if (scattered != null)
                foreach (var (bookId, lineIndex) in scattered)
                    if (scatteredHits.TryGetValue((bookId, lineIndex), out var hit))
                        result.Add(new RangeHit(bookId, hit.LineIndex, hit.LineId, hit.Count));
            for (int i = 0; i < pieces.Count; i++)
            {
                int bookId = pieces[i].BookId;
                var list = wanted[bookId];
                int cursor = 0;
                foreach (var hit in hitsPerPiece[i])
                {
                    while (cursor < list.Count && list[cursor].Last < hit.LineIndex) cursor++;
                    if (cursor == list.Count) break;
                    if (list[cursor].First <= hit.LineIndex) result.Add(new RangeHit(bookId, hit.LineIndex, hit.LineId, hit.Count));
                }
            }
            return result;
        }

        /// <summary>Like <see cref="Scan"/> for a sparse list of line indexes (ascending).</summary>
        private static List<LineHit> ScanIndexes(SeforimDbQueries queries, int bookId, IReadOnlyList<int> lineIndexes, int versionId, Matcher matcher, CancellationToken ct)
        {
            var hits = new List<LineHit>();
            if (matcher.IsEmpty || lineIndexes.Count == 0) return hits;
            queries.ForEachLineByIndexes(bookId, lineIndexes, versionId, (id, lineIndex, content) =>
            {
                ct.ThrowIfCancellationRequested();
                int count = CountIn(content, matcher);
                if (count > 0) hits.Add(new LineHit(lineIndex, id, count));
            });
            return hits;
        }

        /// <summary>
        /// Scans the lines of [firstLineIndex, lastLineIndex] of a book (through a version's
        /// overlay when versionId > 0) and returns the lines holding the query, in reading order.
        /// </summary>
        private static List<LineHit> Scan(SeforimDbQueries queries, int bookId, int firstLineIndex, int lastLineIndex, int versionId, Matcher matcher, CancellationToken ct)
        {
            var hits = new List<LineHit>();
            if (matcher.IsEmpty || lastLineIndex < firstLineIndex) return hits;
            queries.ForEachLineInIndexRange(bookId, firstLineIndex, lastLineIndex, versionId, (id, lineIndex, content) =>
            {
                ct.ThrowIfCancellationRequested();
                int count = CountIn(content, matcher);
                if (count > 0) hits.Add(new LineHit(lineIndex, id, count));
            });
            return hits;
        }
    }
}
