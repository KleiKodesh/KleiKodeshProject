using System;
using System.Collections.Generic;
using FtsLib.Tokenization;

namespace FtsLib.Search
{
    /// <summary>
    /// The library search's query language matched against TEXT, with no index: the same parser
    /// (<see cref="QueryParser"/>), so a query means the same here as in the library search.
    /// For a caller that reads text itself (the computer-folder search): each paragraph's text in,
    /// whether it matches out.
    ///
    /// A query is groups (AND across, OR within - "a | b"). A word of the text matches a group's
    /// alternative when it is:
    ///   - the literal word;
    ///   - a wildcard match ('*' any letters, capped as the index expander caps them; '?' makes the
    ///     previous letter optional), a pattern with a one-letter anchor is skipped like the index
    ///     skips it;
    ///   - within the fuzzy distance ("word~", "word~2");
    ///   - the word behind a grammatical prefix / before a grammatical suffix ("%word", "word%");
    ///   - a spelling variant ("^word").
    /// A paragraph matches when every group is covered (and, when asked, within the word distance
    /// and in query order; quoted phrases adjacent and in order).
    ///
    /// Thread safe: a compiled query is read-only; the scratch is per thread.
    /// </summary>
    public sealed class FtsTextQuery
    {
        private const int MaxSlots = 63;

        private readonly Slot[] _slots;
        private readonly int _denominator;          // group count, skipped slots included (the word distance's slot count)
        private readonly int _maxWordDistance;
        private readonly bool _ordered;
        private bool _endsWithGeresh;               // the query as typed ends with one (the terms hold no quotes)
        private readonly int[][] _phrases;          // each: the slot indexes that must be adjacent and in order

        [ThreadStatic] private static TokenStream _tokenStream;
        [ThreadStatic] private static List<int>[] _positions;

        private FtsTextQuery(Slot[] slots, int denominator, int maxWordDistance, bool ordered, int[][] phrases)
        {
            _slots = slots; _denominator = denominator; _maxWordDistance = maxWordDistance; _ordered = ordered; _phrases = phrases;
        }

        /// <summary>True when the query holds nothing to match.</summary>
        public bool IsEmpty => _slots.Length == 0;

        /// <summary>The query compiled, or null when it holds no word.</summary>
        /// <param name="query">The query as typed (a '+' / '=' word is expected already rewritten).</param>
        /// <param name="maxWordDistance">How many words may lie between the first and last matched word.</param>
        /// <param name="requireOrdered">The words must appear in query order.</param>
        public static FtsTextQuery Compile(string query, int maxWordDistance = int.MaxValue, bool requireOrdered = false)
        {
            ParsedQuery parsed = QueryParser.Parse(query);
            if (parsed.IsEmpty) return null;
            var slots = new List<Slot>();
            var slotOfGroup = new int[parsed.Groups.Count];
            for (int g = 0; g < parsed.Groups.Count; g++)
            {
                Slot slot = Slot.From(parsed.Groups[g]);
                bool kept = !slot.IsSkipped && slots.Count < MaxSlots;
                slotOfGroup[g] = kept ? slots.Count : -1;
                if (kept) slots.Add(slot);
            }
            var phrases = new List<int[]>();
            foreach (var phrase in parsed.Phrases)
            {
                var members = new List<int>();
                foreach (int g in phrase) if (slotOfGroup[g] >= 0) members.Add(slotOfGroup[g]);
                if (members.Count == phrase.Count) phrases.Add(members.ToArray());
            }
            return new FtsTextQuery(slots.ToArray(), parsed.Groups.Count, maxWordDistance, requireOrdered, phrases.ToArray())
            {
                _endsWithGeresh = query.TrimEnd() is { Length: > 0 } typed && HebrewChars.IsGeresh(typed[typed.Length - 1]),
            };
        }

        /// <summary>True when the text holds a char the tokenizer removes or rewrites INSIDE a word (a transparent char - quote, dot, sign,
        /// direction mark - with text on both sides, or a Hebrew presentation form): the word's letters may then not be in the text as written.</summary>
        private static bool HasWordInternalSign(string text)
        {
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c >= (char)0xFB1D && c <= (char)0xFB4F) return true;
                if (!HebrewChars.IsTransparent(c) && !HebrewChars.IsGeresh(c) && !HebrewChars.IsGershayim(c)) continue;
                if (i > 0 && i + 1 < text.Length && !char.IsWhiteSpace(text[i - 1]) && !char.IsWhiteSpace(text[i + 1])) return true;
            }
            return false;
        }

        /// <summary>The cheap test before tokenizing: every group's letters must be in the text as a substring (read with
        /// one vectorised search each). Skipped when a group has no such letters to look for (fuzzy, grammatical forms) or
        /// the text holds a sign the tokenizer would remove from inside a word - the full test then decides.</summary>
        private bool MayMatch(string text)
        {
            if (HasWordInternalSign(text)) return true;
            for (int s = 0; s < _slots.Length; s++)
            {
                string[] anchors = _slots[s].Anchors;
                if (anchors.Length == 0) continue;
                bool found = false;
                for (int a = 0; a < anchors.Length && !found; a++)
                    found = text.IndexOf(anchors[a], StringComparison.OrdinalIgnoreCase) >= 0;
                if (!found) return false;
            }
            return true;
        }

        /// <summary>The start (in the text as given) of the first word that matches any group; -1 when none does. For a preview.</summary>
        public int FirstMatchStart(string text)
        {
            if (_slots.Length == 0 || string.IsNullOrEmpty(text)) return -1;
            var tokens = (_tokenStream ??= new TokenStream()).Tokenize(text);
            for (int t = 0; t < tokens.Count; t++)
                for (int s = 0; s < _slots.Length; s++)
                    if (_slots[s].Matches(tokens[t].NormSpan)) return tokens[t].RawStart;
            return -1;
        }

        /// <summary>The words of the text that match any group, as (start, length) pairs in the text as given - what a result row marks.</summary>
        public int[] MatchRanges(string text)
        {
            if (_slots.Length == 0 || string.IsNullOrEmpty(text)) return Array.Empty<int>();
            var tokens = (_tokenStream ??= new TokenStream()).Tokenize(text);
            var ranges = new List<int>();
            for (int t = 0; t < tokens.Count; t++)
            {
                bool matched = false;
                for (int s = 0; s < _slots.Length && !matched; s++) matched = _slots[s].Matches(tokens[t].NormSpan);
                if (!matched) continue;
                int start = tokens[t].RawStart;
                ranges.Add(start); ranges.Add(WordEnd(text, start) - start);
            }
            return ranges.ToArray();
        }

        /// <summary>Where the word starting at <paramref name="start"/> ends in the text as written.</summary>
        private static int WordEnd(string text, int start)
        {
            int end = start;
            while (end < text.Length && (char.IsLetterOrDigit(text[end]) || (text[end] >= (char)0x0591 && text[end] <= (char)0x05C7)
                   || text[end] == (char)34 || text[end] == (char)39 || text[end] == (char)0x05F3 || text[end] == (char)0x05F4)) end++;
            // a quote that closes the word is not part of it
            while (end > start + 1 && (text[end - 1] == (char)34 || text[end - 1] == (char)39) && !char.IsLetter(text[end - 1])) end--;
            return end;
        }

        /// <summary>
        /// The text's matches, each counted once: the closest words that cover every group within the word distance (in query order when
        /// asked), left to right, no word in two matches. Per match its words as (start, length, word position) triples, ascending.
        /// A word of the query that stands alone, outside any match, is in none. Not empty exactly when <see cref="Matches"/> is true.
        /// </summary>
        public List<int[]> MatchWindows(string text)
        {
            var matches = new List<int[]>();
            if (!Matches(text)) return matches;
            var tokens = (_tokenStream ??= new TokenStream()).Tokenize(text);
            int slots = _slots.Length;
            var at = new List<int>[slots];              // per group: the tokens that match it, ascending
            for (int s = 0; s < slots; s++)
            {
                at[s] = new List<int>();
                for (int t = 0; t < tokens.Count; t++) if (_slots[s].Matches(tokens[t].NormSpan)) at[s].Add(t);
            }
            long maxSpan = _maxWordDistance == int.MaxValue ? long.MaxValue : (long)_maxWordDistance + (_denominator - 1);
            // a quoted phrase's words count where the phrase stands
            var inPhrase = new List<int>[slots];
            foreach (int[] phrase in _phrases)
                for (int i = 0; i < phrase.Length; i++) inPhrase[phrase[i]] = new List<int>();
            foreach (int[] phrase in _phrases)
                foreach (int first in at[phrase[0]])
                {
                    var members = new int[phrase.Length];
                    members[0] = first;
                    bool all = true;
                    for (int i = 1; i < phrase.Length && all; i++)
                    {
                        members[i] = at[phrase[i]].Find(t => tokens[t].Position == tokens[first].Position + i);
                        all = members[i] > first;
                    }
                    if (all) for (int i = 0; i < phrase.Length; i++) inPhrase[phrase[i]].Add(members[i]);
                }
            var strict = new List<int>[slots];
            for (int s = 0; s < slots; s++) strict[s] = inPhrase[s] ?? at[s];
            CollectWindows(strict);
            // Matches asks for the phrase and the distance separately: a text that holds each, but not together, still matches
            if (matches.Count == 0 && _phrases.Length > 0) CollectWindows(at);
            return matches;

            void CollectWindows(List<int>[] places)
            {
                var chosen = new int[slots];
                int after = -1;                         // the last token of the match before
                while (true)
                {
                    // the first place each group can have after the last match; the window then slides until it is close enough
                    int last = after;
                    for (int s = 0; s < slots; s++)
                    {
                        int from = _ordered && s > 0 ? chosen[s - 1] : after;
                        chosen[s] = Next(places[s], from);
                        if (chosen[s] < 0) return;
                        last = Math.Max(last, chosen[s]);
                    }
                    // everything up to `last` is covered: each group's nearest place before the end
                    int limit = last;
                    for (int s = slots - 1; s >= 0; s--)
                    {
                        chosen[s] = _ordered && s < slots - 1 ? Previous(places[s], chosen[s + 1] - 1) : Previous(places[s], limit);
                    }
                    int start = int.MaxValue;
                    foreach (int t in chosen) start = Math.Min(start, t);
                    if (tokens[last].Position - tokens[start].Position > maxSpan) { after = start; continue; }
                    var words = new SortedSet<int>(chosen);
                    var match = new List<int>(words.Count * 3);
                    foreach (int t in words)
                    {
                        int raw = tokens[t].RawStart;
                        match.Add(raw); match.Add(WordEnd(text, raw) - raw); match.Add(tokens[t].Position);
                    }
                    matches.Add(match.ToArray());
                    after = last;
                }
            }

            static int Next(List<int> places, int after)
            {
                int i = places.BinarySearch(after + 1);
                if (i < 0) i = ~i;
                return i < places.Count ? places[i] : -1;
            }
            static int Previous(List<int> places, int upTo)
            {
                int i = places.BinarySearch(upTo);
                if (i < 0) i = ~i - 1;
                return places[i];
            }
        }

        /// <summary>
        /// The matches of the text as (start, length, 1 or 0) triples, ascending; empty when the text does not match. THE rule of
        /// find / replace for a query of several words: words standing next to each other in the typed order are ONE match
        /// (1: it can be replaced whole, from the first word to the last); any other matching word is a match of its own that is
        /// only shown (0). A query of one word: each matching word, replaceable. A word the engine skips (a pattern of one letter) leaves nothing replaceable.
        /// </summary>
        public int[] MatchSpans(string text)
        {
            if (!Matches(text)) return Array.Empty<int>();
            var tokens = (_tokenStream ??= new TokenStream()).Tokenize(text);
            bool noneSkipped = _slots.Length == _denominator;
            var spans = new List<int>();
            for (int t = 0; t < tokens.Count;)
            {
                int together = 0;
                while (together < _slots.Length && t + together < tokens.Count && tokens[t + together].Position == tokens[t].Position + together
                       && _slots[together].Matches(tokens[t + together].NormSpan)) together++;
                bool isWhole = together == _slots.Length;
                if (!isWhole)
                {
                    bool matched = false;
                    for (int s = 0; s < _slots.Length && !matched; s++) matched = _slots[s].Matches(tokens[t].NormSpan);
                    if (!matched) { t++; continue; }
                    together = 1;
                }
                int start = tokens[t].RawStart, end = tokens[t + together - 1].RawEnd;
                // the tokenizer keeps any ' that closes a word: a closing quotation mark, unless the query has it too
                if (!_endsWithGeresh && end > start + 1 && HebrewChars.IsGeresh(text[end - 1])) end--;
                spans.Add(start); spans.Add(end - start); spans.Add(isWhole && noneSkipped ? 1 : 0);
                t += together;
            }
            return spans.ToArray();
        }

        /// <summary>Whether the text (one paragraph) matches the query.</summary>
        public bool Matches(string text)
        {
            if (_slots.Length == 0 || string.IsNullOrEmpty(text)) return false;
            if (!MayMatch(text)) return false;
            var tokens = (_tokenStream ??= new TokenStream()).Tokenize(text);

            var positions = _positions ??= NewPositionLists();
            for (int s = 0; s < _slots.Length; s++) positions[s].Clear();
            for (int t = 0; t < tokens.Count; t++)
            {
                ReadOnlySpan<char> word = tokens[t].NormSpan;
                int position = tokens[t].Position;
                for (int s = 0; s < _slots.Length; s++)
                    if (_slots[s].Matches(word)) positions[s].Add(position);
            }
            for (int s = 0; s < _slots.Length; s++) if (positions[s].Count == 0) return false;   // a group never seen

            foreach (int[] phrase in _phrases) if (!PhraseHolds(positions, phrase)) return false;

            bool limited = _maxWordDistance != int.MaxValue;
            if (!limited && !_ordered) return true;
            long maxSpan = limited ? (long)_maxWordDistance + (_denominator - 1) : long.MaxValue;
            return _ordered ? OrderedWindowExists(positions, maxSpan) : WindowExists(positions, maxSpan);
        }

        private static List<int>[] NewPositionLists()
        {
            var lists = new List<int>[MaxSlots];
            for (int i = 0; i < lists.Length; i++) lists[i] = new List<int>(4);
            return lists;
        }

        private static bool PhraseHolds(List<int>[] positions, int[] phrase)
        {
            foreach (int start in positions[phrase[0]])
            {
                bool all = true;
                for (int i = 1; i < phrase.Length && all; i++) all = positions[phrase[i]].Contains(start + i);
                if (all) return true;
            }
            return false;
        }

        /// <summary>A window covering every slot, its span (last position - first position) within the limit.</summary>
        private bool WindowExists(List<int>[] positions, long maxSpan)
        {
            int slots = _slots.Length;
            var events = new List<(int Position, int Slot)>();
            for (int s = 0; s < slots; s++) foreach (int p in positions[s]) events.Add((p, s));
            events.Sort((a, b) => a.Position.CompareTo(b.Position));
            var inWindow = new int[slots];
            int covered = 0, left = 0;
            for (int right = 0; right < events.Count; right++)
            {
                if (inWindow[events[right].Slot]++ == 0) covered++;
                while (covered == slots)
                {
                    if (events[right].Position - events[left].Position <= maxSpan) return true;
                    if (--inWindow[events[left].Slot] == 0) covered--;
                    left++;
                }
            }
            return false;
        }

        /// <summary>The slots in query order, each after the previous, within the span of the first to the last.</summary>
        private bool OrderedWindowExists(List<int>[] positions, long maxSpan)
        {
            foreach (int start in positions[0])
            {
                int at = start;
                bool all = true;
                for (int s = 1; s < _slots.Length && all; s++)
                {
                    int next = -1;
                    foreach (int p in positions[s]) if (p > at) { next = p; break; }
                    if (next < 0) all = false; else at = next;
                }
                if (all && at - start <= maxSpan) return true;
            }
            return false;
        }

        /// <summary>One group: its alternatives, each a way a word can match.</summary>
        private sealed class Slot
        {
            private readonly Alternative[] _alternatives;
            public bool IsSkipped { get; }
            /// <summary>Letters of which the text must hold at least one for this group to match; empty = no such letters known.</summary>
            public string[] Anchors { get; }

            private Slot(Alternative[] alternatives, bool skipped)
            {
                _alternatives = alternatives; IsSkipped = skipped;
                var anchors = new List<string>();
                foreach (Alternative alternative in alternatives)
                {
                    List<string> own = alternative.Anchors();
                    if (own == null) { anchors.Clear(); Anchors = Array.Empty<string>(); return; }
                    anchors.AddRange(own);
                }
                Anchors = anchors.ToArray();
            }

            public static Slot From(QueryGroup group)
            {
                var alternatives = new List<Alternative>();
                foreach (SubPattern sub in group.Alternatives)
                {
                    if (sub.IsUnindexed) continue;
                    Alternative alternative = Alternative.From(sub);
                    if (alternative != null) alternatives.Add(alternative);
                }
                // every alternative skipped (too-long literal, one-letter wildcard anchor): no constraint, a position only
                return new Slot(alternatives.ToArray(), alternatives.Count == 0);
            }

            public bool Matches(ReadOnlySpan<char> word)
            {
                foreach (Alternative alternative in _alternatives) if (alternative.Matches(word)) return true;
                return false;
            }
        }

        /// <summary>One way a word matches: any of its literal forms, any of its wildcard patterns, or within a fuzzy distance.</summary>
        private sealed class Alternative
        {
            private HashSet<string> _literals;
            private List<Glob> _globs;
            private string _fuzzyCore;
            private int _fuzzyDistance;

            public static Alternative From(SubPattern sub)
            {
                var result = new Alternative();
                if (sub.IsFuzzy && !sub.IsWildcard)
                {
                    result._fuzzyCore = sub.Pattern;
                    result._fuzzyDistance = Math.Max(1, sub.FuzzyDistance);
                    return result;
                }
                // the pattern's concrete forms: optional letters ('?') both ways, then the grammatical forms around each
                var bases = OptionalForms(sub.Pattern);
                if (bases == null) return null;   // too many '?': the index rejects the pattern too
                var forms = new List<string>();
                foreach (string b in bases)
                {
                    if (sub.GrammarExpandPrefixes && sub.GrammarExpandSuffixes)
                    {
                        foreach (string withPrefix in GrammarExpander.PrefixForms(b))
                            foreach (string both in GrammarExpander.SuffixForms(withPrefix)) forms.Add(both);
                    }
                    else if (sub.GrammarExpandPrefixes) forms.AddRange(GrammarExpander.PrefixForms(b));
                    else if (sub.GrammarExpandSuffixes) forms.AddRange(GrammarExpander.SuffixForms(b));
                    else forms.Add(b);
                }
                if (sub.ExpandKetiv)
                {
                    int plain = forms.Count;
                    for (int i = 0; i < plain; i++)
                        if (forms[i].IndexOf('*') < 0) forms.AddRange(KetivExpander.Expand(forms[i]));
                }
                foreach (string form in forms)
                {
                    if (form.IndexOf('*') < 0) (result._literals ??= new HashSet<string>(StringComparer.Ordinal)).Add(form);
                    else
                    {
                        Glob glob = Glob.From(form);
                        if (glob == null) return null;   // a one-letter anchor: skipped
                        (result._globs ??= new List<Glob>()).Add(glob);
                    }
                }
                return result;
            }

            /// <summary>The letters a matching word must hold (each literal; a wildcard's fixed part), or null when there are none to rely on (fuzzy).</summary>
            public List<string> Anchors()
            {
                if (_fuzzyCore != null) return null;
                var anchors = new List<string>();
                if (_literals != null) anchors.AddRange(_literals);
                if (_globs != null)
                    foreach (Glob glob in _globs)
                    {
                        string anchor = glob.Anchor;
                        if (anchor == null) return null;
                        anchors.Add(anchor);
                    }
                return anchors;
            }

            public bool Matches(ReadOnlySpan<char> word)
            {
                if (_literals != null && InLiterals(word)) return true;
                if (_globs != null) foreach (Glob glob in _globs) if (glob.Matches(word)) return true;
                if (_fuzzyCore != null)
                {
                    if (Math.Abs(word.Length - _fuzzyCore.Length) > _fuzzyDistance) return false;
                    return Levenshtein.Distance(word.ToString(), _fuzzyCore, _fuzzyDistance) <= _fuzzyDistance;
                }
                return false;
            }

            private bool InLiterals(ReadOnlySpan<char> word)
            {
#if NET9_0_OR_GREATER
                return _literals!.GetAlternateLookup<ReadOnlySpan<char>>().Contains(word);
#else
                return _literals!.Contains(word.ToString());
#endif
            }

            /// <summary>Every spelling of a pattern whose '?' marks the previous letter optional; null when it has more '?' than the index allows.</summary>
            private static List<string> OptionalForms(string pattern)
            {
                if (pattern.IndexOf('?') < 0) return new List<string> { pattern };
                var forms = new List<string> { "" };
                int optional = 0;
                for (int i = 0; i < pattern.Length; i++)
                {
                    char c = pattern[i];
                    bool markedOptional = i + 1 < pattern.Length && pattern[i + 1] == '?' && c != '*' && c != '?';
                    if (c == '?') continue;   // consumed by its letter; a stray one is dropped
                    if (markedOptional)
                    {
                        if (++optional > HebrewWildcardExpander.MaxOptionalChars) return null;
                        var with = new List<string>(forms.Count * 2);
                        foreach (string f in forms) { with.Add(f + c); with.Add(f); }
                        forms = with;
                    }
                    else for (int f = 0; f < forms.Count; f++) forms[f] += c;
                }
                return forms;
            }
        }

        /// <summary>A pattern with '*': the anchor text and how many letters each side's '*' may take (the index expander's caps).</summary>
        private sealed class Glob
        {
            private readonly string _pattern;
            private readonly string _anchor;       // the pattern without its leading / trailing '*'
            private readonly bool _leadStar, _trailStar, _innerStar;

            private Glob(string pattern, string anchor, bool leadStar, bool trailStar)
            {
                _pattern = pattern; _anchor = anchor; _leadStar = leadStar; _trailStar = trailStar; _innerStar = anchor.IndexOf('*') >= 0;
            }

            /// <summary>The fixed letters every match holds; null when an inner '*' splits them.</summary>
            public string Anchor => _innerStar ? null : _anchor;

            public static Glob From(string pattern)
            {
                if (HebrewWildcardExpander.AnchorLength(pattern) < HebrewWildcardExpander.MinAnchorLength) return null;
                bool lead = pattern.StartsWith("*", StringComparison.Ordinal);
                bool trail = pattern.Length > 1 && pattern.EndsWith("*", StringComparison.Ordinal);
                return new Glob(pattern, pattern.Trim('*'), lead, trail);
            }

            public bool Matches(ReadOnlySpan<char> word)
            {
                if (_innerStar) return WildcardMatch(_pattern.AsSpan(), word);   // an inner '*' carries no cap
                int maxLead = _leadStar ? HebrewWildcardExpander.MaxPrefixWildcardChars : 0;
                int maxTrail = _trailStar ? HebrewWildcardExpander.MaxSuffixWildcardChars : 0;
                for (int lead = 0; lead <= maxLead; lead++)
                {
                    int trail = word.Length - lead - _anchor.Length;
                    if (trail < 0) break;
                    if (trail > maxTrail) continue;
                    if (word.Slice(lead, _anchor.Length).SequenceEqual(_anchor.AsSpan())) return true;
                }
                return false;
            }

            private static bool WildcardMatch(ReadOnlySpan<char> pattern, ReadOnlySpan<char> text)
            {
                int p = 0, t = 0, star = -1, mark = 0;
                while (t < text.Length)
                {
                    if (p < pattern.Length && pattern[p] != '*' && pattern[p] == text[t]) { p++; t++; }
                    else if (p < pattern.Length && pattern[p] == '*') { star = p++; mark = t; }
                    else if (star >= 0) { p = star + 1; t = ++mark; }
                    else return false;
                }
                while (p < pattern.Length && pattern[p] == '*') p++;
                return p == pattern.Length;
            }
        }
    }
}
