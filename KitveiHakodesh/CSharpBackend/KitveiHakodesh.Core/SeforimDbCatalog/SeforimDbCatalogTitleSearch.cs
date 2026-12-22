using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// Book-title search over the catalog index — the port of the former frontend in-memory
/// title matcher (book-catalog filter, full-text-search book filter, daily-learning
/// lookups). Level-0 docs only (one per book); every word must match (exact or spelling
/// variant) in title, catalog path or authors; the LAST word may also match as a prefix. The
/// ranking is the old frontend's: starts-with promotion for a one-word prefix, then title-hit
/// words, then fewer title tokens, then tree order — all of it one scored query sorted on
/// score and fast columns (see <see cref="RankedTitleQuery"/>).
/// </summary>
public sealed partial class SeforimDbCatalogIndex
{
    /// <summary>Cap on the partly typed multi-word abbreviation keys the last word is
    /// completed to (see <see cref="SeforimDbCatalogTextNormalizer.CompleteTrailingAbbreviationKeys"/>).</summary>
    private const int MaxKeyCompletions = 16;

    /// <summary>Score of the starts-with promotion; above any count of title-hit words.</summary>
    private const float StartsWithBoost = 1_000_000f;

    /// <summary>Book ids in rank order; empty when nothing matched or no reader is open.
    /// Uncapped.</summary>
    public List<int> SearchTitles(string query, CancellationToken ct = default) => SearchTitles(query, null, ct);

    /// <summary><see cref="SearchTitles(string, CancellationToken)"/> leaving out every book under
    /// one of <paramref name="excludedCategoryIds"/> (the hidden shelf): a query-time MUST_NOT.</summary>
    public List<int> SearchTitles(string query, IReadOnlyCollection<int>? excludedCategoryIds, CancellationToken ct = default)
    {
        var exclude = CategoryFilter(excludedCategoryIds is { Count: > 0 } ? excludedCategoryIds : null);
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
        if (tokens.Count == 0) return [];
        if (!TryAcquireIndex(out var lease))
        {
            if (!TryOpenActive() || !TryAcquireIndex(out lease)) return [];
        }
        try
        {
            var index = lease.Index;
            var variants = new VariantLookup(index);
            string matched = BuildTitleQuery(tokens, variants, lastPrefix: null);
            bool lastIsPrefixOnly = false;

            // The last typed word as a plain normalized word, for the prefix match.
            var chunks = query.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            var plain = SeforimDbCatalogTextNormalizer.Tokenize(chunks[^1]);
            string? lastPrefix = plain.Count > 0 ? plain[^1] : null;

            // A partial last word that is also an abbreviation key "matches exactly" through its
            // expansion; that must not hide the books the word is the start of ("vayikr").
            bool lastIsKey = !tokens[^1].IsPlain && tokens[^1].PreferLiteral;
            if (lastPrefix != null && (lastIsKey || !AnyMatch(index, Scoped(matched, null, exclude), ct)))
            {
                matched = BuildTitleQuery(tokens, variants, lastPrefix);
                lastIsPrefixOnly = true;
            }

            // A partly typed MULTI-WORD key ("pnei yehos"): the index holds such a title under
            // the key's canonical expansion, not its own words, so neither pass above can see it.
            // Complete the key and search the completed query exactly, like the index tokenized it.
            var completions = SeforimDbCatalogTextNormalizer.CompleteTrailingAbbreviationKeys(query, MaxKeyCompletions);
            if (completions.Count > 0)
            {
                var any = new List<string> { matched };
                foreach (var completed in completions)
                    any.Add(BuildTitleQuery(SeforimDbCatalogTextNormalizer.TokenizeQuery(completed), variants, lastPrefix: null));
                matched = Q.Bool(should: any);
            }

            var words = new List<string>();
            foreach (var t in tokens) words.AddRange(t.RankingWords);
            return RankedBookIds(index, RankedTitleQuery(Scoped(matched, null, exclude), words, lastIsPrefixOnly && tokens.Count == 1 ? query.Trim() : null), ct);
        }
        finally
        {
            lease.Release();
        }
    }

    /// <summary>
    /// The match query, scored for the ranking: the match itself scores 0; each ranking word
    /// that starts some title word adds 1 (one per word, repeats included); a title that
    /// starts with <paramref name="startsWithPromotion"/> adds <see cref="StartsWithBoost"/>.
    /// Sorted (<see cref="TitleRankSort"/>) by that score, then fewer distinct title words,
    /// then tree order.
    /// </summary>
    private static string RankedTitleQuery(string matched, List<string> words, string? startsWithPromotion)
    {
        var should = new List<string>();
        foreach (var w in words)
            should.Add(Q.Const(Q.Prefix(FieldBookTitle, w), 1f));
        if (startsWithPromotion != null)
            should.Add(Q.Const(Q.Prefix(FieldBookTitleJoined, startsWithPromotion), StartsWithBoost));
        return Q.Bool(must: [Q.Const(matched, 0f)], should: should);
    }

    /// <summary>Every match (all level 0, one per book; uncapped) by score descending, then
    /// fewer distinct title words, then tree order, then the order the build added them (the
    /// doc id Lucene's sort fell back on).</summary>
    private static List<int> RankedBookIds(DocumentsIndex index, string query, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        using var matches = index.Search(query, Q.Request([FieldBookTitleWordsDv, FieldTreeOrderDv, FieldBookIdDv, FieldDocSeq], scores: true), ct);
        var scores = matches.Scores();
        var distinct = Column(matches, 0);
        var treeOrder = Column(matches, 1);
        var bookIds = Column(matches, 2);
        var seqs = Column(matches, 3);
        var order = new int[matches.Count];
        for (int i = 0; i < order.Length; i++) order[i] = i;
        ct.ThrowIfCancellationRequested();
        Array.Sort(order, (x, y) =>
        {
            int c = scores[y].CompareTo(scores[x]);
            if (c != 0) return c;
            c = distinct[x].CompareTo(distinct[y]);
            if (c != 0) return c;
            c = treeOrder[x].CompareTo(treeOrder[y]);
            return c != 0 ? c : seqs[x].CompareTo(seqs[y]);
        });
        var ids = new List<int>(order.Length);
        foreach (int i in order) ids.Add((int)bookIds[i]);
        return ids;
    }

    private static bool AnyMatch(DocumentsIndex index, string query, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        using var matches = index.Search(query, Q.Request([]), ct);
        return matches.Count > 0;
    }

    /// <summary>The catalog query (<see cref="BuildQuery"/>, never fuzzy) restricted to level 0.
    /// With <paramref name="lastPrefix"/>, the last clause also accepts that word as a prefix on
    /// any field, he-prefixed both ways like the old frontend ("kuz" finds "ha-kuzari").</summary>
    private static string BuildTitleQuery(List<SeforimDbCatalogTextNormalizer.QueryToken> tokens, VariantLookup? variants, string? lastPrefix)
        => BuildQuery(tokens, fuzzy: false, variants, lastPrefix, extraMust: Q.TermU64(FieldLevel, 0));
}
