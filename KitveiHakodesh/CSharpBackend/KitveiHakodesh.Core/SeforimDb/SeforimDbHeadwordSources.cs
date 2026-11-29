using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The five reference works inside the library that the dictionary looks words up in
    /// (מצודת ציון, מלבי"ם, מחברת מנחם, מיקרופדיה, ספר הערוך): which books each one is, how a
    /// headword is marked in its lines, and how a headword splits into lookup words.
    ///
    /// Pure logic, no SQL. Shared by the headword index build (compressed libraries) and the
    /// live text search (plain libraries), so both find exactly the same entries.
    /// </summary>
    public static class SeforimDbHeadwordSources
    {
        /// <summary>One reference work. <see cref="Title"/> is a LIKE pattern when
        /// <see cref="TitleIsPattern"/>, else the exact title. <see cref="LineLike"/> narrows the
        /// live search to lines that can hold a headword at all.</summary>
        public sealed record Source(string Name, string Title, bool TitleIsPattern, Regex Headword, string LineLike);

        public static readonly IReadOnlyList<Source> All = new[]
        {
            new Source("metzudat", "%מצודת ציון%", true, new Regex(@"^<b>([^<]+?)</b>"), "<b>%"),
            new Source("malbim", "%מלבי%באור המילות%", true, new Regex(@"^<b>([^<]+?)</b>"), "<b>%"),
            new Source("menachem", "%מחברת מנחם%", true, new Regex(@"<big>\s*‎?\s*([^\s<]+)\s*</big>"), "%<big>%"),
            // Zayit marks an entry <h2>; Otzaria <h3> (its <h2> is the letter heading, which has no gloss and is dropped later).
            new Source("micropedia", "%מיקרופדיה%", true, new Regex(@"<h[23]>([^<]+?)</h[23]>"), "%<h%"),
            new Source("aruch", "ספר הערוך", false, new Regex(@"<big>([^<]+?)</big>"), "%<big>%"),
        };

        public static Source? ByName(string name)
        {
            foreach (var s in All) if (s.Name == name) return s;
            return null;
        }

        private static readonly Regex Punctuation = new("[.,;:?\"״׳]");
        private static readonly Regex TokenSplit = new(@"[,\s]+");

        /// <summary>The lookup words of a line's headword (empty when the line has none): each
        /// word, plus the whole headword, punctuation stripped.</summary>
        public static HashSet<string> HeadwordWords(Source source, string content)
        {
            var words = new HashSet<string>(StringComparer.Ordinal);
            var m = source.Headword.Match(content);
            if (!m.Success) return words;
            string normalized = Punctuation.Replace(m.Groups[1].Value.Trim(), " ").Trim();
            if (normalized.Length == 0) return words;
            foreach (var token in TokenSplit.Split(normalized))
                if (token.Length > 0) words.Add(token);
            words.Add(normalized);
            return words;
        }

        /// <summary>Does <paramref name="word"/> answer <paramref name="term"/> at this tier:
        /// "exact" (equal), "prefix" (starts with, not equal), "contains" (contains, not starting with).</summary>
        public static bool Matches(string word, string term, string mode) => mode switch
        {
            "prefix" => word.StartsWith(term, StringComparison.Ordinal) && word != term,
            "contains" => word.Contains(term, StringComparison.Ordinal) && !word.StartsWith(term, StringComparison.Ordinal),
            _ => word == term,
        };
    }
}
