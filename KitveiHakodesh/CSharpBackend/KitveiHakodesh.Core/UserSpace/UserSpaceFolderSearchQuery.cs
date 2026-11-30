using FtsLib.Search;
using global::FastDocView;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The folder search's query language: the library search's own (wildcards "*" "?", grammatical forms "%", fuzzy "~",
/// spelling variants "^", inflections "+", synonyms "=", OR "|", quoted phrases, several words within a word distance
/// and in order), matched against each paragraph's text with no index (FtsLib's <see cref="FtsTextQuery"/>).
///
/// Speed first: a single plain word has no language to read, so it returns null here and the search stays FastDocView's
/// raw substring pass over the file's bytes - nothing is buffered or tokenized. Only a query that needs the language pays
/// for it, and FtsTextQuery looks for each group's letters in the paragraph (one vectorised search) before it tokenizes.
/// </summary>
internal sealed class UserSpaceFolderSearchQuery : IWordSearchQuery
{
    private const string OperatorSigns = "*%~?^+=|";

    private readonly FtsTextQuery _query;

    private UserSpaceFolderSearchQuery(FtsTextQuery query) => _query = query;

    /// <summary>The query's language rules, or null when it is one plain word (the substring search answers it exactly).</summary>
    public static UserSpaceFolderSearchQuery? TryCompile(string query, int maxWordDistance, bool requireOrdered)
    {
        string typed = query.Trim();
        if (typed.Length == 0) return null;
        bool severalWords = typed.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Length > 1;
        if (!severalWords && typed.IndexOfAny(OperatorSigns.ToCharArray()) < 0) return null;

        // '+' and '=' words become OR groups of their related forms before the language reads them, as on the library search.
        if (SeforimDbFtsRelatedFormExpander.HasRelatedMarker(typed))
        {
            var expander = new SeforimDbFtsRelatedFormExpander();
            if (expander.IsAvailable) typed = expander.RewriteQuery(typed);
        }
        FtsTextQuery? compiled = FtsTextQuery.Compile(typed, maxWordDistance, requireOrdered);
        return compiled is null ? null : new UserSpaceFolderSearchQuery(compiled);
    }

    public int CountMatches(string paragraph) => _query.Matches(paragraph) ? 1 : 0;

    /// <summary>Where the first matching word starts in the text; -1 when none does.</summary>
    public int FirstMatchStart(string text) => _query.FirstMatchStart(text);

    /// <summary>The matching words of the text as (start, length) pairs.</summary>
    public int[] MatchRanges(string text) => _query.MatchRanges(text);
}
