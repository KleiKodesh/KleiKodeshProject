using FastDocView;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// A document search of several plain words, as the book view matches them (<see cref="SeforimDbLineTextScan.PhraseWords"/>):
/// in order, each directly after the previous, whatever spaces or punctuation stand between them. The library hands over one
/// paragraph / cell / line at a time, so a phrase never crosses two of them. The page marks the same places
/// (vue-frontend searchPhrase.ts, `withinLine`).
/// </summary>
internal sealed class WordPhraseSearchQuery : IWordSearchQuery
{
    private readonly string[] _words;
    private readonly SeforimDbLineTextScan.Matcher _matcher;

    private WordPhraseSearchQuery(string[] words)
    {
        _words = words;
        _matcher = new SeforimDbLineTextScan.Matcher(words);
    }

    /// <summary>How the typed text is searched: several words by a phrase query, one word as the library's own (faster) substring search.</summary>
    public static (string Query, IWordSearchQuery? Phrase) Read(string query, bool matchCase)
    {
        string[] words = SeforimDbLineTextScan.PhraseWords(query);
        if (words.Length == 0) return (query, null);
        if (words.Length == 1) return (words[0], null);
        // the library folds the paragraphs' case itself
        if (!matchCase) for (int i = 0; i < words.Length; i++) words[i] = words[i].ToLowerInvariant();
        return (query, new WordPhraseSearchQuery(words));
    }

    public int CountMatches(string paragraph)
    {
        // most paragraphs lack one of the words: told without a matcher
        foreach (string word in _words) if (paragraph.IndexOf(word, StringComparison.Ordinal) < 0) return 0;
        // its own matcher per paragraph: one query serves every thread of a search
        return SeforimDbLineTextScan.CountInPlain(paragraph, _matcher.CloneForThread());
    }
}
