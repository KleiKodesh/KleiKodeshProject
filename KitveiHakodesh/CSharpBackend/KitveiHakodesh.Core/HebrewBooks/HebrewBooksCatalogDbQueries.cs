using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.SeforimDbCatalog;

namespace KitveiHakodesh.Core.HebrewBooks
{
    /// <summary>
    /// Searches the bundled HebrewBooks catalog — a listing of what exists upstream on
    /// hebrewbooks.org, not of what is on this machine. Downloading a listed book is
    /// <see cref="HebrewBooksDownloader"/>'s job; these two are split because searching a
    /// local file and fetching over the network are not the same work.
    ///
    /// Schema: hebrewBooks(id, title, author, placeOfPublication, year, pageCount, categories)
    /// plus a one-row _metadata table. Opened read-only. Kept current by the private
    /// KleiKodesh/HebrewBooksCatalog repo, whose monthly workflow commits the refreshed file here.
    ///
    /// The one statement is built per query from the caller's word count, so it stays inline
    /// rather than in a strings file (project rule 5).
    /// </summary>
    public sealed class HebrewBooksCatalogDbQueries
    {
        public const int DefaultSearchLimit = 200;

        private const string SelectColumns =
            "SELECT id, title, author, placeOfPublication, year, pageCount, categories FROM hebrewBooks";

        /// <summary>SQL function registered per connection: the catalog search's index-side
        /// tokenizer (abbreviations expanded, punctuation and vowel points dropped, lowercased).</summary>
        private const string NormalizeFunction = "kh_catalog_norm";

        /// <summary>
        /// Title, author and categories run through the catalog tokenizer, so one LIKE per word
        /// filters inside SQLite and non-matching rows are never materialised.
        /// </summary>
        private const string SearchExpression = "hay";

        /// <summary>Each row tokenized ONCE (materialized), then filtered by one LIKE per word.</summary>
        private const string SearchSource =
            "WITH src AS MATERIALIZED (SELECT id, title, author, placeOfPublication, year, pageCount, categories, "
            + NormalizeFunction + "(coalesce(title,'') || ' ' || coalesce(author,'') || ' ' || coalesce(categories,'')) AS hay"
            + " FROM hebrewBooks) SELECT id, title, author, placeOfPublication, year, pageCount, categories FROM src";

        private readonly string _databasePath;

        public HebrewBooksCatalogDbQueries(string databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath))
                throw new ArgumentException("databasePath is required", nameof(databasePath));

            _databasePath = databasePath;
        }

        /// <summary>
        /// Finds the bundled catalog (HebrewBooks\HebrewBooksCatalog.db in the output, shipped
        /// as Content by this project), or null if it is not installed.
        /// </summary>
        public static string? Locate() =>
            AppFileLocator.FindFile(Path.Combine("HebrewBooks", "HebrewBooksCatalog.db"));

        public string DatabasePath => _databasePath;

        /// <summary>False when no catalog is installed. <see cref="Search"/> returns empty
        /// rather than throwing in that case; the catalog is optional data, not a broken app.</summary>
        public bool IsAvailable => File.Exists(_databasePath);

        /// <summary>
        /// Books whose title, author or categories contain EVERY word of the query.
        /// Sorted by title, capped at <paramref name="limit"/>.
        ///
        /// When <paramref name="localFolder"/> is given, each result is stamped with whether
        /// {id}.pdf is already sitting there — one <c>File.Exists</c> per row, which is why
        /// the limit exists.
        /// </summary>
        public List<HebrewBook> Search(string query, string? localFolder = null, int limit = DefaultSearchLimit)
        {
            var books = new List<HebrewBook>();
            if (!IsAvailable || string.IsNullOrWhiteSpace(query)) return books;

            // Same abbreviation logic as the catalog search: the query side OR-expands every
            // abbreviation's alternatives, the row side is tokenized by the catalog's index
            // tokenizer (SQL function below), so "שו"ע" finds "שולחן ערוך" and back.
            var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
            if (tokens.Count == 0) return books;

            if (limit <= 0) limit = DefaultSearchLimit;

            var where = new StringBuilder();
            var parameters = new List<string>();
            foreach (var token in tokens)
            {
                if (where.Length > 0) where.Append(" AND ");
                where.Append('(');
                for (int a = 0; a < token.Alternatives.Length; a++)
                {
                    if (a > 0) where.Append(" OR ");
                    where.Append('(');
                    var words = token.Alternatives[a];
                    for (int w = 0; w < words.Length; w++)
                    {
                        if (w > 0) where.Append(" AND ");
                        where.Append(SearchExpression).Append(" LIKE @w").Append(parameters.Count);
                        parameters.Add(words[w]);
                    }
                    where.Append(')');
                }
                where.Append(')');
            }

            // limit is an int the caller cannot make into SQL, so it is concatenated;
            // every value that came from text is a parameter.
            string sql = SearchSource + " WHERE " + where + " ORDER BY title LIMIT " + limit;

            bool stampLocalFiles = !string.IsNullOrWhiteSpace(localFolder);

            using var connection = SqliteConnectionFactory.OpenCorpusRead(_databasePath);
            connection.CreateFunction<string?, string>(NormalizeFunction,
                text => string.Join(" ", SeforimDbCatalogTextNormalizer.Tokenize(text ?? "")),
                isDeterministic: true);
            using var command = connection.CreateCommand();
            command.CommandText = sql;
            for (int i = 0; i < parameters.Count; i++)
                command.Parameters.AddWithValue("@w" + i, "%" + parameters[i] + "%");

            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                var book = new HebrewBook
                {
                    Id = reader.GetInt32(0),
                    Title = reader.IsDBNull(1) ? "" : reader.GetString(1),
                    Author = reader.IsDBNull(2) ? "" : reader.GetString(2),
                    PrintingPlace = reader.IsDBNull(3) ? "" : reader.GetString(3),
                    PrintingYear = reader.IsDBNull(4) ? "" : reader.GetString(4),
                    Pages = reader.IsDBNull(5) ? (int?)null : reader.GetInt32(5),
                    Categories = reader.IsDBNull(6) ? "" : reader.GetString(6),
                };

                if (stampLocalFiles)
                {
                    try { book.HasLocalFile = File.Exists(Path.Combine(localFolder!, book.Id + ".pdf")); }
                    catch { /* disconnected drive or permission — leave it false */ }
                }

                books.Add(book);
            }

            return books;
        }

        /// <summary>The catalog titles of <paramref name="ids"/> (ids the catalog does not list are left out).</summary>
        public Dictionary<int, string> TitlesOf(IReadOnlyCollection<int> ids)
        {
            var titles = new Dictionary<int, string>();
            if (!IsAvailable || ids.Count == 0) return titles;

            using var connection = SqliteConnectionFactory.OpenCorpusRead(_databasePath);
            using var command = connection.CreateCommand();
            var names = new List<string>(ids.Count);
            int i = 0;
            foreach (int id in ids)
            {
                string name = "@id" + i++;
                names.Add(name);
                command.Parameters.AddWithValue(name, id);
            }
            command.CommandText = "SELECT id, title FROM hebrewBooks WHERE id IN (" + string.Join(",", names) + ")";
            using var reader = command.ExecuteReader();
            while (reader.Read())
                if (!reader.IsDBNull(1)) titles[reader.GetInt32(0)] = reader.GetString(1);
            return titles;
        }
    }
}
