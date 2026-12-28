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
        private readonly List<string> _flagQueries = [];
        private readonly List<string> _quotedKeys;
        private readonly bool _hasLiteralQuery;

        // The vocabulary: every word any key looks up, each once. A word's index is its slot
        // in every per-segment array below.
        private readonly List<string> _words = [];
        private readonly Dictionary<string, int> _wordIndex = new(StringComparer.Ordinal);

        /// <summary>One <see cref="QueryReading"/> as slots. A row is measured by ONE reading: as typed
        /// when the typed query finds it, else the one with the added forms.</summary>
        private sealed class ReadingSlots
        {
            public required Dictionary<int, CoveredTitle> CoveredTitles;
            public required int[] Words;               // every slot this reading looks at
            public required int[][] VariantsOf;        // per word: the slots of its variants
            public required int[] CountWord;           // per QueryWordCounts entry: the slot
            public required int[] CountWanted;         //   ...and how many times it was typed
            public required int QueryWordTotal;        // sum of CountWanted: every typed word, with repeats
            public required int[][][] TokenSlots;      // per token, per alternative: the slots of its words
            public required int[] LeafWord;            // the slots of the query words (leaf coverage)
            public required SeforimDbCatalogRankingKeys.ProximityScratch? Proximity;
            public required Func<int, List<int>> PositionsOfOrderWord;
        }
        private readonly ReadingSlots _typed;
        private readonly ReadingSlots? _added;

        // ── Per search result (one engine search; arrays indexed by match) ──────────
        // The requested terms: per word slot its path (with positions); presence bits per word
        // slot for leaf, author and catalog, then the quoted keys; flag 0 = the literal query.
        private const int LeafTerm = 0, AuthorTerm = 1, CatalogTerm = 2, TermsPerWord = 3;
        private const int LiteralFlag = 0;
        /// <summary>The typed query found the row (asked only when there is an added reading).</summary>
        private readonly int _typedFlag = -1;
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
        // Added rows are judged among themselves here: they never prune a typed row.
        private readonly Dictionary<(bool, bool, int, int), (int Matched, int Level)> _best = new();

        public RankCollector(CancellationToken ct, PassInputs pass, string? typedQuery)
        {
            _ct = ct;
            _quotedKeys = pass.QueryQuotedKeys is null ? [] : [.. pass.QueryQuotedKeys];
            _hasLiteralQuery = pass.LiteralQuery is not null;
            if (pass.LiteralQuery is not null) _flagQueries.Add(pass.LiteralQuery);
            if (typedQuery is not null) { _typedFlag = _flagQueries.Count; _flagQueries.Add(typedQuery); }

            // The vocabulary is gathered in full BEFORE the per-word arrays are sized: Slot grows it.
            var typed = GatherWords(pass.Typed);
            var added = typedQuery is not null && pass.Added is not null ? GatherWords(pass.Added) : null;
            _onPath = new bool[_words.Count];
            _onAuthor = new bool[_words.Count];
            _onLeaf = new bool[_words.Count];
            _onCatalog = new bool[_words.Count];
            _pathFreq = new int[_words.Count];
            _positions = new List<int>[_words.Count];
            for (int i = 0; i < _positions.Length; i++) _positions[i] = [];
            _typed = SlotsOf(pass.Typed, typed);
            if (added is not null) _added = SlotsOf(pass.Added!, added);
        }

        /// <summary>A reading's words into the vocabulary: the TYPED words (every alternative's words,
        /// the counted words, the order words), each typed word's variants (a variant's own variants
        /// are not looked up - the query does not either), then the query word set. Returns each typed
        /// word's variant slots.</summary>
        private Dictionary<int, int[]> GatherWords(QueryReading reading)
        {
            var typed = new List<int>();
            foreach (var token in reading.Tokens)
                foreach (var alt in token.Alternatives)
                    foreach (var word in alt) typed.Add(Slot(word));
            foreach (var word in reading.OrderWords) typed.Add(Slot(word));
            foreach (var word in reading.QueryCounts.Keys) typed.Add(Slot(word));
            var variants = new Dictionary<int, int[]>();
            foreach (int slot in typed)
                if (!variants.ContainsKey(slot)) variants[slot] = reading.Variants.Lookup(_words[slot]).Select(Slot).ToArray();
            foreach (var word in reading.QueryWords) Slot(word);
            return variants;
        }

        private ReadingSlots SlotsOf(QueryReading reading, Dictionary<int, int[]> variants)
        {
            var variantsOf = new int[_words.Count][];
            for (int i = 0; i < variantsOf.Length; i++) variantsOf[i] = variants.TryGetValue(i, out var found) ? found : [];
            var orderWord = reading.OrderWords.Select(Slot).ToArray();
            var leafWord = reading.QueryWords.Select(Slot).ToArray();
            return new ReadingSlots
            {
                CoveredTitles = reading.CoveredTitles,
                Words = variants.Keys.Concat(variants.Values.SelectMany(v => v)).Concat(leafWord).Distinct().ToArray(),
                VariantsOf = variantsOf,
                CountWord = reading.QueryCounts.Keys.Select(Slot).ToArray(),
                CountWanted = reading.QueryCounts.Values.ToArray(),
                QueryWordTotal = reading.QueryCounts.Values.Sum(),
                TokenSlots = reading.Tokens.Select(t => t.Alternatives.Select(alt => alt.Select(w => _wordIndex[w]).ToArray()).ToArray()).ToArray(),
                LeafWord = leafWord,
                Proximity = reading.OrderWords.Count >= 2 ? new SeforimDbCatalogRankingKeys.ProximityScratch(reading.OrderWords) : null,
                PositionsOfOrderWord = i => _positions[orderWord[i]],
            };
        }

        private int Slot(string word)
        {
            if (_wordIndex.TryGetValue(word, out int i)) return i;
            _wordIndex[word] = _words.Count;
            _words.Add(word);
            return _words.Count - 1;
        }

        /// <summary>The search request: the columns; the path terms' positions; the leaf, author,
        /// catalog and quoted-key terms' presence bits; and the literal and typed queries as flags.</summary>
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
                paths, presence: presence, flags: _flagQueries.Count == 0 ? null : _flagQueries);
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
            bool isAdded = _added is not null && !_flags.Holds(m, _typedFlag);
            var reading = isAdded ? _added! : _typed;
            foreach (int i in reading.Words)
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
                AddedForm = isAdded,
                // Literal when there is no literal query (every hit is by definition literal)
                // or the doc also matches it.
                IsLiteral = !_hasLiteralQuery || _flags.Holds(m, LiteralFlag),
                Level = level,
                IsAltToc = level > 0 && structureId != RegularTocStructureId,
            };
            if (reading.CoveredTitles.TryGetValue(bookId, out var title))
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
                foreach (int w in reading.LeafWord) _onLeaf[w] = Present(m, w, LeafTerm);
                keys.LeafCovered = LeafCovered(reading, m);
                keys.LeafAddsWord = keys.LeafCovered && _columns[ColLeafAdds][m] != 0;
            }
            keys.WordsMatched = WordsMatched(reading);
            // The query IS this entry's address (issue #440): it names the whole title, the leaf,
            // and every typed word lands on the path. Normalization (abbreviations, "." / ":" amud
            // marks, spelling) already made both sides the same tokens, so those count as exact.
            keys.IsExact = keys.TitleCovered && keys.LeafCovered && keys.WordsMatched == reading.QueryWordTotal;
            reading.Proximity?.Measure(reading.PositionsOfOrderWord, ref keys);
            bool canPrune = reading.Proximity is null;

            if (canPrune && level > 0 && !keys.LeafAddsWord)
            {
                var group = (isAdded, keys.IsLiteral, bookId, structureId);
                if (_best.TryGetValue(group, out var best)
                    && (keys.WordsMatched < best.Matched || (keys.WordsMatched == best.Matched && level > best.Level)))
                    return;
            }
            if (canPrune)
            {
                var group = (isAdded, keys.IsLiteral, bookId, structureId);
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
                var reading = entry.Keys.AddedForm ? _added! : _typed;
                foreach (int i in reading.Words)
                {
                    _onPath[i] = _pathPositions[i].Counts[m] > 0;
                    _onAuthor[i] = Present(m, i, AuthorTerm);
                    _onCatalog[i] = Present(m, i, CatalogTerm);
                }
                var keys = entry.Keys;
                keys.MainWork = (int)_columns[ColMainWork][m];
                // A covered title has every typed word on the book's own title.
                keys.MatchesTitleOrAuthor = keys.TitleCovered || EveryToken(reading, PathOrAuthor);
                // A base text whose category supplies the typed words the title lacks: the query
                // names its collection ("bavli" -> the tractates, "midrash rabbah" -> Bereshit
                // Rabbah). It then counts as a match on its own name.
                if (entry.Level == 0 && keys.MainWork == 2 && !keys.MatchesTitleOrAuthor
                    && EveryToken(reading, PathAuthorOrCatalog))
                {
                    keys.CollectionNamed = true;
                    keys.MatchesTitleOrAuthor = true;
                }
                for (int k = 0; k < _quotedKeys.Count; k++)
                    if (_presence.Holds(m, _words.Count * TermsPerWord + k)) { keys.QuotedFormMatch = true; break; }
                keys.AuthorNamed = EveryToken(reading, AuthorOnly);
                entry.Keys = keys;
                entries[idx] = entry;
            }
        }

        private const int PathOrAuthor = 0, PathAuthorOrCatalog = 1, AuthorOnly = 2;

        /// <summary>Same rule as RankingKeys.EveryTokenPresent, on precomputed slots (no string hashing per doc).</summary>
        private bool EveryToken(ReadingSlots reading, int mode)
        {
            if (reading.TokenSlots.Length == 0) return false;
            foreach (var alts in reading.TokenSlots)
            {
                bool anyAlt = false;
                foreach (var alt in alts)
                {
                    bool all = true;
                    foreach (int w in alt)
                        if (!PresentSlot(reading, w, mode)) { all = false; break; }
                    if (all) { anyAlt = true; break; }
                }
                if (!anyAlt) return false;
            }
            return true;
        }

        private bool PresentSlot(ReadingSlots reading, int i, int mode)
        {
            if (mode == AuthorOnly) return _onAuthor[i];
            bool withCatalog = mode == PathAuthorOrCatalog;
            if (_onPath[i] || _onAuthor[i] || (withCatalog && _onCatalog[i])) return true;
            foreach (int v in reading.VariantsOf[i])
                if (_onPath[v] || _onAuthor[v] || (withCatalog && _onCatalog[v])) return true;
            return false;
        }

        /// <summary>Every distinct leaf word is a query word: as many distinct query words on
        /// the leaf as the leaf has distinct words.</summary>
        private bool LeafCovered(ReadingSlots reading, int m)
        {
            int needed = (int)_columns[ColLeafDistinct][m];
            if (needed == 0) return false;
            int found = 0;
            foreach (int w in reading.LeafWord)
                if (_onLeaf[w] && ++found == needed) return true;
            return false;
        }

        /// <summary>Per typed word, min(times typed, times in the path), a path occurrence of
        /// any variant of the word counting for it.</summary>
        private int WordsMatched(ReadingSlots reading)
        {
            int matched = 0;
            for (int c = 0; c < reading.CountWord.Length; c++)
            {
                int w = reading.CountWord[c], wanted = reading.CountWanted[c];
                int have = _pathFreq[w];
                if (have < wanted)
                    foreach (int v in reading.VariantsOf[w]) have += _pathFreq[v];
                matched += Math.Min(have, wanted);
            }
            return matched;
        }
    }
}
