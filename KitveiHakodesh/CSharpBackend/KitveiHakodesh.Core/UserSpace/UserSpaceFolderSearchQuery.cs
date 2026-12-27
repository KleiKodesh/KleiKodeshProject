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
internal sealed class UserSpaceFolderSearchQuery : IWordSearchSpanQuery
{
    private const string OperatorSigns = "*%~?^+=|";

    private readonly FtsTextQuery _query;
    /// <summary>The words that matched, kept when asked (the in-document search marks them). Shared by every thread of one search.</summary>
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte>? _words;

    private UserSpaceFolderSearchQuery(FtsTextQuery query, bool collectWords)
    {
        _query = query;
        if (collectWords) _words = new(StringComparer.Ordinal);
    }

    /// <summary>The query's language rules, or null when it is one plain word (the substring search answers it exactly).</summary>
    public static UserSpaceFolderSearchQuery? TryCompile(string query, int maxWordDistance, bool requireOrdered, bool collectWords = false)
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
        return compiled is null ? null : new UserSpaceFolderSearchQuery(compiled, collectWords);
    }

    public int CountMatches(string paragraph)
    {
        if (!_query.Matches(paragraph)) return 0;
        if (_words is not null)
        {
            int[] ranges = _query.MatchRanges(paragraph);
            for (int i = 0; i + 1 < ranges.Length; i += 2) _words.TryAdd(paragraph.Substring(ranges[i], ranges[i + 1]), 0);
        }
        return 1;
    }

    /// <summary>The paragraph's matches, each once, with its words as (start, length, word position) triples (<see cref="FtsTextQuery.MatchWindows"/>).</summary>
    public List<int[]> MatchWindows(string paragraph)
    {
        List<int[]> matches = _query.MatchWindows(paragraph);
        if (_words is not null)
            foreach (int[] match in matches)
                for (int i = 0; i < match.Length; i += 3) _words.TryAdd(paragraph.Substring(match[i], match[i + 1]), 0);
        return matches;
    }

    /// <summary>Find / replace: the matches' places, and which of them a replace takes (the rule: <see cref="FtsTextQuery.MatchSpans"/>).</summary>
    public IReadOnlyList<WordSearchSpan> MatchSpans(string paragraph)
    {
        if (CountMatches(paragraph) == 0) return [];      // notes the matched words
        int[] triples = _query.MatchSpans(paragraph);
        var spans = new WordSearchSpan[triples.Length / 3];
        for (int i = 0; i < spans.Length; i++) spans[i] = new WordSearchSpan(triples[3 * i], triples[3 * i + 1], triples[3 * i + 2] == 1);
        return spans;
    }

    /// <summary>The words matched since the last call (collected only when asked for).</summary>
    public string[] TakeWords()
    {
        if (_words is null) return [];
        string[] words = _words.Keys.ToArray();
        _words.Clear();
        return words;
    }

    /// <summary>Where the first matching word starts in the text; -1 when none does.</summary>
    public int FirstMatchStart(string text) => _query.FirstMatchStart(text);

    /// <summary>The matching words of the text as (start, length) pairs.</summary>
    public int[] MatchRanges(string text) => _query.MatchRanges(text);
}
