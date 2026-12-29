namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// One local file's ranking keys, filled from INDEX DATA (postings, positions, doc-values) while
/// collecting, and ordered by <see cref="SeforimDbCatalogRankingKeys.Compare"/>: the catalog
/// search's rules (SeforimDbCatalogOrder.cs) for a hit that is always a book. Nothing is measured on
/// stored text anywhere.
/// </summary>
internal struct RankKeys
{
    /// <summary>The file is of a type the query names ("pdf"). Above every other
    /// key: the real PDFs before files that only hold the word. False for every file when no type is typed.</summary>
    public bool FileTypeMatch;
    /// <summary>Every query word matched LITERALLY (no כתיב/ה-prefix variant, no fuzzy edit).
    /// The PRIMARY key: accuracy first.</summary>
    public bool IsLiteral;
    /// <summary>EVERY query token landed in the hit's own title/path or author, not only in
    /// the category path (which every book filed under it shares).</summary>
    public bool MatchesTitleOrAuthor;
    /// <summary>The query NAMES the hit's book: every title word is a query word. "Tur" for
    /// the query "Tur", not "Kapei Aharon al Tur".</summary>
    public bool TitleCovered;
    /// <summary>DISTINCT title words, meaningful when <see cref="TitleCovered"/>: the title that
    /// explains more of the query wins.</summary>
    public int TitleDistinctWords;
    /// <summary>|title word count - query word count|, meaningful when <see cref="TitleCovered"/>:
    /// among covered titles explaining equally much, the one sized like the query wins.</summary>
    public int TitleLengthGap;
    /// <summary>Every word of the hit's own LEAF segment (the title for a level-0 hit) is a
    /// query word — the address typed IS this entry: "Shemini" before "Shemini Atzeret".</summary>
    public bool LeafCovered;
    /// <summary>How many of the query's words, COUNTED WITH REPETITION, the path holds.</summary>
    public int WordsMatched;
    /// <summary>How many typed words the file's name
    /// holds WITHOUT being a whole word of it - inside a longer word, in the extension, or in
    /// the file's add-in name or Hebrew name alias. Below <see cref="WordsMatched"/>: whole words first.</summary>
    public int WordsPartlyMatched;
    /// <summary>The hit's texts (title, TOC path, author) carry the quoted acronym the query was
    /// typed with (an author acronym vs the ordinary word it strips to).</summary>
    public bool QuotedFormMatch;
    /// <summary>How many DISTINCT query words the path holds (proximity, 2+ word queries).</summary>
    public int WordsFound;
    /// <summary>The query's words appear in the path in typed order (proximity, 2+ word queries).</summary>
    public bool QueryInOrder;
    /// <summary>Width of the smallest run of path words holding every word counted in
    /// <see cref="WordsFound"/>; smaller is tighter.</summary>
    public int WordSpan;
}

/// <summary>
/// The query-side word sets both searches measure against, and the local files' ranking: the
/// comparator over <see cref="RankKeys"/> and the proximity measure.
/// </summary>
internal static class SeforimDbCatalogRankingKeys
{
    /// <summary>"Sefer": a word that names no book by itself. Left out when deciding whether
    /// the query names a book's whole title, so "Zohar" names "Sefer haZohar" and
    /// "Chasidim" names "Sefer Chasidim".</summary>
    internal const string GenericTitleWord = "\u05E1\u05E4\u05E8";
    /// <summary>"Al" ("Meiri al Eruvin"): the joining word of a commentary's title, left out the
    /// same way, so "Meiri Eruvin" names "Meiri al Eruvin" (issue #440).</summary>
    internal const string JoiningTitleWord = "\u05E2\u05DC";
    /// <summary>A title word the query need not type: <see cref="GenericTitleWord"/> or <see cref="JoiningTitleWord"/>.</summary>
    internal static bool IsOptionalTitleWord(string word)
        => string.Equals(word, GenericTitleWord, StringComparison.Ordinal) || string.Equals(word, JoiningTitleWord, StringComparison.Ordinal);

    /// <summary>
    /// The files' ranking, most significant key first; 0 when two files tie on every key (the caller
    /// decides the tie, by path). The catalog's rules for its books: a file of a typed type; literal;
    /// every word in its own name; written as the typed quoted acronym; the query names the whole file
    /// name (then the name explaining more of the query, then the one sized like it); more query words
    /// in the name, repeats counted; more typed words inside its words; for a 2+ word query
    /// (<paramref name="proximity"/>): more of the words found, in typed order, closest together.
    /// </summary>
    internal static int Compare(in RankKeys a, in RankKeys b, bool proximity)
    {
        if (a.FileTypeMatch != b.FileTypeMatch) return a.FileTypeMatch ? -1 : 1;
        if (a.IsLiteral != b.IsLiteral) return a.IsLiteral ? -1 : 1;
        if (a.MatchesTitleOrAuthor != b.MatchesTitleOrAuthor) return a.MatchesTitleOrAuthor ? -1 : 1;
        // Typed WITH its quote, an acronym matches tit for tat: Ro"sh means the Rosh's books,
        // before the tractate Rosh Hashanah that only holds the plain word. Only a query
        // typed with a quote sets it, so plain words are untouched.
        if (a.QuotedFormMatch != b.QuotedFormMatch) return a.QuotedFormMatch ? -1 : 1;
        if (a.TitleCovered != b.TitleCovered) return a.TitleCovered ? -1 : 1;
        if (a.TitleCovered && a.TitleDistinctWords != b.TitleDistinctWords) return b.TitleDistinctWords.CompareTo(a.TitleDistinctWords);
        if (a.TitleCovered && a.TitleLengthGap != b.TitleLengthGap) return a.TitleLengthGap.CompareTo(b.TitleLengthGap);
        if (a.WordsMatched != b.WordsMatched) return b.WordsMatched.CompareTo(a.WordsMatched);
        // A file whose name holds a typed word inside a longer word before one that has it
        // only in a folder name.
        if (a.WordsPartlyMatched != b.WordsPartlyMatched) return b.WordsPartlyMatched.CompareTo(a.WordsPartlyMatched);
        if (proximity)
        {
            if (a.WordsFound != b.WordsFound) return b.WordsFound.CompareTo(a.WordsFound);   // more words found first
            // Words in the typed order first: "Shmuel 2 perek 1" is not "Shmuel 1 / perek 2",
            // though both carry the same four words equally tightly.
            if (a.QueryInOrder != b.QueryInOrder) return a.QueryInOrder ? -1 : 1;
            if (a.WordSpan != b.WordSpan) return a.WordSpan.CompareTo(b.WordSpan);           // tighter cluster first
        }
        if (a.LeafCovered != b.LeafCovered) return a.LeafCovered ? -1 : 1;
        return 0;
    }

    /// <summary>Every word the ranking counts as typed: each alternative's words and their
    /// variants — except for an unquoted word that is also a key, which counts only as itself
    /// (<see cref="SeforimDbCatalogTextNormalizer.QueryToken.PreferLiteral"/>): "bamidbar"
    /// must not make Bamidbar Rabbah's title look fully typed.</summary>
    internal static HashSet<string> QueryWordSet(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, SeforimDbCatalogIndex.VariantLookup? variants,
        bool titleForms = false)
    {
        var queryWords = new HashSet<string>(StringComparer.Ordinal);
        foreach (var token in tokens)
        {
            IEnumerable<string[]> alts = token.PreferLiteral ? [token.RankingWords] : token.Alternatives;
            foreach (var alt in alts)
                foreach (var word in alt)
                {
                    queryWords.Add(word);
                    if (variants != null)
                        foreach (var variant in titleForms ? variants.LookupTitleForms(word) : variants.Lookup(word)) queryWords.Add(variant);
                }
        }
        return queryWords;
    }

    /// <summary>The query's words with their multiplicity, one alternative per token
    /// (<see cref="SeforimDbCatalogTextNormalizer.QueryToken.RankingWords"/>).</summary>
    internal static Dictionary<string, int> QueryWordCounts(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens)
    {
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var token in tokens)
            foreach (var word in token.RankingWords)
                counts[word] = counts.GetValueOrDefault(word) + 1;
        return counts;
    }

    /// <summary>The typed words in typed order, with repeats: the sequence the proximity keys
    /// measure. An abbreviation contributes its ranking alternative's words in order.</summary>
    internal static List<string> OrderWords(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens)
    {
        var words = new List<string>(tokens.Count);
        foreach (var t in tokens) words.AddRange(t.RankingWords);
        return words;
    }

    /// <summary>The last " / "-separated segment of a path.</summary>
    internal static string LastSegment(string tocPath)
    {
        int i = tocPath.LastIndexOf(" / ", StringComparison.Ordinal);
        return i < 0 ? tocPath : tocPath.Substring(i + 3);
    }

    /// <summary>
    /// The proximity keys of one hit from the POSITIONS of the query's words in its path (the
    /// path field's postings), reusing its buffers across hits.
    ///
    /// Both measurements — the query-token-ORDER test and the word-PROXIMITY span — read the
    /// same per-word position lists, each sorted ascending as Lucene yields them.
    /// </summary>
    internal sealed class ProximityScratch
    {
        private readonly List<string> _orderWords;      // the typed sequence, with repeats
        private readonly List<int> _ordered = [];       // indexes into _orderWords: participating, WITH duplicates
        private readonly List<int> _distinct = [];      // indexes into _orderWords: participating, distinct words (first occurrence)
        private readonly int[] _cursor;

        public ProximityScratch(List<string> orderWords)
        {
            _orderWords = orderWords;
            _cursor = new int[orderWords.Count];
        }

        /// <summary>Measure one hit and write QueryInOrder / WordsFound / WordSpan onto its keys.
        /// <paramref name="positionsOf"/>(i) is the sorted positions of order word i in the path
        /// (empty when absent); equal words share one list.</summary>
        public void Measure(Func<int, List<int>> positionsOf, ref RankKeys keys)
        {
            // Participation, both forms, in ONE sweep over the query words. _ordered KEEPS
            // duplicates and _distinct does not, and that difference matters: the order test
            // must match a twice-typed word twice, while the span must not demand two
            // positions for it.
            _ordered.Clear();
            _distinct.Clear();
            for (int i = 0; i < _orderWords.Count; i++)
            {
                if (positionsOf(i).Count == 0) continue;
                _ordered.Add(i);
                bool seen = false;
                foreach (int d in _distinct)
                    if (string.Equals(_orderWords[d], _orderWords[i], StringComparison.Ordinal)) { seen = true; break; }
                if (!seen) _distinct.Add(i);
            }

            keys.QueryInOrder = TestOrder(positionsOf);
            var span = MeasureSpan(positionsOf);
            keys.WordsFound = span.Found;
            keys.WordSpan = span.Span;
        }

        /// <summary>Participating query words must appear in the path as an ordered subsequence
        /// in typed order: each word at a position after the previous word's. Fewer than two
        /// participating words means there is nothing to order — the hit counts as in order.</summary>
        private bool TestOrder(Func<int, List<int>> positionsOf)
        {
            if (_ordered.Count < 2) return true;
            int after = -1;
            foreach (int w in _ordered)
            {
                var positions = positionsOf(w);
                int next = -1;
                foreach (int p in positions)
                    if (p > after) { next = p; break; }
                if (next < 0) return false;
                after = next;
            }
            return true;
        }

        /// <summary>
        /// Width of the SMALLEST window of the path's word positions containing every distinct
        /// participating word. Adjacent words give a span equal to the word count (the tightest
        /// possible); words scattered across TOC levels give a wide one.
        ///
        /// Returns the participating count too, because a span only compares between hits that
        /// found the same number of words — "2 words within 2 slots" is tighter than "2 within
        /// 5", but says nothing against a hit where only 1 word was in the path at all. Fewer
        /// than two leaves nothing to measure: span 0, and the lower count already sorts the hit
        /// below every measured one.
        /// </summary>
        private (int Found, int Span) MeasureSpan(Func<int, List<int>> positionsOf)
        {
            int n = _distinct.Count;
            if (n < 2) return (n, 0);

            // Minimum-window sweep: advance the cursor of the word sitting leftmost — the only
            // move that can shrink the window — and record the narrowest span seen.
            Array.Clear(_cursor, 0, n);
            int best = int.MaxValue;
            while (true)
            {
                int min = int.MaxValue, max = int.MinValue, minWord = -1;
                for (int w = 0; w < n; w++)
                {
                    var positions = positionsOf(_distinct[w]);
                    if (_cursor[w] >= positions.Count) return (n, best);  // exhausted — no narrower window left
                    int pos = positions[_cursor[w]];
                    if (pos < min) { min = pos; minWord = w; }
                    if (pos > max) max = pos;
                }
                int span = max - min + 1;
                if (span < best) best = span;
                if (best == n) return (n, best);                 // tightest possible — stop early
                _cursor[minWord]++;
            }
        }
    }
}
