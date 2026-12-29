using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// The catalog search's RULES, as one engine request: which rows are found, and the order they come
/// in. The engine finds and orders them in one search (documents search <c>order</c>); nothing is
/// measured or sorted here.
/// </summary>
public sealed partial class SeforimDbCatalogIndex
{
    /// <summary>What the query's words make of one book's title: filled for the books the
    /// query NAMES (every title word a query word).</summary>
    internal readonly record struct CoveredTitle(int DistinctWords, int LengthGap);

    /// <summary>
    /// The books the query names, by book id: the level-0 docs whose every distinct title word
    /// is a query word. Read straight off the index — the title-only field's postings count
    /// each book's matched title words, and the book's distinct-title-word doc-value says how
    /// many it needs.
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

    /// <summary>One way to read the query, and what its rows are measured against.</summary>
    internal sealed class QueryReading
    {
        public required List<SeforimDbCatalogTextNormalizer.QueryToken> Tokens;
        public required VariantLookup Variants;
        public required HashSet<string> QueryWords;
        public required HashSet<string> TitleWords;
        public required Dictionary<string, int> QueryCounts;
        public required List<string> OrderWords;
        public Dictionary<int, CoveredTitle> CoveredTitles = [];

        /// <summary>The words that count as the typed <paramref name="word"/>, itself first.</summary>
        public IEnumerable<string> FormsOf(string word)
            => Variants.Lookup(word).Prepend(word)
                .Union(Tokens.Where(t => t.OneWord && t.Alternatives[0][0] == word).SelectMany(t => t.Alternatives)
                    .SelectMany(alt => Variants.Lookup(alt[0]).Prepend(alt[0])));

        /// <summary>The query IS this entry's address (issue #440): it names the whole title and the
        /// whole leaf, and every typed word lands on the path. Normalization (abbreviations, "." / ":"
        /// amud marks, spelling) already made both sides the same words, so those count as exact.</summary>
        public bool IsAddress(CatalogTocHit hit)
        {
            if (!CoveredTitles.ContainsKey(hit.BookId)) return false;
            if (hit.Level > 0)
            {
                var leaf = SeforimDbCatalogTextNormalizer.Tokenize(SeforimDbCatalogRankingKeys.LastSegment(hit.FullTocPath));
                if (leaf.Count == 0 || !leaf.TrueForAll(QueryWords.Contains)) return false;
            }
            var path = SeforimDbCatalogTextNormalizer.Tokenize(hit.FullTocPath);
            return QueryCounts.All(typed =>
            {
                var forms = FormsOf(typed.Key).ToHashSet();
                return path.Count(forms.Contains) >= typed.Value;
            });
        }
    }

    /// <summary>
    /// The query, ready to ask: as typed and, when the library may write its words another way, with
    /// the added forms (<see cref="SeforimDbCatalogAddedForms"/>). Each row is measured by the reading
    /// that found it: as typed when the typed query finds it. <paramref name="nearMisses"/>: the rows a
    /// small typing mistake away too, all measured as typed (without the added forms).
    /// </summary>
    internal sealed class CatalogRules(QueryReading typed, QueryReading? added, string literalQuery, HashSet<string>? quotedKeys, string? scope, string? exclude, bool nearMisses = false)
    {
        private readonly Definitions _definitions = new();
        /// <summary>The rows measured as typed.</summary>
        private string _asTyped = "";
        private string _notTyped = "";

        /// <summary>The search's query and its request: which rows are left out, the order, whether a row
        /// was found as typed (flag 0, only when an added form can find it), and the asked columns.</summary>
        public (string Query, string Request) Ask(params string[] fast)
        {
            _asTyped = Define(Words(typed));
            _notTyped = Define(Q.Bool(mustNot: [_asTyped]));
            // The same words with more forms each find every typed row themselves.
            string all = nearMisses ? Words(typed, fuzzy: true)
                : added is null ? _asTyped
                : SameWords(typed.Tokens, added.Tokens) ? Words(added)
                : Q.Bool(should: [_asTyped, Words(added)]);
            var leaveOut = LeaveOut();
            var order = Order();
            return (Scoped(all, scope, exclude),
                Q.Request(fast, flags: added is null ? null : [_asTyped], leaveOut: leaveOut, order: order, definitions: _definitions));
        }

        private string Define(string query) => _definitions.Define(query);

        /// <summary>One rule of both readings: each row by its own.</summary>
        private string? Either(Func<QueryReading, string?> rule)
        {
            string? byTyped = rule(typed), byAdded = added is null ? null : rule(added);
            if (added is null || byTyped == byAdded) return byTyped;
            return Or(And(_asTyped, byTyped), And(_notTyped, byAdded));
        }

        /// <summary>One step for each reading, telling its own rows apart (an earlier step sets the
        /// readings apart).</summary>
        private IEnumerable<string> Each(Func<QueryReading, string?, string?> step)
        {
            string? byTyped = step(typed, null), byAdded = added is null ? byTyped : step(added, null);
            if (byTyped == byAdded) return byTyped is null ? [] : [byTyped];
            return new[] { step(typed, _asTyped), step(added!, _notTyped) }.OfType<string>();
        }

        private string Literal() => Define(Or(Either(Named), literalQuery)!);

        /// <summary>The query words a row's path lacks, repeats counted, each row by its own reading: the
        /// two can have a different number of words ("Shach" is two, "lehaShach" one).</summary>
        private string WordsMissing()
        {
            static List<string> Sets(QueryReading r, string? when = null)
                => [.. r.QueryCounts.Select(c => Q.WordSet(r.FormsOf(c.Key), c.Value, when))];
            var both = Sets(typed);
            if (added is null) return Q.FewestMissing(FieldFullTocPath, both);
            both = [.. both.Intersect(Sets(added))];
            return Q.FewestMissing(FieldFullTocPath, [.. both,
                .. Sets(typed).Zip(Sets(typed, _asTyped)).Where(s => !both.Contains(s.First)).Select(s => s.Second),
                .. Sets(added).Zip(Sets(added, _notTyped)).Where(s => !both.Contains(s.First)).Select(s => s.Second)]);
        }

        /// <summary>Every word of the entry's own name (the title for a book) is a typed one: the
        /// address typed IS this entry, "Shemini" before "Shemini Atzeret".</summary>
        private string? NameTyped() => Either(r => Or(And(Title, Named(r)), HeadingTyped(r)));

        private static string HeadingTyped(QueryReading r)
            => Q.Bool(must: [Q.Covered(FieldLeafWords, r.QueryWords, FieldLeafDistinctWordsDv)], mustNot: [Title]);

        /// <summary>
        /// The rows a better row of the same book already says:
        ///
        ///   words out of the typed order, where a row of the book on that level has them in order
        ///   ("bereshit 4 14" is not "perek 14 / pasuk 4"; no such row: word order filters nothing);
        ///   headings, where the book's title holds as many of the typed words ("Tur" is the book, not
        ///   six hundred of its hilchot headings);
        ///   in each of the book's tables of contents, all but the shallowest rows holding the most
        ///   typed words ("daf 2" is not every daf's "amud 2"). Each table on its own: the parshiot
        ///   and the dapim are separate addresses.
        ///
        /// A literal row is never left out for one that is not. A heading typed in full that adds a word to
        /// the title always stays: "daf 8" of the first edition and of the second. A row found by an added
        /// form also gives way to the typed ones, never the reverse. Among near misses a book is never left out.
        /// </summary>
        private List<string> LeaveOut()
        {
            string byLiteral = Q.FirstOf([Literal()]), titleFirst = Q.FirstOf([Title]);
            string book = Q.ByColumn(FieldBookIdDv), level = Q.ByColumn(FieldLevelDv), structure = Q.ByColumn(FieldStructureDv);
            string stays = Define(Either(r => And(HeadingTyped(r), Q.TermU64(FieldLeafAddsTitleWordDv, 1)))!);
            if (nearMisses) stays = Define(Or(stays, Title)!);
            string[] reading = added is null ? [] : [Q.FirstOf([_asTyped])];
            // A word written another way in the library: the rows holding it as typed and the others are apart.
            string[] apart = [.. typed.Tokens.Where(t => t.OneWord).SelectMany(t => t.Alternatives.Skip(1))
                .Select(alt => Q.FirstOf([Q.Terms(FieldFullTocPath, typed.Variants.Lookup(alt[0]).Prepend(alt[0]))]))];
            string missing = WordsMissing();
            var rules = new List<string>();
            string inOrder = Either(r => r.OrderWords.Count < 2 ? Q.All : Q.InOrder(FieldFullTocPath, r.OrderWords))!;
            if (inOrder != Q.All)
            {
                rules.Add(Q.LeaveOut([.. reading, level, book], [Q.FirstOf([inOrder])]));
                if (added is not null && typed.OrderWords.Count >= 2) rules.Add(Q.LeaveOut([level, book], [Q.FirstOf([inOrder])], against: _asTyped, unless: _asTyped));
            }
            rules.Add(Q.LeaveOut([.. reading, .. apart, byLiteral, book], [missing, titleFirst], against: Title, unless: stays));
            string typedStays = Or(stays, _asTyped)!;
            // (before the next rule, which can take the typed title itself)
            if (added is not null) rules.Add(Q.LeaveOut([.. apart, byLiteral, book], [missing, titleFirst], against: And(Title, _asTyped), unless: typedStays));
            rules.Add(Q.LeaveOut([.. reading, .. apart, byLiteral, book, structure], [missing, level], unless: stays));
            if (added is not null) rules.Add(Q.LeaveOut([.. apart, byLiteral, book, structure], [missing, level], against: _asTyped, unless: typedStays));
            return rules;
        }

        private static string Words(QueryReading reading, bool fuzzy = false)
            => BuildQuery(reading.Tokens, fuzzy, reading.Variants, extraMust: SurvivorFilter(reading.Tokens, reading.Variants));

        private static readonly string Title = Q.TermU64(FieldLevelDv, 0);
        private static readonly string BaseText = Q.TermU64(FieldMainWorkDv, 2);
        private static readonly string RegularToc = Q.TermU64(FieldStructureDv, RegularTocStructureId);

        /// <summary>
        /// The ranking, most significant step first:
        ///
        ///   as typed; a literal match (or a book the query names); every word in the hit's own
        ///   title / path or author; where it matched (a book, a book by its category path, a
        ///   base text's TOC line, its alternative TOC, another book's, its alternative one);
        ///   written as the typed quoted acronym; the query names the book (then the title
        ///   explaining more of the query, then the one sized like it); a base text whose
        ///   collection the query names; a base text of the author the query names; more query
        ///   words in the path, repeats counted; a base text; for a 2+ word query: more of the
        ///   words found, in typed order, closest together; the leaf typed in full; the shallower
        ///   TOC level (chapter before verse); the catalog's own order.
        ///
        /// Books are thus always above TOC lines that match no better. A base text is asked only
        /// after the words: ranked above them it put Siddur Rashi above Rashi on the Torah (audit
        /// 2026-11-19). The level is last: right under the words it let "Mishnah Shabbat / Perek 15"
        /// bury the exact "mishnah 15" lines (golden set, 2026-11-19).
        /// </summary>
        private List<string> Order()
        {
            var steps = new List<string>();
            void First(params string?[] queries)
            {
                var asked = queries.OfType<string>().ToList();
                if (asked.Count > 0) steps.Add(Q.FirstOf(asked));
            }

            string own = Define(Or(Either(Named), Either(r => EveryWord(r, [FieldFullTocPath, FieldAuthor])))!);
            string collection = Define(And(Title, BaseText, Either(r => EveryWord(r, IndexedFields)))!);
            string inOwnName = Define(Or(own, collection)!);

            if (added is not null) First(_asTyped);
            First(Literal());
            // A book that needed its category for a word ("perek 2" -> a book titled "Perek ...")
            // never beats the TOC line that holds the whole address.
            First(inOwnName);
            First(And(Title, inOwnName), Title, And(BaseText, RegularToc), BaseText, RegularToc);
            // Typed WITH its quote, an acronym matches tit for tat: Ro"sh means the Rosh's books,
            // before the tractate Rosh Hashanah that only holds the plain word.
            if (quotedKeys is { Count: > 0 }) First(Q.Terms(FieldQuotedKey, quotedKeys));
            steps.AddRange(Each((r, when) => r.CoveredTitles.Count == 0 ? null : Q.FirstOf(r.CoveredTitles
                .GroupBy(b => b.Value, b => b.Key).OrderByDescending(g => g.Key.DistinctWords).ThenBy(g => g.Key.LengthGap)
                .Select(g => Q.TermsU64(FieldBookIdDv, g)), when)));
            // "bavli" -> the tractates themselves, before a commentary with "al haBavli" in its title.
            First(Q.Bool(must: [collection], mustNot: [own]));
            // An author named by his acronym: his base texts before anything else that matches as well,
            // whatever the word counts. "Rambam" -> Mishneh Torah, before the books that repeat
            // "Rambam" in their titles. Only an acronym names a person: "rabbi" and "Bereshit" are
            // also words of author fields.
            First(And(BaseText, Either(r => EveryWord(r, [FieldAuthor], variants: false)), Q.Terms(FieldQuotedKey, typed.OrderWords.Union(quotedKeys ?? []))));
            steps.Add(WordsMissing());
            First(BaseText);
            steps.AddRange(Each((r, when) => r.OrderWords.Count < 2 ? null : Q.Closeness(FieldFullTocPath, r.OrderWords, when)));
            First(NameTyped());
            steps.Add(Q.ByColumn(FieldLevelDv));
            steps.Add(Q.ByColumn(FieldTreeOrderDv));
            return steps;
        }

        /// <summary>The rows of the books the reading names; null when it names none.</summary>
        private static string? Named(QueryReading reading)
            => reading.CoveredTitles.Count == 0 ? null : Q.TermsU64(FieldBookIdDv, reading.CoveredTitles.Keys);

        /// <summary>Every typed word is in one of <paramref name="fields"/>: per token, SOME alternative
        /// whole, each word by its own form or (with <paramref name="variants"/>) any variant.</summary>
        private string EveryWord(QueryReading reading, string[] fields, bool variants = true)
            => Q.Bool(must: reading.Tokens.Select(token => Q.Bool(should: token.Alternatives.Select(alt => Q.Bool(must: alt.Select(word =>
            {
                List<string> forms = variants ? [word, .. reading.Variants.Lookup(word)] : [word];
                return Q.Bool(should: fields.Select(field => Define(Q.Terms(field, forms))));
            }))))));

        private static string? Or(params string?[] rules)
        {
            var any = rules.OfType<string>().ToList();
            return any.Count == 0 ? null : any.Count == 1 ? any[0] : Q.Bool(should: any);
        }

        private static string? And(params string?[] rules) => rules.Contains(null) ? null : Q.Bool(must: rules!);

        private static bool SameWords(List<SeforimDbCatalogTextNormalizer.QueryToken> a, List<SeforimDbCatalogTextNormalizer.QueryToken> b)
            => a.Count == b.Count && a.Zip(b).All(p => p.First.Alternatives.Length == p.Second.Alternatives.Length
                && p.First.Alternatives.Zip(p.Second.Alternatives).All(alt => alt.First.SequenceEqual(alt.Second)));
    }
}
