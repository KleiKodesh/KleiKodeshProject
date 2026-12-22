using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// The catalog search's collector: every match comes out with its FULL <see cref="RankKeys"/>,
/// read from one engine search over index data alone — the path field's postings (presence,
/// frequency, positions), the author / leaf-word / quoted-key postings, the doc-values and
/// the per-search book-title table. Nothing is capped here and no stored field is read; the
/// searcher orders the whole entry list and materializes only the top of it.
/// </summary>
public sealed partial class SeforimDbCatalogIndex
{
    /// <summary>One collected match: its doc, the catalog-order keys and the ranking keys.</summary>
    internal struct RankedEntry
    {
        /// <summary>The document's docSeq: the order the build added it (Lucene's doc id).</summary>
        public int DocId;
        /// <summary>Where the engine search that found it holds it (for the stored fields).</summary>
        public ulong Address;
        public DocumentMatches? Source;
        /// <summary>The book: the grouping key of the per-book passes (the catalog rank is not
        /// one - every book the tree order does not know shares the same rank).</summary>
        public int BookId;
        public int Level;
        public long TreeOrder;
        public int StructureId;
        public RankKeys Keys;
        /// <summary>Its index in <see cref="Source"/> (the search's per-match arrays).</summary>
        public int Match;
    }

    /// <summary>What the query's words make of one book's title: filled for the books the
    /// query NAMES (every title word a query word), looked up by book id for every hit of
    /// that book, so a TOC hit carries its book's title keys without reading its title.</summary>
    private readonly record struct CoveredTitle(int DistinctWords, int LengthGap);

    /// <summary>
    /// The books the query names, by book id: the level-0 docs whose every distinct title word
    /// is a query word. Read straight off the index — the title-only field's postings count
    /// each book's matched title words, and the book's distinct-title-word doc-value says how
    /// many it needs. Lets a search know, before anything is capped, whether the query names a
    /// hit's book: a late-catalog book typed by name is never cut off behind a thousand earlier
    /// hits that merely share its words.
    /// </summary>
    private static Dictionary<int, CoveredTitle> CoveredTitles(DocumentsIndex index, HashSet<string> queryWords, int queryWordCount, CancellationToken ct)
    {
        var covered = new Dictionary<int, CoveredTitle>();
        // "sefer" and "al" are not counted on the book side either (see IsOptionalTitleWord).
        var words = queryWords.Where(w => !SeforimDbCatalogRankingKeys.IsOptionalTitleWord(w)).ToList();
        if (words.Count == 0) return covered;
        using var matches = index.Search(Q.Terms(FieldBookTitle, words),
            Q.Request([FieldBookTitleWordsDv, FieldBookTitleWordCountDv, FieldBookIdDv], words.Select(w => (FieldBookTitle, w))), ct);
        if (matches.Count == 0) return covered;
        var needed = Column(matches, 0);
        var wordCounts = Column(matches, 1);
        var bookIds = Column(matches, 2);
        var counts = new int[matches.Count];
        for (int t = 0; t < words.Count; t++)
        {
            ct.ThrowIfCancellationRequested();
            var present = matches.Positions(t).Counts;
            for (int i = 0; i < counts.Length; i++)
                if (present[i] > 0) counts[i]++;
        }
        for (int i = 0; i < counts.Length; i++)
            if (counts[i] == (int)needed[i])
                covered[(int)bookIds[i]] = new CoveredTitle(counts[i], Math.Abs((int)wordCounts[i] - queryWordCount));
        return covered;
    }

    private sealed class RankCollector
    {
        // ── Per search ─────────────────────────────────────────────────────────────
        private readonly CancellationToken _ct;
        private readonly List<SeforimDbCatalogTextNormalizer.QueryToken> _tokens;
        private readonly string? _literalQuery;
        private readonly Dictionary<int, CoveredTitle> _coveredTitles;
        private readonly HashSet<string> _queryWords;
        private readonly List<string> _quotedKeys;
        private readonly SeforimDbCatalogRankingKeys.ProximityScratch? _proximity;

        // The vocabulary: every word any key looks up, each once. A word's index is its slot
        // in every per-segment array below.
        private readonly List<string> _words = [];
        private readonly Dictionary<string, int> _wordIndex = new(StringComparer.Ordinal);
        private readonly int[][] _variantsOf;          // per word: the slots of its variants
        private readonly int[] _countWord;             // per QueryWordCounts entry: the slot
        private readonly int[] _countWanted;           //   ...and how many times it was typed
        private readonly int _queryWordTotal;          // sum of _countWanted: every typed word, with repeats
        private readonly int[] _orderWord;             // per order word: the slot
        private readonly int[][][] _tokenSlots;       // per token, per alternative: the slots of its words
        private readonly int[] _leafWord;              // the slots of the query words (leaf coverage)
        private readonly Func<string, bool> _present;
        private readonly Func<string, bool> _presentWithCatalog;
        private readonly Func<string, bool> _presentInAuthor;
        private readonly Func<int, List<int>> _positionsOfOrderWord;

        // ── Per search result (one engine search; arrays indexed by match) ──────────
        // The requested terms: per word slot its path (with positions); presence bits per word
        // slot for leaf, author and catalog, then the quoted keys; flag 0 = the literal query.
        private const int LeafTerm = 0, AuthorTerm = 1, CatalogTerm = 2, TermsPerWord = 3;
        private const int LiteralFlag = 0;
        private const int ColBook = 0, ColLevel = 1, ColStructure = 2, ColLeafDistinct = 3, ColLeafAdds = 4, ColMainWork = 5, ColTreeOrder = 6, ColSeq = 7;
        private DocumentMatches? _matches;
        private ulong[] _addresses = [];
        private ulong[][] _columns = [];
        private DocumentPositions[] _pathPositions = [];
        private int[][] _pathStarts = [];               // per word: each match's first value index in its positions
        private DocumentPresence _presence = new(), _flags = new();
        private bool Present(int m, int word, int kind) => _presence.Holds(m, word * TermsPerWord + kind);

        // ── Per doc ────────────────────────────────────────────────────────────────
        private readonly bool[] _onPath, _onAuthor, _onLeaf, _onCatalog;
        private readonly int[] _pathFreq;
        private readonly List<int>[] _positions;       // per word: its positions in this doc's path
        private static readonly List<int> NoPositions = [];

        public readonly List<RankedEntry> Entries = [];

        // Streaming truncation (single-word queries only: no order discard runs before the per-structure
        // rule there). A match that the best of its (literal, book, structure) group already beats can
        // never survive that rule, because the best only improves while collecting. Title rows and rows
        // whose own name adds a typed word are never dropped, so the rule sees the same input otherwise.
        private readonly Dictionary<(bool, int, int), (int Matched, int Level)> _best = new();
        private bool CanPrune => _proximity is null;

        public RankCollector(
            CancellationToken ct, List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, VariantLookup? variants,
            string? literalQuery, Dictionary<int, CoveredTitle> coveredTitles,
            HashSet<string> queryWords, Dictionary<string, int> queryCounts, List<string> orderWords, HashSet<string>? queryQuotedKeys)
        {
            _ct = ct;
            _tokens = tokens;
            _literalQuery = literalQuery;
            _coveredTitles = coveredTitles;
            _queryWords = queryWords;
            _quotedKeys = queryQuotedKeys is null ? [] : [.. queryQuotedKeys];

            // Vocabulary: the TYPED words first (every alternative's words, the counted words,
            // the order words), then each typed word's variants (a variant's own variants are
            // not looked up - the query does not either), then the query word set, which holds
            // nothing beyond those. Gathered in full BEFORE the per-word arrays are sized: Slot
            // grows the vocabulary.
            foreach (var token in tokens)
                foreach (var alt in token.Alternatives)
                    foreach (var word in alt) Slot(word);
            foreach (var word in orderWords) Slot(word);
            foreach (var word in queryCounts.Keys) Slot(word);
            int typedWords = _words.Count;
            var variantSlots = new int[typedWords][];
            for (int i = 0; i < typedWords; i++)
            {
                var found = variants?.Lookup(_words[i]);
                variantSlots[i] = found is null || found.Count == 0 ? [] : found.Select(Slot).ToArray();
            }
            foreach (var word in queryWords) Slot(word);
            _variantsOf = new int[_words.Count][];
            for (int i = 0; i < _words.Count; i++) _variantsOf[i] = i < typedWords ? variantSlots[i] : [];
            _countWord = new int[queryCounts.Count];
            _countWanted = new int[queryCounts.Count];
            int c = 0;
            foreach (var (word, wanted) in queryCounts) { _countWord[c] = Slot(word); _countWanted[c++] = wanted; _queryWordTotal += wanted; }
            _tokenSlots = tokens.Select(t => t.Alternatives.Select(alt => alt.Select(w => _wordIndex[w]).ToArray()).ToArray()).ToArray();
            _orderWord = orderWords.Select(Slot).ToArray();
            _leafWord = queryWords.Select(Slot).ToArray();
            if (orderWords.Count >= 2) _proximity = new SeforimDbCatalogRankingKeys.ProximityScratch(orderWords);

            _onPath = new bool[_words.Count];
            _onAuthor = new bool[_words.Count];
            _onLeaf = new bool[_words.Count];
            _onCatalog = new bool[_words.Count];
            _pathFreq = new int[_words.Count];
            _positions = new List<int>[_words.Count];
            for (int i = 0; i < _positions.Length; i++) _positions[i] = [];
            _present = PresentOnPathOrAuthor;
            _presentWithCatalog = PresentOnPathAuthorOrCatalog;
            _presentInAuthor = PresentInAuthor;
            _positionsOfOrderWord = i => _positions[_orderWord[i]];
        }

        private int Slot(string word)
        {
            if (_wordIndex.TryGetValue(word, out int i)) return i;
            _wordIndex[word] = _words.Count;
            _words.Add(word);
            return _words.Count - 1;
        }

        /// <summary>The search request: the columns; the path terms' positions; the leaf, author,
        /// catalog and quoted-key terms' presence bits; and the literal query as flag
        /// <see cref="LiteralFlag"/>.</summary>
        public string Request()
        {
            var paths = new List<(string, string)>();
            var presence = new List<(string, string)>();
            foreach (var word in _words)
            {
                paths.Add((FieldFullTocPath, word));
                presence.Add((FieldLeafWords, word));
                presence.Add((FieldAuthor, word));
                presence.Add((FieldCatalog, word));
            }
            foreach (var key in _quotedKeys) presence.Add((FieldQuotedKey, key));
            return Q.Request(
                [FieldBookIdDv, FieldLevelDv, FieldStructureDv, FieldLeafDistinctWordsDv, FieldLeafAddsTitleWordDv, FieldMainWorkDv, FieldTreeOrderDv, FieldDocSeq],
                paths, presence: presence, flags: _literalQuery is null ? null : [_literalQuery]);
        }

        /// <summary>PHASE 1, every match of <paramref name="matches"/>, in the order the build added
        /// them (Lucene's doc order): only what the order discard and the per-structure truncation
        /// read (path words and positions, level, book, structure, literal, leaf coverage, words
        /// matched, proximity). The other keys are built for the survivors, in CompleteKeys.</summary>
        public List<RankedEntry> Collect(DocumentMatches matches)
        {
            _matches = matches;
            int n = matches.Count;
            _addresses = matches.Addresses();
            _columns = new ulong[8][];
            for (int c = 0; c < _columns.Length; c++) _columns[c] = Column(matches, c);
            _pathPositions = new DocumentPositions[_words.Count];
            _pathStarts = new int[_words.Count][];
            for (int w = 0; w < _words.Count; w++)
            {
                _ct.ThrowIfCancellationRequested();
                var path = matches.Positions(w);
                _pathPositions[w] = path;
                var starts = new int[n];
                int at = 0;
                for (int i = 0; i < n; i++) { starts[i] = at; at += (int)path.Counts[i]; }
                _pathStarts[w] = starts;
            }
            _presence = matches.Presence();
            _flags = matches.Flags();

            var order = new int[n];
            for (int i = 0; i < n; i++) order[i] = i;
            var seqs = _columns[ColSeq];
            Array.Sort(order, (x, y) => seqs[x].CompareTo(seqs[y]));
            int visited = 0;
            foreach (int i in order)
            {
                if ((visited++ & 0x3FFF) == 0) _ct.ThrowIfCancellationRequested();
                CollectOne(i);
            }
            return Entries;
        }

        private void CollectOne(int m)
        {

            for (int i = 0; i < _words.Count; i++)
            {
                var path = _pathPositions[i];
                int freq = (int)path.Counts[m];
                _pathFreq[i] = freq;
                _onPath[i] = freq > 0;
                var list = _positions[i];
                list.Clear();
                int start = _pathStarts[i][m];
                for (int k = 0; k < freq; k++) list.Add((int)path.Values[start + k]);
            }

            int level = (int)_columns[ColLevel][m];
            int bookId = (int)_columns[ColBook][m];
            int docSeq = (int)_columns[ColSeq][m];
            int structureId = (int)_columns[ColStructure][m];
            var keys = new RankKeys
            {
                // Literal when there is no literal query (every hit is by definition literal)
                // or the doc also matches it.
                IsLiteral = _literalQuery is null || _flags.Holds(m, LiteralFlag),
                Level = level,
                IsAltToc = level > 0 && structureId != RegularTocStructureId,
            };
            if (_coveredTitles.TryGetValue(bookId, out var title))
            {
                keys.TitleCovered = true;
                // The query names this book, spelling variants of its title included: that is
                // a literal match on the book's own name ("Tehilim" for the book titled
                // "Tehillim", "Kuzari" for "ha-Kuzari"). Only the WHOLE title - a variant that
                // merely shares one title word ("shearim" / "shiurim") stays a variant.
                keys.IsLiteral = true;
                keys.TitleDistinctWords = title.DistinctWords;
                keys.TitleLengthGap = title.LengthGap;
            }
            if (level == 0)
            {
                keys.LeafCovered = keys.TitleCovered;   // the leaf IS the title
            }
            else
            {
                foreach (int w in _leafWord) _onLeaf[w] = Present(m, w, LeafTerm);
                keys.LeafCovered = LeafCovered(m);
                keys.LeafAddsWord = keys.LeafCovered && _columns[ColLeafAdds][m] != 0;
            }
            keys.WordsMatched = WordsMatched();
            // The query IS this entry's address (issue #440): it names the whole title, the leaf,
            // and every typed word lands on the path. Normalization (abbreviations, "." / ":" amud
            // marks, spelling) already made both sides the same tokens, so those count as exact.
            keys.IsExact = keys.TitleCovered && keys.LeafCovered && keys.WordsMatched == _queryWordTotal;
            _proximity?.Measure(_positionsOfOrderWord, ref keys);

            if (CanPrune && level > 0 && !keys.LeafAddsWord)
            {
                var group = (keys.IsLiteral, bookId, structureId);
                if (_best.TryGetValue(group, out var best)
                    && (keys.WordsMatched < best.Matched || (keys.WordsMatched == best.Matched && level > best.Level)))
                    return;
            }
            if (CanPrune)
            {
                var group = (keys.IsLiteral, bookId, structureId);
                if (!_best.TryGetValue(group, out var best)
                    || keys.WordsMatched > best.Matched
                    || (keys.WordsMatched == best.Matched && level < best.Level))
                    _best[group] = (keys.WordsMatched, level);
            }

            Entries.Add(new RankedEntry
            {
                DocId = docSeq,
                Address = _addresses[m],
                Source = _matches,
                BookId = bookId,
                Level = level,
                TreeOrder = (long)_columns[ColTreeOrder][m],
                StructureId = structureId,
                Keys = keys,
                Match = m,
            });
        }

        /// <summary>
        /// PHASE 2, the survivors of the set rules only: the keys that need the author, category and
        /// quoted-form presence and the main-work column.
        /// </summary>
        public void CompleteKeys(List<RankedEntry> entries)
        {
            for (int idx = 0; idx < entries.Count; idx++)
            {
                if ((idx & 0x3FFF) == 0) _ct.ThrowIfCancellationRequested();
                var entry = entries[idx];
                int m = entry.Match;
                for (int i = 0; i < _words.Count; i++)
                {
                    _onPath[i] = _pathPositions[i].Counts[m] > 0;
                    _onAuthor[i] = Present(m, i, AuthorTerm);
                    _onCatalog[i] = Present(m, i, CatalogTerm);
                }
                var keys = entry.Keys;
                keys.MainWork = (int)_columns[ColMainWork][m];
                // A covered title has every typed word on the book's own title.
                keys.MatchesTitleOrAuthor = keys.TitleCovered || EveryToken(PathOrAuthor);
                // A base text whose category supplies the typed words the title lacks: the query
                // names its collection ("bavli" -> the tractates, "midrash rabbah" -> Bereshit
                // Rabbah). It then counts as a match on its own name.
                if (entry.Level == 0 && keys.MainWork == 2 && !keys.MatchesTitleOrAuthor
                    && EveryToken(PathAuthorOrCatalog))
                {
                    keys.CollectionNamed = true;
                    keys.MatchesTitleOrAuthor = true;
                }
                for (int k = 0; k < _quotedKeys.Count; k++)
                    if (_presence.Holds(m, _words.Count * TermsPerWord + k)) { keys.QuotedFormMatch = true; break; }
                keys.AuthorNamed = EveryToken(AuthorOnly);
                entry.Keys = keys;
                entries[idx] = entry;
            }
        }

        private const int PathOrAuthor = 0, PathAuthorOrCatalog = 1, AuthorOnly = 2;

        /// <summary>Same rule as RankingKeys.EveryTokenPresent, on precomputed slots (no string hashing per doc).</summary>
        private bool EveryToken(int mode)
        {
            if (_tokenSlots.Length == 0) return false;
            foreach (var alts in _tokenSlots)
            {
                bool anyAlt = false;
                foreach (var alt in alts)
                {
                    bool all = true;
                    foreach (int w in alt)
                        if (!PresentSlot(w, mode)) { all = false; break; }
                    if (all) { anyAlt = true; break; }
                }
                if (!anyAlt) return false;
            }
            return true;
        }

        private bool PresentSlot(int i, int mode)
        {
            if (mode == AuthorOnly) return _onAuthor[i];
            bool withCatalog = mode == PathAuthorOrCatalog;
            if (_onPath[i] || _onAuthor[i] || (withCatalog && _onCatalog[i])) return true;
            foreach (int v in _variantsOf[i])
                if (_onPath[v] || _onAuthor[v] || (withCatalog && _onCatalog[v])) return true;
            return false;
        }

        /// <summary>The word, by its own form or any variant, is in the path or the author.</summary>
        private bool PresentOnPathOrAuthor(string word)
        {
            int i = _wordIndex[word];
            if (_onPath[i] || _onAuthor[i]) return true;
            foreach (int v in _variantsOf[i])
                if (_onPath[v] || _onAuthor[v]) return true;
            return false;
        }

        /// <summary>The word, by its own form (no variant), is in the author field.</summary>
        private bool PresentInAuthor(string word) => _onAuthor[_wordIndex[word]];

        /// <summary>The word, by its own form or any variant, is in the path, the author or the
        /// category path.</summary>
        private bool PresentOnPathAuthorOrCatalog(string word)
        {
            int i = _wordIndex[word];
            if (_onPath[i] || _onAuthor[i] || _onCatalog[i]) return true;
            foreach (int v in _variantsOf[i])
                if (_onPath[v] || _onAuthor[v] || _onCatalog[v]) return true;
            return false;
        }

        /// <summary>Every distinct leaf word is a query word: as many distinct query words on
        /// the leaf as the leaf has distinct words.</summary>
        private bool LeafCovered(int m)
        {
            int needed = (int)_columns[ColLeafDistinct][m];
            if (needed == 0) return false;
            int found = 0;
            foreach (int w in _leafWord)
                if (_onLeaf[w] && ++found == needed) return true;
            return false;
        }

        /// <summary>Per typed word, min(times typed, times in the path), a path occurrence of
        /// any variant of the word counting for it.</summary>
        private int WordsMatched()
        {
            int matched = 0;
            for (int c = 0; c < _countWord.Length; c++)
            {
                int w = _countWord[c], wanted = _countWanted[c];
                int have = _pathFreq[w];
                if (have < wanted)
                    foreach (int v in _variantsOf[w]) have += _pathFreq[v];
                matched += Math.Min(have, wanted);
            }
            return matched;
        }
    }
}
