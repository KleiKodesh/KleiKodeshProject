// Origin: KleiKodesh/SeforimLibrarySearchEngine csharp/SeforimSearch.Demo/Host/FtsQuerySyntax.cs (engine 1c70d9f),
// proven equal to the engine's old query path by the engine selftest over the parity query files.
// Copied as one file (appendix H step 4): the engine takes words + flags, each app parses its own syntax.
using System;
using System.Collections.Generic;
using FtsLib.Search;
using System.Globalization;
using SeforimSearch.Engine;

namespace FtsLib.Index
{
    /// <summary>
    /// FtsLib's query syntax parsed into the engine's words + flags (appendix H: the library takes
    /// <see cref="WordSpec"/>s and never parses syntax; each app parses its own). A C# port of
    /// <c>test-support/ftslib-syntax</c> <c>terms(q)</c> (stars stay FtsLib wildcards, for parity):
    /// <list type="bullet">
    /// <item>words cut on space / tab / CR / LF and <c>|</c>, after the paired readings are reduced;</item>
    /// <item><c>a | b</c>: b is an alternative of a (one slot);</item>
    /// <item><c>*</c> / <c>?</c> in a word: <see cref="WordOptions.Wildcard"/>;</item>
    /// <item><c>word~N</c> (N 1..9, clamped to 2; <c>~</c> alone = 1): <see cref="WordOptions.FuzzyDistance"/>;</item>
    /// <item><c>%word</c> / <c>word%</c>: FtsLib's grammar tables;</item>
    /// <item><c>"a b"</c>: <see cref="WordOptions.Phrase"/> id per quoted phrase (Otzaria's quote rule);</item>
    /// <item><c>-word</c>: <see cref="WordOptions.Exclude"/>;</item>
    /// <item><c>a &gt;N b</c>: <see cref="WordOptions.GapToNext"/> N on a (an error at the start / end,
    /// after another <c>&gt;N</c>, on a negative word, or without a number);</item>
    /// <item>FtsLib's <c>^</c> marker (<see cref="WordMarkers"/>): ktiv male / haser with FtsLib's rules
    /// on that word (the <c>^</c> itself is a transparent char to the engine).</item>
    /// </list>
    /// No user regex <c>/.../</c>: the C# package has none (a wrapped query is plain text, as on the
    /// query path without <c>user_regex</c>).
    /// </summary>
    public static class FtsQuerySyntax
    {
        /// <summary>FtsLib allowed <c>~3</c>; the engine's Levenshtein DFA stops at 2.</summary>
        const int MaxFuzzyDistance = 2;

        /// <summary>The words of <paramref name="query"/>. Throws <see cref="FormatException"/>
        /// on a misplaced <c>&gt;N</c>.</summary>
        public static List<WordSpec> Terms(string query)
        {
            string q = query ?? "";
            if (q.IndexOf('(') >= 0) q = SeforimIndex.ReducePairedReadings(q);

            // typed words as the engine cuts them, each with the `|` before it
            var typed = new List<(int Start, int End, bool Piped)>();
            int start = 0;
            bool pipe = false;
            for (int i = 0; i < q.Length; i++)
            {
                char c = q[i];
                if (c == '|' || c == ' ' || c == '\t' || c == '\r' || c == '\n')
                {
                    if (i > start) { typed.Add((start, i, pipe)); pipe = false; }
                    if (c == '|') pipe = true;
                    start = i + 1;
                }
            }
            if (q.Length > start) typed.Add((start, q.Length, pipe));
            var phrases = QuotedPhrases(q, typed);

            var output = new List<WordSpec>();
            bool pendingPipe = false, gapPending = false;
            for (int k = 0; k < typed.Count; k++)
            {
                string raw = q.Substring(typed[k].Start, typed[k].End - typed[k].Start);
                if (raw[0] == '>')
                {
                    if (!int.TryParse(raw.Substring(1), NumberStyles.None, CultureInfo.InvariantCulture, out int n))
                        throw new FormatException("`>` needs a number: " + raw);
                    if (gapPending) throw new FormatException("two `>N` in a row");
                    if (output.Count == 0) throw new FormatException("`>N` at the start");
                    var last = output[output.Count - 1];
                    if (last.Options.Exclude == true) throw new FormatException("a negative word takes no `>N`");
                    last.Options.GapToNext = n;
                    gapPending = true;
                    continue;
                }
                bool exclude = raw.Length > 1 && raw[0] == '-';
                if (exclude) raw = raw.Substring(1);
                if (exclude && gapPending) throw new FormatException("a negative word takes no `>N`");
                gapPending = false;
                var word = WordSpecOf(raw);
                bool searches = Searches(raw);
                pendingPipe |= typed[k].Piped;
                if (pendingPipe && !exclude && output.Count > 0 && output[output.Count - 1].Options.Exclude != true)
                {
                    if (!searches) continue; // skipped: the `|` keeps waiting
                    output[output.Count - 1].Options.AlternativeWords.Add(word);
                    pendingPipe = false;
                    continue;
                }
                if (searches) pendingPipe = false;
                if (exclude) word.Options.Exclude = true;
                else
                {
                    int p = phrases.FindIndex(ph => ph.Contains(k));
                    if (p >= 0) word.Options.Phrase = p;
                }
                output.Add(word);
            }
            if (gapPending) throw new FormatException("`>N` at the end");
            return output;
        }

        /// <summary>One typed word: its operators (FtsLib's piece rule over the whole word) as flags.</summary>
        static WordSpec WordSpecOf(string raw)
        {
            WordMarkers.Split(raw, out bool ketiv, out _, out _, out _);
            bool prefixes = raw.StartsWith("%", StringComparison.Ordinal);
            bool suffixes = raw.EndsWith("%", StringComparison.Ordinal);
            string text = prefixes || suffixes ? raw.Trim('%') : raw;
            int? fuzzy = null;
            int tilde = text.LastIndexOf('~');
            if (tilde >= 0)
            {
                string suffix = text.Substring(tilde + 1).TrimEnd('\'', '׳', '‘', '’', '"', '״', '“', '”');
                if (suffix.Length == 0 || (suffix.Length == 1 && suffix[0] >= '1' && suffix[0] <= '9'))
                {
                    fuzzy = Math.Min(suffix.Length == 0 ? 1 : suffix[0] - '0', MaxFuzzyDistance);
                    text = text.Substring(0, tilde);
                }
            }
            var w = new WordSpec(text);
            if (IsWildcard(raw)) w.Options.Wildcard = text;
            else if (fuzzy.HasValue) w.Options.FuzzyDistance = fuzzy;
            else if (prefixes || suffixes)
            {
                w.Options.FtsLibGrammarPrefixes = prefixes;
                w.Options.FtsLibGrammarSuffixes = suffixes;
            }
            if (ketiv)
            {
                w.Options.KtivMaleHaser = true;
                w.Options.KtivRules = KtivRules.FtsLib;
            }
            return w;
        }

        /// <summary>A word char of the engine's word rule: letters of any script and digits
        /// (marks, quotes and operators are not).</summary>
        static bool IsLetterOrDigit(string s, int i) => char.IsLetterOrDigit(s, i);

        /// <summary>The engine's piece chars: word chars, marks, quotes, transparent chars and the
        /// operators <c>?</c> / <c>%</c>.</summary>
        static bool IsPieceChar(string s, int i)
        {
            char c = s[i];
            if (char.IsLetterOrDigit(s, i)) return true;
            var cat = char.GetUnicodeCategory(s, i);
            if (cat == UnicodeCategory.NonSpacingMark || cat == UnicodeCategory.SpacingCombiningMark
                || cat == UnicodeCategory.EnclosingMark) return true;
            if (char.IsSurrogate(c)) return char.IsLowSurrogate(c) && i > 0 && IsPieceChar(s, i - 1);
            return "'׳‘’\"״“”*[]^$\\+.~`?%".IndexOf(c) >= 0
                || (c >= '​' && c <= '‏') || (c >= '‪' && c <= '‮')
                || (c >= '⁦' && c <= '⁩') || c == '﻿';
        }

        /// <summary>The typed word has a word that can search (a letter or digit).</summary>
        static bool Searches(string raw)
        {
            for (int i = 0; i < raw.Length; i++)
                if (IsLetterOrDigit(raw, i)) return true;
            return false;
        }

        /// <summary>FtsLib's wildcard: a piece holding <c>*</c> or <c>?</c> and a letter or digit.</summary>
        static bool IsWildcard(string raw)
        {
            bool star = false, letter = false;
            for (int i = 0; i <= raw.Length; i++)
            {
                if (i == raw.Length || !IsPieceChar(raw, i))
                {
                    if (star && letter) return true;
                    star = letter = false;
                    continue;
                }
                if (raw[i] == '*' || raw[i] == '?') star = true;
                else if (IsLetterOrDigit(raw, i)) letter = true;
            }
            return false;
        }

        static bool IsPhraseQuote(char c) => c == '"' || c == '״' || c == '“' || c == '”' || c == '„';

        static bool IsSkippedMark(char c) => (c >= '֑' && c <= 'ֽ') || (c >= 'ֿ' && c <= 'ׇ');

        /// <summary>The quoted phrases (Otzaria's <c>smartSearchQuotedPhrases</c>, as the engine's
        /// <c>quoted_phrases</c>): a quote opens a phrase and the next closes it, unless its previous
        /// char (marks skipped) and its next char are both Hebrew letters (an acronym's gershayim);
        /// unclosed or empty phrases are ignored; a typed word belongs to a phrase when it overlaps
        /// the quoted span.</summary>
        static List<List<int>> QuotedPhrases(string q, List<(int Start, int End, bool Piped)> typed)
        {
            static bool Letter(char? c) => c.HasValue && c.Value >= 'א' && c.Value <= 'ת';
            var spans = new List<(int, int)>();
            int? open = null;
            char? previous = null;
            for (int i = 0; i < q.Length; i++)
            {
                char c = q[i];
                char? next = i + 1 < q.Length ? q[i + 1] : (char?)null;
                if (IsPhraseQuote(c) && !(Letter(previous) && Letter(next)))
                {
                    if (open == null) open = i + 1;
                    else
                    {
                        if (q.Substring(open.Value, i - open.Value).Trim().Length > 0) spans.Add((open.Value, i));
                        open = null;
                    }
                }
                if (!IsSkippedMark(c)) previous = c;
            }
            var result = new List<List<int>>();
            foreach (var (s, e) in spans)
            {
                var words = new List<int>();
                for (int k = 0; k < typed.Count; k++)
                    if (typed[k].Start < e && typed[k].End > s) words.Add(k);
                if (words.Count > 0) result.Add(words);
            }
            return result;
        }
    }
}
