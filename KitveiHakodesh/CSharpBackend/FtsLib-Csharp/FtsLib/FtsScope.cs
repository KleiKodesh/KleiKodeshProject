using System.Collections.Generic;
using System.Text;

namespace FtsLib
{
    /// <summary>
    /// The part of the index a search looks in, run by FTS5 itself: every line carries its scope
    /// keys as index tokens (<see cref="IFtsScopedCorpus"/>), so a scope is just more MATCH terms
    /// and FTS5 intersects the posting lists - nothing outside the scope is read or returned.
    ///
    /// A line is in scope when ANY clause takes it. A clause takes the lines carrying its key
    /// (null = every line) except those carrying one of its <see cref="FtsScopeClause.Except"/>
    /// keys. No clauses = nothing. With <see cref="RequireAny"/>, a line must also carry one of
    /// those keys.
    /// </summary>
    public sealed class FtsScope
    {
        public List<FtsScopeClause> AnyOf { get; } = new List<FtsScopeClause>();
        /// <summary>Null = no further condition; otherwise a line must carry one of these keys
        /// (empty = nothing is in scope).</summary>
        public List<string> RequireAny { get; set; }

        /// <summary>Lines inside any of these scopes are left out - the books a widened filter
        /// already searched, so only the added ones are looked in. One level deep: their own
        /// Without lists are ignored.</summary>
        public List<FtsScope> Without { get; } = new List<FtsScope>();

        /// <summary>This scope with nothing left out as already searched (<see cref="Without"/>).</summary>
        public FtsScope WithNothingSearched()
        {
            var all = new FtsScope { RequireAny = RequireAny };
            all.AnyOf.AddRange(AnyOf);
            return all;
        }

        /// <summary>True when no line can be in scope.</summary>
        public bool IsEmpty => AnyOf.Count == 0 || (RequireAny != null && RequireAny.Count == 0);

        /// <summary>True when the scope takes every line.</summary>
        public bool IsEverything => RequireAny == null && Without.Count == 0
            && AnyOf.Exists(c => c.Key == null && c.Except.Count == 0);

        /// <summary>Every line.</summary>
        public static FtsScope Everything() => new FtsScope { AnyOf = { new FtsScopeClause() } };
    }

    /// <summary>
    /// A set of index positions as a bitmap (bit p of byte p / 8, least significant bit first):
    /// the results a caller already holds, which a search then skips - no fetch, no check, no
    /// snippet. About 1.4 MB for 11 million lines.
    /// </summary>
    public sealed class FtsPositionSet
    {
        private readonly byte[] _bits;
        public FtsPositionSet(byte[] bits) { _bits = bits ?? System.Array.Empty<byte>(); }
        public bool Contains(long position)
        {
            long at = position >> 3;
            return position >= 0 && at < _bits.Length && (_bits[at] & (1 << (int)(position & 7))) != 0;
        }
    }

    public sealed class FtsScopeClause
    {
        /// <summary>The scope key the lines must carry; null = every line.</summary>
        public string Key { get; set; }
        /// <summary>Lines carrying any of these keys are left out.</summary>
        public List<string> Except { get; } = new List<string>();
    }

    /// <summary>How scope keys are written into the index: a private-use prefix no text token
    /// carries, so a key can never match a word (or a word a key).</summary>
    public static class FtsScopeTokens
    {
        private const char Prefix = '';

        public static string Token(string key) => Prefix + key;

        /// <summary>The MATCH expression for <paramref name="query"/> (an FTS5 expression) inside
        /// <paramref name="scope"/>; null = the scope takes nothing.</summary>
        public static string Restrict(string query, FtsScope scope)
        {
            if (scope == null) return query;
            if (scope.IsEmpty) return null;
            string inside = Inside(query, scope);
            var without = new StringBuilder();
            foreach (var searched in scope.Without)
            {
                if (searched == null || searched.IsEmpty) continue;
                if (searched.IsEverything) return null;   // everything was searched already
                if (without.Length > 0) without.Append(" OR ");
                without.Append('(').Append(Inside(query, searched)).Append(')');
            }
            return without.Length == 0 ? inside : "(" + inside + ") NOT (" + without + ")";
        }

        /// <summary>The scope's clauses and its RequireAny, without its Without list.</summary>
        private static string Inside(string query, FtsScope scope)
        {
            var sb = new StringBuilder();
            foreach (var clause in scope.AnyOf)
            {
                if (sb.Length > 0) sb.Append(" OR ");
                sb.Append('(');
                if (clause.Key == null) sb.Append('(').Append(query).Append(')');
                else sb.Append("((").Append(query).Append(") AND ").Append(Quote(clause.Key)).Append(')');
                if (clause.Except.Count > 0)
                {
                    sb.Append(" NOT (");
                    for (int i = 0; i < clause.Except.Count; i++)
                    {
                        if (i > 0) sb.Append(" OR ");
                        sb.Append(Quote(clause.Except[i]));
                    }
                    sb.Append(')');
                }
                sb.Append(')');
            }
            if (scope.RequireAny == null) return sb.ToString();
            var required = new StringBuilder();
            foreach (string key in scope.RequireAny)
            {
                if (required.Length > 0) required.Append(" OR ");
                required.Append(Quote(key));
            }
            return "(" + sb + ") AND (" + required + ")";
        }

        private static string Quote(string key) => "\"" + Token(key).Replace("\"", "\"\"") + "\"";
    }
}
