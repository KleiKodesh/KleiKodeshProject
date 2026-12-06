using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>Texts to match in the library search's query language (a PDF's pages, read by pdf.js in the page), with the
/// language's word distance (null = no limit) and word order.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class TextLanguageSearchArgs
{
    public string Query { get; set; } = "";
    public string[] Texts { get; set; } = [];
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
}

/// <summary>Per text (same order): how many words matched (0 = the text does not match), and the words that matched in
/// matching texts (the page marks those). Language false: the query needs no language (one plain word), nothing searched.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class TextLanguageSearchResult
{
    public bool Language { get; set; }
    public int[] Counts { get; set; } = [];
    public string[] Words { get; set; } = [];
}

/// <summary>
/// The library search's query language over texts the caller read itself: the same compiled query as the folder search
/// and FastDocView's language search (<see cref="UserSpaceFolderSearchQuery"/>). A text matches when the whole query
/// holds in it; its count is its matched words (what is marked), so counts and marks agree.
/// </summary>
public static class UserSpaceTextLanguageSearch
{
    public static TextLanguageSearchResult Search(TextLanguageSearchArgs args)
    {
        UserSpaceFolderSearchQuery? compiled = UserSpaceFolderSearchQuery.TryCompile(args.Query ?? "", args.MaxWordDistance ?? int.MaxValue,
                                                                                     args.RequireOrdered, collectWords: true);
        if (compiled is null) return new TextLanguageSearchResult();
        string[] texts = args.Texts ?? [];
        var counts = new int[texts.Length];
        for (int i = 0; i < texts.Length; i++)
        {
            string text = texts[i] ?? "";
            if (compiled.CountMatches(text) > 0) counts[i] = Math.Max(1, compiled.MatchRanges(text).Length / 2);
        }
        return new TextLanguageSearchResult { Language = true, Counts = counts, Words = compiled.TakeWords() };
    }
}
