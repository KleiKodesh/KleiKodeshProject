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

        /// <summary>True when no line can be in scope.</summary>
        public bool IsEmpty => AnyOf.Count == 0 || (RequireAny != null && RequireAny.Count == 0);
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
