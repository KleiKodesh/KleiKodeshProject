using System;
using System.Collections.Generic;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// SQL of the search-expansion artifact (expansion-routed.db): a small database, so its
    /// statements sit at the top of this, its one queries file. Plain rows only; the rules
    /// (reading weights, channels, trust, shape guards) are <see cref="SeforimDbFtsRelatedFormExpander"/>'s.
    /// </summary>
    internal static class SearchExpansionDbQueries
    {
        private const string LemmasSql =
            "SELECT lemma, weight FROM fold WHERE surface = @s ORDER BY weight DESC, lemma";
        private const string LemmasNoWeightSql =
            "SELECT lemma, 1.0 FROM fold WHERE surface = @s ORDER BY lemma";
        private const string FormsSql =
            "SELECT form, channel, source FROM exp WHERE lemma = @l ORDER BY rank";
        private const string FoldHasWeightSql =
            "SELECT 1 FROM pragma_table_info('fold') WHERE name = 'weight'";

        /// <summary>One open artifact for one query rewrite: both statements prepared once.</summary>
        internal sealed class Session : IDisposable
        {
            private readonly SqliteConnection _connection;
            private readonly SqliteCommand _lemmas;
            private readonly SqliteParameter _surface;
            private readonly SqliteCommand _forms;
            private readonly SqliteParameter _lemma;

            /// <param name="foldHasWeight">Whether the artifact's fold table has a weight column,
            /// when the caller already knows; null = read it now (returned in hasWeight).</param>
            public Session(string databasePath, bool? foldHasWeight, out bool hasWeight)
            {
                _connection = SqliteConnectionFactory.OpenCorpusRead(databasePath);
                if (foldHasWeight is bool known) hasWeight = known;
                else
                {
                    using var probe = _connection.CreateCommand();
                    probe.CommandText = FoldHasWeightSql;
                    hasWeight = probe.ExecuteScalar() != null;
                }
                _lemmas = _connection.CreateCommand();
                _lemmas.CommandText = hasWeight ? LemmasSql : LemmasNoWeightSql;
                _surface = _lemmas.Parameters.Add("@s", SqliteType.Text);
                _forms = _connection.CreateCommand();
                _forms.CommandText = FormsSql;
                _lemma = _forms.Parameters.Add("@l", SqliteType.Text);
            }

            /// <summary>The surface's (lemma, weight) rows, heaviest first; a null lemma or
            /// weight comes back as null / 1.</summary>
            public List<(string? Lemma, double Weight)> ReadLemmas(string surface)
            {
                _surface.Value = surface;
                var rows = new List<(string? Lemma, double Weight)>(2);
                using var reader = _lemmas.ExecuteReader();
                while (reader.Read())
                    rows.Add((reader.IsDBNull(0) ? null : reader.GetString(0), reader.IsDBNull(1) ? 1.0 : reader.GetDouble(1)));
                return rows;
            }

            /// <summary>The lemma's (form, channel, source) rows in rank order, streamed: the
            /// caller stops reading once it has enough.</summary>
            public IEnumerable<(string Form, string Channel, string Source)> ReadForms(string lemma)
            {
                _lemma.Value = lemma;
                using var reader = _forms.ExecuteReader();
                while (reader.Read()) yield return (reader.GetString(0), reader.GetString(1), reader.GetString(2));
            }

            public void Dispose()
            {
                _forms.Dispose();
                _lemmas.Dispose();
                _connection.Dispose();
            }
        }
    }
}
