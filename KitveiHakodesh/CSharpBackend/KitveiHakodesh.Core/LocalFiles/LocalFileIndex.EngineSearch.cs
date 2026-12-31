#nullable enable
using System.Text;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimDbCatalog;
using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.LocalFiles
{
    // SearchUnderFolders on the engine's documents index, step for step with the Lucene search:
    // the same query (per word: path trigrams or a path wildcard, OR the add-in name / alias
    // wildcards; folders, drive, exclusions), the same trigram re-check (PathContainsCheck), the
    // same ranking keys (FolderRankCollector) and the same order (keys, first matching folder,
    // then the path as path_sort_dv spelled it: the upper-cased path's UTF-8 bytes).
    // Lucene's per-segment doc-values and postings become the match columns the engine returns
    // with the search: the path and name shape columns, per word its name_seq positions, and one
    // presence bit set per match for the words in name_words / folder_words and the quoted keys.
    // EngineSearchView runs it under a read lock and reloads only under the write side: the
    // add-in / alias searches and the main search see one view (the reader reloads only when
    // told), so the addresses they return name the same documents.
    public sealed partial class LocalFileIndex
    {
        /// <summary>The engine index as the searches see it: one consistent view per search.
        /// <see cref="Frozen"/> keeps the current view (Lucene's _searchViewFrozen) while a
        /// rebuild deletes and re-adds.</summary>
        internal sealed class EngineSearchView : IDisposable
        {
            private readonly ReaderWriterLockSlim _lock = new ReaderWriterLockSlim();
            public DocumentsIndex Index { get; }
            public volatile bool Frozen;

            public EngineSearchView(DocumentsIndex index) => Index = index;

            /// <summary>RefreshSearchView: shows the last commit unless frozen.</summary>
            public void Refresh()
            {
                if (Frozen) return;
                RefreshBlocking();
            }

            /// <summary>Shows the last commit even while frozen (Lucene's MaybeRefreshBlocking after
            /// a write's commit: the build's own final swap, a live delta).</summary>
            public void RefreshBlocking()
            {
                _lock.EnterWriteLock();
                try { Index.Reload(); }
                finally { _lock.ExitWriteLock(); }
            }

            /// <summary>Count: the live documents of the latest view (unless frozen).</summary>
            public int Count()
            {
                Refresh();
                _lock.EnterReadLock();
                try { return checked((int)Index.Info().NumDocs); }
                finally { _lock.ExitReadLock(); }
            }

            /// <summary>SearchUnderFolders on the latest view, every step of it on that one view.</summary>
            public List<PathEntry> SearchUnderFolders(string input, char? drive, IReadOnlyCollection<string>? folders,
                IList<string>? excludedFolders, int limit, out int total, IReadOnlyCollection<string>? candidatePaths = null)
            {
                Refresh();
                _lock.EnterReadLock();
                try { return EngineSearchUnderFolders(Index, input, drive, folders, excludedFolders, limit, out total, candidatePaths); }
                finally { _lock.ExitReadLock(); }
            }

            /// <summary>The names whose folder under <paramref name="folder"/> (ends with a separator) no indexed path begins with.</summary>
            public List<string> WithoutPathsUnder(string folder, List<string> names)
            {
                Refresh();
                _lock.EnterReadLock();
                try { return names.Where(name => Index.Terms(FLD_PATH, FolderPrefix(folder + name), 1).Length == 0).ToList(); }
                finally { _lock.ExitReadLock(); }
            }

            public void Dispose() => _lock.Dispose();
        }

        private static List<PathEntry> EngineSearchUnderFolders(
            DocumentsIndex index, string input, char? drive, IReadOnlyCollection<string>? folders, IList<string>? excludedFolders,
            int limit, out int total, IReadOnlyCollection<string>? candidatePaths = null)
        {
            total = 0;
            var results = new List<PathEntry>();
            if (string.IsNullOrWhiteSpace(input) || (folders != null && folders.Count == 0)) return results;

            string[] words = input.Trim().Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);

            var must = new List<string>();
            var mustNot = new List<string>();
            // Words of 4+ chars: their trigrams can match a path that lacks the word itself,
            // so the path check re-checks those candidates. Narrowed by typing: every word
            // (set below), as no word clause runs in the engine.
            var checkWords = new List<string>();
            if (candidatePaths != null)
            {
                // Typing narrowed the last search: only its matches can match, so the engine reads
                // just those (one exact term each). The words are checked per match by the ranker
                // instead (path substring, add-in name, alias terms: the word clause below, exactly).
                must.Add("{\"type\":\"terms\",\"field\":\"" + FLD_PATH + "\",\"values\":[" + string.Join(",", candidatePaths.Select(JsonString)) + "]}");
            }
            // Typed file types ("pdf docx"): one required clause, a file holding any of them.
            var typeClauses = new List<string>();
            foreach (var word in candidatePaths != null ? Array.Empty<string>() : words)
            {
                string lower = word.ToLowerInvariant();
                if (Common.ShortSearchWordRule.IsWordStartOnly(lower))
                {
                    must.Add(WordStartQuery(lower));
                    continue;
                }
                var wordPattern = "*" + EscapeWildcard(lower) + "*";
                // Each word must appear somewhere in the path, the addin_name OR an alias term.
                string holdsWord = Bool(should: new[]
                {
                    EnginePathSubstringQuery(lower),
                    Wildcard(FLD_ADDIN_NAME, wordPattern),
                    Wildcard(FLD_ALIAS_TERMS, wordPattern),
                });
                if (LocalFileTypeWords.ExtensionOf(lower) != null)
                {
                    typeClauses.Add(holdsWord);   // checked by the ranker (HoldsFileType)
                    continue;
                }
                must.Add(holdsWord);
                if (lower.Length > 3) checkWords.Add(lower);
            }
            if (typeClauses.Count > 0) must.Add(Bool(should: typeClauses));

            var prefixes = new List<string>();
            if (folders != null)
            {
                // The folder any-of is ONE required clause.
                var anyFolder = new List<string>();
                foreach (var folder in folders)
                {
                    prefixes.Add(FolderPrefix(folder));
                    anyFolder.Add(Prefix(FLD_PATH, FolderPrefix(folder)));
                }
                must.Add(Bool(should: anyFolder));
            }
            if (drive.HasValue)
                must.Add(Prefix(FLD_PATH, char.ToLower(drive.Value) + ":"));
            if (excludedFolders != null)
                foreach (var excluded in excludedFolders)
                {
                    if (string.IsNullOrWhiteSpace(excluded)) continue;
                    string lower = excluded.ToLowerInvariant().Replace('/', '\\').TrimEnd('\\');
                    if (lower.Length == 0) continue;
                    // The folder itself and what lies under "folder\", never a sibling "folderBar".
                    mustNot.Add(EnginePathTermQuery(lower));
                    mustNot.Add(Prefix(FLD_PATH, lower + "\\"));
                }

            int cap = limit > 0 ? limit : folders != null ? MaterializeCap : int.MaxValue;

            // Per typed word, as match flags of the main search: whether the word reaches the doc
            // through addin_name / name_alias_terms (the file's own name) and through alias_terms
            // (a folder above it, Torat Emet).
            var lowerWords = Array.ConvertAll(words, w => w.ToLowerInvariant());

            if (candidatePaths != null)
            {
                checkWords.Clear();
                checkWords.AddRange(lowerWords.Where(w => LocalFileTypeWords.ExtensionOf(w) == null));
            }
            var ranker = new EngineFolderRanker(input, SeforimDbCatalogTextNormalizer.TokenizeQuery(input), prefixes,
                checkWords, lowerWords, wordsCheckedHere: candidatePaths != null);
            using (var matches = index.Search(Bool(must: must, mustNot: mustNot), ranker.RequestJson()))
            {
                ranker.Collect(matches);
                total = ranker.Count;
                foreach (var (entry, keys) in ranker.Top(cap))
                {
                    if (!entry.HasColumns || !entry.HasDate || (entry.Shape & ShapeStoredRead) != 0)
                    {
                        // Prefer the original-case add-in name; the lower-cased searchable copy is the fallback.
                        using var doc = JsonDocument.Parse(matches.Document(entry.Address));
                        results.Add(new PathEntry(StoredText(doc, FLD_PATH)!, StoredNumber(doc, FLD_DATE) ?? "0",
                            StoredText(doc, FLD_ADDIN_NAME_DISPLAY) ?? StoredText(doc, FLD_ADDIN_NAME) ?? "") { Keys = keys });
                        continue;
                    }
                    // The sort key lower-cases back to the path exactly (else ShapeStoredRead is set).
                    results.Add(new PathEntry(entry.Path,
                        entry.Date.ToString(System.Globalization.CultureInfo.InvariantCulture)) { Keys = keys });
                }
            }
            return results;
        }

        /// <summary>Docs with a word starting with <paramref name="lower"/>: the name and folder
        /// words, and the add-in name / alias terms (whole names: at their start or after a space).
        /// RULE (<see cref="Common.ShortSearchWordRule"/>): a typed word of 1-2 letters matches only
        /// the START of a word; 3+ letters match anywhere in the path. Never capped: a short word is
        /// fast by matching less (a term-dictionary range instead of a scan of every path).</summary>
        private static string WordStartQuery(string lower)
        {
            string afterSpace = "* " + EscapeWildcard(lower) + "*";
            return Bool(should: new[]
            {
                Prefix(FLD_NAME_WORDS, lower),
                Prefix(FLD_FOLDER_WORDS, lower),
                Prefix(FLD_ADDIN_NAME, lower),
                Wildcard(FLD_ADDIN_NAME, afterSpace),
                Prefix(FLD_ALIAS_TERMS, lower),
                Wildcard(FLD_ALIAS_TERMS, afterSpace),
            });
        }

        private static string StoredPath(DocumentMatches matches, ulong address)
        {
            using var doc = JsonDocument.Parse(matches.Document(address));
            return StoredText(doc, FLD_PATH) ?? "";
        }

        private static string? StoredText(JsonDocument doc, string field)
            => doc.RootElement.TryGetProperty(field, out var v) && v.GetArrayLength() > 0 ? v[0].GetString() : null;

        private static string? StoredNumber(JsonDocument doc, string field)
            => doc.RootElement.TryGetProperty(field, out var v) && v.GetArrayLength() > 0 ? v[0].GetRawText() : null;

        /// <summary>Docs whose path holds <paramref name="lowerWord"/>: words of 3+ chars by their
        /// trigrams (exact term lookups), shorter ones by a *word* wildcard (as PathSubstringQuery).</summary>
        private static string EnginePathSubstringQuery(string lowerWord)
        {
            if (lowerWord.Length < 3)
                return Wildcard(FLD_PATH, "*" + EscapeWildcard(lowerWord) + "*");
            var all = new List<string>();
            foreach (var trigram in PathTrigrams(lowerWord))
                all.Add("{\"type\":\"term\",\"field\":\"" + FLD_PATH_TRIGRAMS + "\",\"value\":" + JsonString(trigram) + "}");
            return Bool(must: all);
        }

        private static string Wildcard(string field, string pattern)
            => "{\"type\":\"wildcard\",\"field\":\"" + field + "\",\"pattern\":" + JsonString(pattern) + "}";

        private static string Prefix(string field, string value)
            => "{\"type\":\"prefix\",\"field\":\"" + field + "\",\"value\":" + JsonString(value) + "}";

        private static string Bool(IEnumerable<string>? must = null, IEnumerable<string>? should = null, IEnumerable<string>? mustNot = null)
        {
            var sb = new StringBuilder("{\"type\":\"bool\"");
            void List(string name, IEnumerable<string>? items)
            {
                if (items == null) return;
                sb.Append(",\"").Append(name).Append("\":[").Append(string.Join(",", items)).Append(']');
            }
            List("must", must);
            List("should", should);
            List("must_not", mustNot);
            return sb.Append('}').ToString();
        }

        /// <summary>
        /// FolderRankCollector over the engine's match columns: every match with its FULL catalog
        /// ranking keys, read from index data alone, then ordered (keys, first matching folder in
        /// the caller's order, then the path's sort key bytes). Nothing is capped while collecting.
        /// </summary>
        private sealed class EngineFolderRanker
        {
            internal struct Entry
            {
                public ulong Address;
                public bool HasColumns; // path and name shape columns present (Lucene: both doc-values)
                public bool HasDate;
                public string Path;     // the path column, or the stored path when the column is missing
                public byte[]? SortKey; // path_sort_dv: the upper-cased path's UTF-8 (null until an ordering tie needs it)
                public long Shape;
                public long Date;
                public int Root;        // first matching folder's index in the caller's order (0xFF = none)
                public RankKeys Keys;
            }

            private const int MaxWords = 64;

            private readonly List<string> _words = new List<string>();  // distinct, index = bit
            private readonly Dictionary<string, int> _wordIndex = new Dictionary<string, int>(StringComparer.Ordinal);
            private readonly int[][][] _tokenAlternatives;
            private readonly ulong _queryWordMask;
            private readonly int[] _countWord;
            private readonly int[] _countWanted;
            private readonly int _queryWordCount;
            private readonly int[] _orderWord;
            private readonly List<string> _quotedKeys;
            private readonly SeforimDbCatalogRankingKeys.ProximityScratch _proximity;
            private readonly bool _measureProximity;
            private readonly byte[][] _prefixKeys;            // each folder prefix as the sort key spells it
            private readonly List<string> _checkWords;         // PathContainsCheck's words (null list = no check)
            private readonly string[] _upperCheckWords;
            private readonly int[] _checkWordOf;              // check word -> its typed word (flags)
            private readonly string[] _lowerSearchWords;
            private readonly List<int> _typeWords = new List<int>();        // the typed words that are file types
            private readonly List<string> _extensions = new List<string>(); // their extensions
            private readonly byte[][] _upperSearchWords;
            private readonly ulong[] _searchWordBit;
            // Flags of the doc being collected: typed word w is bit 2w (own name), 2w + 1 (alias).
            private DocumentPresence _flags = null!;
            private int _doc;
            private bool OwnName(int w) => _flags.Holds(_doc, 2 * w);
            private bool Alias(int w) => _flags.Holds(_doc, 2 * w + 1);
            // The word clause's own add-in test (addin_name only), read when the ranker checks the words itself.
            private bool AddinName(int w) => _flags.Holds(_doc, 2 * _lowerSearchWords.Length + w);
            /// <summary>The engine matched no word clauses (a narrowed search): every word is checked here.</summary>
            private readonly bool _wordsCheckedHere;

            private readonly List<Entry> _entries = new List<Entry>();

            // Per doc.
            private readonly int[] _nameFreq;
            private readonly List<int>[] _positions;
            private readonly Func<int, List<int>> _positionsOfOrderWord;

            public int Count { get; private set; }

            public EngineFolderRanker(string query, List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, List<string> prefixes,
                List<string> checkWords, string[] lowerSearchWords, bool wordsCheckedHere = false)
            {
                _wordsCheckedHere = wordsCheckedHere;
                _prefixKeys = prefixes.Select(p => Encoding.UTF8.GetBytes(p.ToUpperInvariant())).ToArray();
                _checkWords = checkWords;
                _upperCheckWords = checkWords.Select(w => w.ToUpperInvariant()).ToArray();
                _lowerSearchWords = lowerSearchWords;
                for (int w = 0; w < lowerSearchWords.Length; w++)
                    if (LocalFileTypeWords.ExtensionOf(lowerSearchWords[w]) is { } extension) { _typeWords.Add(w); _extensions.Add(extension); }
                // checkWords are the typed words longer than 3 but file types, in order (any length when
                // wordsCheckedHere: the search was narrowed to the previous hits).
                _checkWordOf = new int[checkWords.Count];
                for (int w = 0, cw = 0; w < lowerSearchWords.Length && cw < _checkWordOf.Length; w++)
                    if (!_typeWords.Contains(w) && (wordsCheckedHere || lowerSearchWords[w].Length > 3)) _checkWordOf[cw++] = w;
                _upperSearchWords = new byte[_lowerSearchWords.Length][];
                _searchWordBit = new ulong[_lowerSearchWords.Length];
                for (int i = 0; i < _lowerSearchWords.Length; i++)
                {
                    _upperSearchWords[i] = Encoding.UTF8.GetBytes(_lowerSearchWords[i].ToUpperInvariant());
                    // The word as the index spells it: "bava-kamma" is the name words bava + kamma.
                    foreach (var word in SeforimDbCatalogTextNormalizer.Tokenize(LocalFileNameWords.SeparatorsToSpaces(_lowerSearchWords[i])))
                        _searchWordBit[i] |= Bit(WordIndex(word));
                }
                _tokenAlternatives = new int[tokens.Count][][];
                for (int t = 0; t < tokens.Count; t++)
                {
                    var alts = tokens[t].Alternatives;
                    _tokenAlternatives[t] = new int[alts.Length][];
                    for (int a = 0; a < alts.Length; a++)
                    {
                        _tokenAlternatives[t][a] = new int[alts[a].Length];
                        for (int w = 0; w < alts[a].Length; w++) _tokenAlternatives[t][a][w] = WordIndex(alts[a][w]);
                    }
                }
                // No VariantLookup: file keys match words literally.
                foreach (var word in SeforimDbCatalogRankingKeys.QueryWordSet(tokens, null))
                    _queryWordMask |= Bit(WordIndex(word));
                var counts = SeforimDbCatalogRankingKeys.QueryWordCounts(tokens);
                _countWord = new int[counts.Count];
                _countWanted = new int[counts.Count];
                int c = 0;
                foreach (var pair in counts)
                {
                    _countWord[c] = WordIndex(pair.Key);
                    _countWanted[c++] = pair.Value;
                    _queryWordCount += pair.Value;
                }
                var orderWords = SeforimDbCatalogRankingKeys.OrderWords(tokens);
                _orderWord = new int[orderWords.Count];
                for (int i = 0; i < orderWords.Count; i++) _orderWord[i] = WordIndex(orderWords[i]);
                _measureProximity = orderWords.Count >= 2;
                _proximity = new SeforimDbCatalogRankingKeys.ProximityScratch(orderWords);
                var quoted = SeforimDbCatalogTextNormalizer.GetQuotedAbbreviationKeys(query);
                _quotedKeys = quoted == null ? new List<string>() : new List<string>(quoted);

                _nameFreq = new int[_words.Count];
                _positions = new List<int>[_words.Count];
                for (int i = 0; i < _positions.Length; i++) _positions[i] = new List<int>();
                _positionsOfOrderWord = i => _positions[_orderWord[i]];
            }

            private int WordIndex(string word)
            {
                if (_wordIndex.TryGetValue(word, out int i)) return i;
                _wordIndex[word] = _words.Count;
                _words.Add(word);
                return _words.Count - 1;
            }

            // A word past the 64th never sets a bit: treated as absent (a 65-word query).
            private static ulong Bit(int index) => index < MaxWords ? 1UL << index : 0;

            private int BitWords => Math.Min(_words.Count, MaxWords);

            /// <summary>Columns: path, name_shape, date. Positions: name_seq per word. Presence, in
            /// order: name_words and folder_words per word (the first 64), quoted_keys per key. Flags: per typed word, addin_name or
            /// name_alias_terms contains it, then alias_terms contains it.</summary>
            public string RequestJson()
            {
                static string Term(string field, string value)
                    => "{\"field\":\"" + field + "\",\"value\":" + JsonString(value) + "}";
                var positions = _words.Select(w => Term(FLD_NAME_SEQ, w));
                var presence = new List<string>();
                for (int i = 0; i < BitWords; i++) { presence.Add(Term(FLD_NAME_WORDS, _words[i])); presence.Add(Term(FLD_FOLDER_WORDS, _words[i])); }
                presence.AddRange(_quotedKeys.Select(k => Term(FLD_QUOTED_KEYS, k)));
                var flags = new List<string>();
                foreach (var word in _lowerSearchWords)
                {
                    string pattern = "*" + EscapeWildcard(word) + "*";
                    flags.Add(Bool(should: new[] { Wildcard(FLD_ADDIN_NAME, pattern), Wildcard(FLD_NAME_ALIAS_TERMS, pattern) }));
                    flags.Add(Wildcard(FLD_ALIAS_TERMS, pattern));
                }
                if (_wordsCheckedHere)
                    foreach (var word in _lowerSearchWords)
                        flags.Add(Wildcard(FLD_ADDIN_NAME, "*" + EscapeWildcard(word) + "*"));
                return "{\"fast\":[\"" + FLD_PATH + "\",\"" + ENG_NAME_SHAPE + "\",\"" + FLD_DATE + "\"],\"positions\":["
                       + string.Join(",", positions) + "],\"presence\":[" + string.Join(",", presence)
                       + "],\"flags\":[" + string.Join(",", flags) + "]}";
            }

            /// <summary>Every match of the main query, in the engine's order (as Lucene collected in doc order).</summary>
            public void Collect(DocumentMatches matches)
            {
                int n = matches.Count;
                if (n == 0) return;
                var addresses = matches.Addresses();
                var paths = matches.Strings(0);
                var shapes = matches.Numbers(1);
                var dates = matches.Numbers(2);
                int shapeAt = 0, dateAt = 0;
                int words = _words.Count, bitWords = BitWords;
                var seq = new DocumentPositions[words];
                var seqAt = new int[words];
                for (int i = 0; i < words; i++) seq[i] = matches.Positions(i);
                var presence = matches.Presence();
                _flags = matches.Flags();
                int quotedAt = 2 * bitWords, quotedCount = _quotedKeys.Count;

                for (int d = 0; d < n; d++)
                {
                    // Positions arrive flattened per term: advance every word's cursor past this doc
                    // even when the doc is dropped below.
                    for (int i = 0; i < words; i++)
                    {
                        int cnt = (int)seq[i].Counts[d];
                        _positions[i].Clear();
                        for (int k = 0; k < cnt; k++) _positions[i].Add((int)seq[i].Values[seqAt[i] + k]);
                        seqAt[i] += cnt;
                    }
                    ulong address = addresses[d];
                    _doc = d;
                    // A missing column value: Lucene read 0 from absent doc-values and the stored
                    // fields for the path.
                    bool hasShape = shapes.Counts[d] > 0, hasDate = dates.Counts[d] > 0;
                    long shape = hasShape ? (long)shapes.Values[shapeAt] : 0;
                    long date = hasDate ? (long)dates.Values[dateAt] : 0;
                    shapeAt += (int)shapes.Counts[d];
                    dateAt += (int)dates.Counts[d];
                    bool hasPath = paths[d].Length > 0;
                    string path = hasPath ? paths[d][0] : StoredPath(matches, address);
                    bool fromSortKey = hasPath && hasShape && (shape & ShapeStoredRead) == 0;
                    // The check on the upper-cased string: for a doc read from the sort key it is
                    // the same as the sort key's bytes (the key round-trips, else the flag is set).
                    // Built only when a step reads it: most matches never need it.
                    string upperPath = fromSortKey && _checkWords.Count > 0 ? path.ToUpperInvariant() : "";
                    if (!PathContains(address, path, upperPath, fromSortKey)) continue;
                    bool isOfType = LocalFileTypeWords.IsOfType(path, _extensions);
                    if (!isOfType && !HoldsFileType(path)) continue;
                    byte[]? sortKey = null;

                    ulong inName = 0, inFolders = 0;
                    for (int i = 0; i < bitWords; i++)
                    {
                        if (presence.Holds(d, 2 * i)) inName |= 1UL << i;
                        if (presence.Holds(d, 2 * i + 1)) inFolders |= 1UL << i;
                    }
                    // name_seq holds the same words as name_words: no query word in the name
                    // means nothing to read there (Lucene skipped the postings then).
                    for (int i = 0; i < words; i++)
                    {
                        if (inName == 0) _positions[i].Clear();
                        _nameFreq[i] = _positions[i].Count;
                    }

                    long nameShape = inName == 0 ? 0 : shape;
                    int titleWords = (int)(nameShape & 0xFFFF);
                    int titleDistinct = (int)((nameShape >> 16) & 0xFFFF);
                    int distinctFound = PopCount(inName & _queryWordMask);
                    bool covered = titleDistinct > 0 && distinctFound == titleDistinct;

                    bool nameHoldsEveryWord = EveryToken(inName);
                    bool everyWordPlaced = false;
                    int partlyMatched = 0;
                    if (!nameHoldsEveryWord)
                        nameHoldsEveryWord = MeasureWordsInsideName(address, path, sortKey ??= SortKeyOf(path), fromSortKey, inName, inFolders, out partlyMatched, out everyWordPlaced);

                    var keys = new RankKeys
                    {
                        FileTypeMatch = isOfType,
                        IsLiteral = nameHoldsEveryWord || everyWordPlaced || EveryToken(inName | inFolders),
                        MatchesTitleOrAuthor = nameHoldsEveryWord,
                        WordsPartlyMatched = partlyMatched,
                        TitleCovered = covered,
                        TitleDistinctWords = distinctFound,
                        TitleLengthGap = Math.Abs(titleWords - _queryWordCount),
                        LeafCovered = covered,
                        WordsMatched = WordsMatched(),
                    };
                    for (int q = 0; q < quotedCount; q++)
                        if (presence.Holds(d, quotedAt + q)) { keys.QuotedFormMatch = true; break; }
                    if (_measureProximity) _proximity.Measure(_positionsOfOrderWord, ref keys);

                    int root = 0xFF;
                    for (int i = 0; i < _prefixKeys.Length; i++)
                        if (StartsWith(sortKey ??= SortKeyOf(path), _prefixKeys[i])) { root = Math.Min(i, 0xFF); break; }

                    // SortKey stays null until an ordering tie reads it (SortKeyOf in Top).
                    _entries.Add(new Entry { Address = address, HasColumns = hasPath && hasShape, HasDate = hasDate, Path = path, SortKey = sortKey, Shape = shape, Date = date, Root = root, Keys = keys });
                    Count++;
                }
            }

            /// <summary>path_sort_dv: the upper-cased path's UTF-8.</summary>
            private static byte[] SortKeyOf(string path) => Encoding.UTF8.GetBytes(path.ToUpperInvariant());

            private static ReadOnlySpan<byte> SortKeyOf(ref Entry entry) => entry.SortKey ??= SortKeyOf(entry.Path);

            /// <summary>PathContainsCheck: every check word is in the path (as the sort key's
            /// upper-cased bytes, or the stored path when flagged) or reaches the doc through
            /// addin_name / alias_terms.</summary>
            private bool PathContains(ulong address, string path, string upperPath, bool fromSortKey)
            {
                for (int i = 0; i < _checkWords.Count; i++)
                {
                    int w = _checkWordOf[i];
                    if (_wordsCheckedHere ? AddinName(w) || Alias(w) : OwnName(w) || Alias(w)) continue;
                    if (fromSortKey)
                    {
                        if (upperPath.IndexOf(_upperCheckWords[i], StringComparison.Ordinal) < 0) return false;
                        continue;
                    }
                    if (path.IndexOf(_checkWords[i], StringComparison.Ordinal) < 0) return false;
                }
                return true;
            }

            /// <summary>A file not of a typed type still matches when it holds one of the type words
            /// as any word is held: in its path, add-in name or alias (no types typed: true).</summary>
            private bool HoldsFileType(string path)
            {
                if (_typeWords.Count == 0) return true;
                foreach (int w in _typeWords)
                    if (OwnName(w) || Alias(w) || path.Contains(_lowerSearchWords[w], StringComparison.OrdinalIgnoreCase)) return true;
                return false;
            }

            /// <summary>FolderRankCollector.MeasureWordsInsideName: which typed words the file's
            /// name HOLDS (inside the name, or its add-in name / name alias).</summary>
            private bool MeasureWordsInsideName(ulong address, string path, byte[] sortKey, bool fromSortKey,
                ulong inName, ulong inFolders, out int partlyMatched, out bool everyWordPlaced)
            {
                partlyMatched = 0;
                everyWordPlaced = false;
                int n = _upperSearchWords.Length;
                if (n == 0) return false;

                int start = sortKey.Length, end = sortKey.Length;
                string? storedName = null;
                if (fromSortKey)
                {
                    // '\' is a single byte that never occurs inside a multi-byte UTF-8 char.
                    while (start > 0 && sortKey[start - 1] != (byte)'\\') start--;
                }
                else
                {
                    storedName = LocalFileNameWords.FileName(path);
                }

                int held = 0;
                everyWordPlaced = true;
                for (int i = 0; i < n; i++)
                {
                    bool holds = OwnName(i);
                    if (!holds && fromSortKey)
                        holds = IndexOf(sortKey, start, end, _upperSearchWords[i]) >= 0;
                    else if (!holds)
                        holds = storedName!.IndexOf(_lowerSearchWords[i], StringComparison.Ordinal) >= 0;

                    if (holds)
                    {
                        held++;
                        if (!WholeWordsIn(inName, _searchWordBit[i])) partlyMatched++;
                    }
                    else if (!WholeWordsIn(inName | inFolders, _searchWordBit[i]) && !Alias(i))
                    {
                        everyWordPlaced = false;
                    }
                }
                return held == n;
            }

            private static int IndexOf(byte[] hay, int from, int to, byte[] needle)
            {
                for (int at = from; at + needle.Length <= to; at++)
                {
                    int k = 0;
                    while (k < needle.Length && hay[at + k] == needle[k]) k++;
                    if (k == needle.Length) return at;
                }
                return -1;
            }

            private static bool StartsWith(byte[] key, byte[] prefix)
            {
                if (key.Length < prefix.Length) return false;
                for (int i = 0; i < prefix.Length; i++) if (key[i] != prefix[i]) return false;
                return true;
            }

            private static bool WholeWordsIn(ulong present, ulong wordBits)
                => wordBits != 0 && (present & wordBits) == wordBits;

            private int WordsMatched()
            {
                int matched = 0;
                for (int c = 0; c < _countWord.Length; c++)
                    matched += Math.Min(_nameFreq[_countWord[c]], _countWanted[c]);
                return matched;
            }

            private bool EveryToken(ulong present)
            {
                if (_tokenAlternatives.Length == 0) return false;
                foreach (var alts in _tokenAlternatives)
                {
                    bool any = false;
                    foreach (var alt in alts)
                    {
                        bool all = true;
                        foreach (int w in alt)
                            if ((present & Bit(w)) == 0 || w >= MaxWords) { all = false; break; }
                        if (all) { any = true; break; }
                    }
                    if (!any) return false;
                }
                return true;
            }

            private static int PopCount(ulong x)
            {
                int c = 0;
                while (x != 0) { x &= x - 1; c++; }
                return c;
            }

            /// <summary>The best <paramref name="cap"/> matches, best first: ranking keys, first
            /// matching folder, then the path's sort key bytes (Lucene: path ord in a segment,
            /// path bytes across segments - the same order).</summary>
            public List<(Entry Entry, RankKeys Keys)> Top(int cap)
            {
                var all = _entries;
                int Compare(int x, int y)
                {
                    // By reference: an Entry (its RankKeys included) is too big to copy per comparison.
                    var span = System.Runtime.InteropServices.CollectionsMarshal.AsSpan(all);
                    ref var a = ref span[x];
                    ref var b = ref span[y];
                    int c = SeforimDbCatalogRankingKeys.Compare(a.Keys, b.Keys, _measureProximity);
                    if (c == 0) c = a.Root.CompareTo(b.Root);
                    if (c == 0) c = SortKeyOf(ref a).SequenceCompareTo(SortKeyOf(ref b));
                    return c != 0 ? c : x.CompareTo(y);   // a total order: the same top whichever way it is selected
                }
                int[] order;
                if (cap >= all.Count)
                {
                    order = Enumerable.Range(0, all.Count).ToArray();
                }
                else
                {
                    // The best cap only: a bounded heap whose root is the worst kept entry.
                    var heap = new PriorityQueue<int, int>(cap + 1, Comparer<int>.Create((x, y) => Compare(y, x)));
                    for (int i = 0; i < all.Count; i++)
                    {
                        if (heap.Count < cap) heap.Enqueue(i, i);
                        else if (cap > 0 && Compare(i, heap.Peek()) < 0) heap.EnqueueDequeue(i, i);
                    }
                    order = new int[heap.Count];
                    for (int k = 0; heap.Count > 0; k++) order[k] = heap.Dequeue();
                }
                Array.Sort(order, Compare);
                var top = new List<(Entry, RankKeys)>(order.Length);
                foreach (int i in order) top.Add((all[i], all[i].Keys));
                return top;
            }
        }
    }
}
