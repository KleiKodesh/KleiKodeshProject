using System.Collections.Generic;

namespace FtsLib.Snippets
{
    /// <summary>
    /// Immutable term→group lookup for one query, prepared ONCE and shared by every
    /// snippet build over that query's results — across result lines AND threads.
    ///
    /// Why this exists: SnippetWindowLocator (then SnippetBuilder) used to rebuild the term→group map (plus two
    /// auxiliary term sets) from the raw query groups on EVERY result line. That
    /// made per-snippet cost O(#expanded terms) — at 27k+ expanded terms (*כי*),
    /// the rebuilds dwarfed the actual tokenize-and-window work by an order of
    /// magnitude. Preparing once makes per-line snippet cost independent of the
    /// expansion size.
    ///
    /// Thread safety: all state is frozen at construction; a Dictionary supports
    /// any number of concurrent readers as long as it is never mutated. Builders
    /// on parallel snippet threads share one instance with no locking and no
    /// per-thread copies.
    /// </summary>
    internal sealed class PreparedQueryGroups
    {
        /// <summary>
        /// One query term: its ordinal (0..TermCount-1, first-seen order over the groups) and
        /// the indices of every group that contains it.
        /// </summary>
        public readonly struct PreparedTerm
        {
            public readonly int   Ordinal;
            public readonly int[] Groups;
            internal PreparedTerm(int ordinal, int[] groups) { Ordinal = ordinal; Groups = groups; }
        }

        /// <summary>Term → its ordinal and groups. Frozen after construction.</summary>
        private readonly Dictionary<string, PreparedTerm> _termToGroups;

        /// <summary>The terms by ordinal — what a mark's term ordinal resolves to.</summary>
        private readonly string[] _terms;

        /// <summary>By ordinal: the first group the term was typed in, -1 for a term only an expansion gave.</summary>
        private readonly int[] _typedGroups;

        /// <summary>
        /// Span-keyed view of <see cref="_termToGroups"/> (net9+ alternate lookup, supported by
        /// StringComparer.Ordinal). Lets the snippet path test token membership from a
        /// ReadOnlySpan&lt;char&gt; WITHOUT allocating a per-token string — the dominant cost of
        /// snippet generation over result-heavy queries.
        /// </summary>
#if NET9_0_OR_GREATER
        private readonly Dictionary<string, PreparedTerm>.AlternateLookup<System.ReadOnlySpan<char>> _spanLookup;
#endif

        /// <summary>
        /// Number of AND groups the sliding window must cover. For literal-term
        /// queries every term occurrence is its own group (duplicates included),
        /// matching the historical literal-path semantics.
        /// </summary>
        public int GroupCount { get; }

        /// <summary>True when the query has no terms at all — no snippet possible.</summary>
        public bool IsEmpty => GroupCount == 0;

        /// <summary>Number of distinct terms; ordinals are 0..TermCount-1.</summary>
        public int TermCount => _terms.Length;

        /// <summary>The term with the given ordinal (<see cref="PreparedTerm.Ordinal"/>).</summary>
        public string TermAt(int ordinal) => _terms[ordinal];

        /// <summary>The first group the term was typed in (query order), or -1: an expansion's term.</summary>
        public int TypedGroupAt(int ordinal) => _typedGroups[ordinal];

        /// <summary>Some term is known to be a typed word (<see cref="TypedGroupAt"/>).</summary>
        public bool HasTypedTerms { get; }

        /// <summary>The query is one quoted phrase holding every group: its words stand adjacent, in order.</summary>
        public bool IsWholePhrase { get; }

        private PreparedQueryGroups(Dictionary<string, PreparedTerm> termToGroups, string[] terms, int[] typedGroups,
                                    int groupCount, bool wholePhrase)
        {
            _termToGroups = termToGroups;
            _terms        = terms;
            _typedGroups  = typedGroups;
            HasTypedTerms = System.Array.Exists(typedGroups, g => g >= 0);
            GroupCount    = groupCount;
            IsWholePhrase = wholePhrase;
#if NET9_0_OR_GREATER
            _spanLookup   = termToGroups.GetAlternateLookup<System.ReadOnlySpan<char>>();
#endif
        }

        /// <summary>Group indices for <paramref name="term"/>, or false when the term
        /// is not part of the query.</summary>
        public bool TryGetGroups(string term, out int[] groups)
        {
            bool found = _termToGroups.TryGetValue(term, out var entry);
            groups = entry.Groups;
            return found;
        }

        /// <summary>
        /// Span overload for the snippet scan path.
        ///
        /// Allocation-free on net9+, where a dictionary can be probed by span directly. The
        /// .NET Framework leg has no such API, so it materialises the key — correct, just
        /// paying the per-token string this overload exists to avoid. Keeping ONE signature
        /// means the snippet path is written once for both legs.
        /// </summary>
        public bool TryGetGroups(System.ReadOnlySpan<char> term, out int[] groups)
        {
            bool found = TryGetTerm(term, out var entry);
            groups = entry.Groups;
            return found;
        }

        /// <summary>The term's ordinal and groups — the mark-collection lookup, which needs
        /// WHICH term a token matched, not only that it matched.</summary>
        public bool TryGetTerm(System.ReadOnlySpan<char> term, out PreparedTerm entry)
#if NET9_0_OR_GREATER
            => _spanLookup.TryGetValue(term, out entry);
#else
            => _termToGroups.TryGetValue(term.ToString(), out entry);
#endif

        // ── Factories ─────────────────────────────────────────────────

        /// <summary>
        /// Prepares AND-group semantics: OR within each group, AND across groups
        /// (the shape produced by query expansion — one group per query token).
        /// A term may appear in several groups; it maps to all of them.
        /// </summary>
        /// <param name="typedWords">Per group, the words as typed (<see cref="TypedGroupAt"/>); a word that is
        /// no term of its group is ignored. Null: not known.</param>
        /// <param name="wholePhrase"><see cref="IsWholePhrase"/>.</param>
        public static PreparedQueryGroups FromGroups(
            IReadOnlyList<IReadOnlyCollection<string>> queryGroups,
            IReadOnlyList<IReadOnlyCollection<string>> typedWords = null,
            bool wholePhrase = false)
        {
            var building = new Dictionary<string, List<int>>(System.StringComparer.Ordinal);

            int groupCount = queryGroups?.Count ?? 0;
            for (int gi = 0; gi < groupCount; gi++)
            {
                foreach (var term in queryGroups[gi])
                {
                    if (!building.TryGetValue(term, out var indices))
                        building[term] = indices = new List<int>(1);
                    if (!indices.Contains(gi))
                        indices.Add(gi);
                }
            }

            return Freeze(building, groupCount, typedWords, wholePhrase);
        }

        /// <summary>
        /// Prepares literal-term semantics: every term occurrence is its own AND
        /// group, so a term repeated N times must appear at least N times in the
        /// window (duplicates map to multiple group indices).
        /// </summary>
        public static PreparedQueryGroups FromLiteralTerms(IReadOnlyCollection<string> queryTerms)
        {
            var building = new Dictionary<string, List<int>>(System.StringComparer.Ordinal);

            int g = 0;
            if (queryTerms != null)
            {
                foreach (var term in queryTerms)
                {
                    if (!building.TryGetValue(term, out var indices))
                        building[term] = indices = new List<int>(1);
                    indices.Add(g);
                    g++;
                }
            }

            return Freeze(building, g);
        }

        private static PreparedQueryGroups Freeze(
            Dictionary<string, List<int>> building, int groupCount,
            IReadOnlyList<IReadOnlyCollection<string>> typedWords = null, bool wholePhrase = false)
        {
            var frozen  = new Dictionary<string, PreparedTerm>(building.Count, System.StringComparer.Ordinal);
            var terms   = new string[building.Count];
            int ordinal = 0;
            foreach (var kv in building)   // enumeration = insertion order (never removed from)
            {
                terms[ordinal] = kv.Key;
                frozen[kv.Key] = new PreparedTerm(ordinal, kv.Value.ToArray());
                ordinal++;
            }
            var typedGroups = new int[terms.Length];
            for (int i = 0; i < typedGroups.Length; i++) typedGroups[i] = -1;
            if (typedWords != null)
                for (int g = typedWords.Count - 1; g >= 0; g--)   // down: the first group stays
                    foreach (string word in typedWords[g])
                        if (frozen.TryGetValue(word, out var term) && System.Array.IndexOf(term.Groups, g) >= 0)
                            typedGroups[term.Ordinal] = g;
            return new PreparedQueryGroups(frozen, terms, typedGroups, groupCount, wholePhrase);
        }
    }
}
