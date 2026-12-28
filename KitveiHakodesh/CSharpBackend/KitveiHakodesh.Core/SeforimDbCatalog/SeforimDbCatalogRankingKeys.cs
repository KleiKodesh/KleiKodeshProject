namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// One hit's ranking keys, whatever index it came from: the catalog collector and the local
/// file collector both fill this from INDEX DATA (postings, positions, doc-values) while
/// collecting, and <see cref="SeforimDbCatalogRankingKeys.CompareFieldAccuracy"/> /
/// <see cref="SeforimDbCatalogRankingKeys.CompareProximity"/> order it. Nothing is measured on
/// stored text anywhere.
/// </summary>
internal struct RankKeys
{
    /// <summary>Found only through an added form (<see cref="SeforimDbCatalogAddedForms"/>, a
    /// lamed): after EVERY row the plain search found, whatever the other keys say.</summary>
    public bool AddedForm;
    /// <summary>Local files only: the file is of a type the query names ("pdf"). Above every other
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
    /// <summary><see cref="LeafCovered"/> AND the leaf holds a typed word the title lacks — an
    /// address the user typed, not a TOC line that merely repeats the title.</summary>
    public bool LeafAddsWord;
    /// <summary>How many of the query's words, COUNTED WITH REPETITION, the path holds.</summary>
    public int WordsMatched;
    /// <summary>The hit's book: 2 = a base text, 1 = a work of its own, 0 = a commentary /
    /// targum on another book (catalog only; a file is 0, and so is every file it is compared
    /// with). Ranked as base text or not, below WordsMatched and QuotedFormMatch.</summary>
    public int MainWork;
    /// <summary>A base text whose category supplies the typed words its title lacks: the
    /// query names its collection ("bavli" -> the Bavli tractates). Counts as a title match
    /// (<see cref="MatchesTitleOrAuthor"/>) and ranks right under the title-covered keys.</summary>
    public bool CollectionNamed;
    /// <summary>Every typed word is (exactly) in the hit's author: the query names the author
    /// ("Rambam"). Among such hits the author's base texts come first (Mishneh Torah before
    /// his commentary on the Mishnah), ahead of the word counts.</summary>
    public bool AuthorNamed;
    /// <summary>Local files only (0 for a catalog hit): how many typed words the file's name
    /// holds WITHOUT being a whole word of it - inside a longer word, in the extension, or in
    /// the file's add-in name or Hebrew name alias. Below <see cref="WordsMatched"/>: whole words first.</summary>
    public int WordsPartlyMatched;
    /// <summary>0 = a book title (a file is always one), 1+ = TOC depth. Ranked only as TITLE OR
    /// NOT (<see cref="SeforimDbCatalogRankingKeys.MatchPlace"/>): every book before every TOC
    /// line; then, as the LAST key, the shallower TOC line first (chapter before verse).</summary>
    public int Level;
    /// <summary>A TOC line of one of the book's ALTERNATIVE tables of contents (parshiot,
    /// dapim...), not its regular one: ranked below every regular TOC line.</summary>
    public bool IsAltToc;
    /// <summary>The hit's texts (title, TOC path, author) carry the quoted acronym the query was
    /// typed with (an author acronym vs the ordinary word it strips to). Ranked right under
    /// <see cref="SeforimDbCatalogRankingKeys.MatchPlace"/>.</summary>
    public bool QuotedFormMatch;
    /// <summary>How many DISTINCT query words the path holds (proximity, 2+ word queries).</summary>
    public int WordsFound;
    /// <summary>The query's words appear in the path in typed order (proximity, 2+ word queries).</summary>
    public bool QueryInOrder;
    /// <summary>Width of the smallest run of path words holding every word counted in
    /// <see cref="WordsFound"/>; smaller is tighter.</summary>
    public int WordSpan;
    /// <summary>Not a ranking key: the query is exactly this entry's address (title + leaf
    /// covered, every typed word on the path). The page pre-selects such a top hit (issue #440).</summary>
    public bool IsExact;
}

/// <summary>
/// The catalog search's RANKING RULES: the comparators over <see cref="RankKeys"/>, the
/// query-side word sets every collector measures against, and the proximity measure. One copy
/// of the rules, used by the catalog collector, the local file collector and the UserSpace
/// merge of both.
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

    /// <summary>The accuracy keys alone (a 1-word query): see <see cref="Compare"/>.</summary>
    internal static int CompareFieldAccuracy(in RankKeys a, in RankKeys b) => Compare(a, b, proximity: false);

    /// <summary>The accuracy keys with proximity (a 2+ word query): see <see cref="Compare"/>.</summary>
    internal static int CompareProximity(in RankKeys a, in RankKeys b) => Compare(a, b, proximity: true);

    /// <summary>
    /// The ranking, most significant key first. 0 when the two hits tie on every key (the
    /// caller decides the tie, by catalog order).
    ///
    ///   literal match; every word in the hit's own title/path or author; where it matched
    ///   (<see cref="MatchPlace"/>: a book, a book by its category path, a TOC line, an
    ///   alternative-TOC line); written as the typed quoted acronym; the query names the
    ///   book (then the title explaining more of the query, then the one sized like it); a
    ///   base text whose collection the query names (<see cref="RankKeys.CollectionNamed"/>); more
    ///   query words in the path, repeats counted; for a file, more typed words inside its
    ///   name; a base text (<see cref="RankKeys.MainWork"/>);
    ///   for a 2+ word query (<paramref name="proximity"/>): more of the query's words found,
    ///   in typed order, closest together; the leaf typed in full; the shallower TOC level
    ///   (chapter before verse).
    ///
    /// Proximity sits below the literal and title keys: it must not float an ordinary-word hit
    /// above the book actually written the way the query was typed.
    /// </summary>
    internal static int Compare(in RankKeys a, in RankKeys b, bool proximity)
    {
        if (a.AddedForm != b.AddedForm) return a.AddedForm ? 1 : -1;
        if (a.FileTypeMatch != b.FileTypeMatch) return a.FileTypeMatch ? -1 : 1;
        if (a.IsLiteral != b.IsLiteral) return a.IsLiteral ? -1 : 1;
        // Every typed word in the hit's own title / TOC path or author first: a book that needed
        // its category for a word ("perek 2" -> a book titled "Perek ...") never beats the TOC
        // line that holds the whole address.
        if (a.MatchesTitleOrAuthor != b.MatchesTitleOrAuthor) return a.MatchesTitleOrAuthor ? -1 : 1;
        int placeA = MatchPlace(a), placeB = MatchPlace(b);
        if (placeA != placeB) return placeA.CompareTo(placeB);
        // Typed WITH its quote, an acronym matches tit for tat: Ro"sh means the Rosh's books,
        // before the tractate Rosh Hashanah that only holds the plain word. Only a query
        // typed with a quote sets it, so plain words are untouched.
        if (a.QuotedFormMatch != b.QuotedFormMatch) return a.QuotedFormMatch ? -1 : 1;
        if (a.TitleCovered != b.TitleCovered) return a.TitleCovered ? -1 : 1;
        if (a.TitleCovered && a.TitleDistinctWords != b.TitleDistinctWords) return b.TitleDistinctWords.CompareTo(a.TitleDistinctWords);
        if (a.TitleCovered && a.TitleLengthGap != b.TitleLengthGap) return a.TitleLengthGap.CompareTo(b.TitleLengthGap);
        // The query names the collection: "bavli" -> the tractates themselves, before a
        // commentary that merely has "al haBavli" in its title.
        if (a.CollectionNamed != b.CollectionNamed) return a.CollectionNamed ? -1 : 1;
        // The query names the author: his base texts first, before the word counts (a title
        // repeating "Rambam" must not put his commentaries above Mishneh Torah).
        if (a.AuthorNamed && b.AuthorNamed && (a.MainWork == 2) != (b.MainWork == 2)) return a.MainWork == 2 ? -1 : 1;
        if (a.WordsMatched != b.WordsMatched) return b.WordsMatched.CompareTo(a.WordsMatched);
        // A file whose name holds a typed word inside a longer word before one that has it
        // only in a folder name.
        if (a.WordsPartlyMatched != b.WordsPartlyMatched) return b.WordsPartlyMatched.CompareTo(a.WordsPartlyMatched);
        // A base text before any other book once the words and the typed acronym tie:
        // "mishnah" -> the Mishnah tractates before books on them. Base or not only - ranked
        // as three tiers, or above WordsMatched / QuotedFormMatch, it put Siddur Rashi above
        // Rashi on the Torah and the tractate Rosh Hashanah above the Rosh (audit 2026-11-19).
        bool baseA = a.MainWork == 2, baseB = b.MainWork == 2;
        if (baseA != baseB) return baseA ? -1 : 1;
        if (proximity)
        {
            if (a.WordsFound != b.WordsFound) return b.WordsFound.CompareTo(a.WordsFound);   // more words found first
            // Words in the typed order first: "Shmuel 2 perek 1" is not "Shmuel 1 / perek 2",
            // though both carry the same four words equally tightly.
            if (a.QueryInOrder != b.QueryInOrder) return a.QueryInOrder ? -1 : 1;
            if (a.WordSpan != b.WordSpan) return a.WordSpan.CompareTo(b.WordSpan);           // tighter cluster first
        }
        if (a.LeafCovered != b.LeafCovered) return a.LeafCovered ? -1 : 1;
        // Last: a shallower TOC line before a deeper one (chapter before verse). Every key
        // above outranks it - tried right under WordsMatched, it let "Mishnah Shabbat / Perek
        // 15" (the word "mishnah" counted from the book title) bury the exact "mishnah 15"
        // lines and exact one-word encyclopedia entries (golden set, 2026-11-19).
        if (a.Level != b.Level) return a.Level.CompareTo(b.Level);
        return 0;
    }

    /// <summary>
    /// WHERE the hit matched, best first: 0 = a book (or file) whose own title / name or
    /// author holds every typed word; 1 = a book (or file) that needed its category (folder)
    /// path for some word; 2 / 3 = a base text's main / alternative TOC line; 4 / 5 = another
    /// book's main / alternative TOC line (the Chumash's parsha before a commentary's).
    /// Ranked right under literal + every-word-in-own-title.
    /// </summary>
    internal static int MatchPlace(in RankKeys k)
        => k.Level == 0 ? (k.MatchesTitleOrAuthor ? 0 : 1)
            // TOC lines: a base text's main TOC, then its alternative TOC (the Chumash's own
            // parsha division), then another book's main TOC, then another book's alternative.
            : (k.MainWork == 2 ? 2 : 4) + (k.IsAltToc ? 1 : 0);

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
    /// True when EVERY query token is present: per token, SOME alternative is fully present,
    /// each word by its own form or any variant — mirroring the searcher's query, so a hit the
    /// query matched through an ambiguous abbreviation is not demoted by this key.
    /// <paramref name="present"/> answers for one word (own form or variant: the caller folds
    /// variants in).
    /// </summary>
    internal static bool EveryTokenPresent(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, Func<string, bool> present)
    {
        if (tokens.Count == 0) return false;
        foreach (var token in tokens)
        {
            bool anyAlt = false;
            foreach (var alt in token.Alternatives)
            {
                bool allWords = true;
                foreach (var word in alt)
                    if (!present(word)) { allWords = false; break; }
                if (allWords) { anyAlt = true; break; }
            }
            if (!anyAlt) return false;
        }
        return true;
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
