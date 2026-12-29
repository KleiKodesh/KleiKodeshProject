using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The catalog's first ranking rule, worked out from the texts and not from the index: a hit is a
/// LITERAL match when every typed word stands in its path, category path or author as typed, or when
/// the query names its whole book title (spelling variants and he-prefix included). Literal hits come
/// before all others.
/// </summary>
internal sealed class CatalogLiteralRows(Func<int, string> catalogPathOf, Func<int, string> authorsOf)
{
    public bool IsLiteral(CatalogTocHit hit, string query)
    {
        var tokens = SeforimDbCatalogTextNormalizer.TokenizeCatalogQuery(query);
        var words = SeforimDbCatalogTextNormalizer.Tokenize(catalogPathOf(hit.BookId) + " " + hit.FullTocPath + " " + authorsOf(hit.BookId)).ToHashSet();
        if (tokens.All(token => token.Alternatives.Any(alt => alt.All(words.Contains)))) return true;
        string title = hit.TocPath.Length == 0 ? hit.FullTocPath : hit.FullTocPath[..^(hit.TocPath.Length + 3)];
        var typed = tokens.SelectMany(token => token.Alternatives).SelectMany(alt => alt).ToList();
        return SeforimDbCatalogTextNormalizer.Tokenize(title).All(word => SeforimDbCatalogRankingKeys.IsOptionalTitleWord(word) || typed.Exists(t => SameWord(t, word)));
    }

    /// <summary>The place of a literal hit standing below one that is not; -1 when none does.</summary>
    public int FirstOutOfPlace(IReadOnlyList<CatalogTocHit> hits, string query)
    {
        bool variantSeen = false;
        for (int i = 0; i < hits.Count; i++)
        {
            bool literal = IsLiteral(hits[i], query);
            if (literal && variantSeen) return i;
            variantSeen |= !literal;
        }
        return -1;
    }

    private static bool SameWord(string typed, string word)
    {
        string bareTyped = SeforimDbCatalogTextNormalizer.StripHePrefix(typed) ?? typed, bareWord = SeforimDbCatalogTextNormalizer.StripHePrefix(word) ?? word;
        return typed == word || Spelled(typed, word) || Spelled(bareTyped, bareWord);
        static bool Spelled(string a, string b) => SeforimDbCatalogTextNormalizer.AreSkeletonVariants(
            SeforimDbCatalogTextNormalizer.DecomposeSkeleton(a), SeforimDbCatalogTextNormalizer.DecomposeSkeleton(b));
    }
}
