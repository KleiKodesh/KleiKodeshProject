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
    /// Search reads the word index hebrewBooksSearch (see BuildSearchIndex); a small DB, so its
    /// SQL consts stay atop this file (project rule 5).
    /// </summary>
    public sealed class HebrewBooksCatalogDbQueries
    {
        public const int DefaultSearchLimit = 200;

        private const string SelectColumns =
            "SELECT id, title, author, placeOfPublication, year, pageCount, categories FROM hebrewBooks";

        /// <summary>
        /// The word index over each book's title, author and categories, AFTER the catalog
        /// tokenizer (abbreviations expanded, punctuation and vowel points dropped, lowercased):
        /// contentless, rowid = book id. Tokenizer 'ascii' splits only at the spaces between our
        /// tokens. Built by <see cref="BuildSearchIndex"/> in CI whenever the catalog or the
        /// tokenizer changes (.github/workflows/hebrewbooks-catalog-index.yml).
        /// </summary>
        private const string SearchTable = "hebrewBooksSearch";

        private const string CreateSearchTableSql =
            "DROP TABLE IF EXISTS " + SearchTable + ";"
            + "CREATE VIRTUAL TABLE " + SearchTable + " USING fts5(text, content='', detail=none, tokenize='ascii')";

        private const string InsertSearchRowSql =
            "INSERT INTO " + SearchTable + "(rowid, text) VALUES (@id, @text)";

        private const string SelectSearchTextSourceSql =
            "SELECT id, coalesce(title,'') || ' ' || coalesce(author,'') || ' ' || coalesce(categories,'') FROM hebrewBooks";

        private const string OptimizeSearchTableSql =
            "INSERT INTO " + SearchTable + "(" + SearchTable + ") VALUES('optimize')";

        /// <summary>One row: a hash of the text the word index was built from, so CI rebuilds (and
        /// commits the binary DB) only when that text changed - a rebuild is never byte-identical.</summary>
        private const string SourceHashTable = "hebrewBooksSearchSource";

        private const string SelectSourceHashSql =
            "SELECT hash FROM " + SourceHashTable + " WHERE (SELECT count(*) FROM sqlite_master WHERE name = '" + SearchTable + "') = 1";

        private const string SourceHashTableExistsSql =
            "SELECT count(*) FROM sqlite_master WHERE name = '" + SourceHashTable + "'";

        private const string StoreSourceHashSql =
            "DROP TABLE IF EXISTS " + SourceHashTable + ";"
            + "CREATE TABLE " + SourceHashTable + "(hash TEXT NOT NULL);"
            + "INSERT INTO " + SourceHashTable + "(hash) VALUES (@hash)";

        /// <summary>The index's word list and its per-word book list (fts5vocab), per connection.</summary>
        private const string CreateVocabularyTablesSql =
            "CREATE VIRTUAL TABLE IF NOT EXISTS temp.searchWords USING fts5vocab(main, " + SearchTable + ", row);"
            + "CREATE VIRTUAL TABLE IF NOT EXISTS temp.searchWordBooks USING fts5vocab(main, " + SearchTable + ", instance)";

        private const string SelectWordsContainingSql =
            "SELECT term FROM temp.searchWords WHERE instr(term, @fragment) > 0";

        private const string SelectBooksMatchingSql =
            "SELECT rowid FROM " + SearchTable + " WHERE " + SearchTable + " MATCH @match";

        private const string SelectBooksWithWordContainingSql =
            "SELECT DISTINCT doc FROM temp.searchWordBooks WHERE instr(term, @fragment) > 0";

        private const string SelectBooksByIdSql =
            SelectColumns + " WHERE id IN (SELECT value FROM json_each(@ids)) ORDER BY title LIMIT @limit";

        /// <summary>A fragment inside more index words than this (a 1-2 letter fragment) reads its
        /// books from the per-word book list instead of one MATCH over a huge OR.</summary>
        private const int MaxMatchWords = 200;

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
            // abbreviation's alternatives, the rows were tokenized by the catalog's index
            // tokenizer when the word index was built, so "שו"ע" finds "שולחן ערוך" and back.
            var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
            if (tokens.Count == 0) return books;

            if (limit <= 0) limit = DefaultSearchLimit;

            using var connection = SqliteConnectionFactory.OpenCorpusRead(_databasePath);
            using (var vocabulary = connection.CreateCommand())
            {
                vocabulary.CommandText = CreateVocabularyTablesSql;
                vocabulary.ExecuteNonQuery();
            }

            // A book matches when it has, for EVERY query token, one alternative whose every word
            // is inside one of the book's index words (what LIKE '%word%' did on the tokenized row).
            HashSet<int>? matches = null;
            foreach (var token in tokens)
            {
                var tokenBooks = new HashSet<int>();
                foreach (var alternative in token.Alternatives)
                {
                    HashSet<int>? alternativeBooks = null;
                    foreach (var word in alternative)
                    {
                        var wordBooks = BooksWithWordContaining(connection, word);
                        if (alternativeBooks == null) alternativeBooks = wordBooks;
                        else alternativeBooks.IntersectWith(wordBooks);
                        if (alternativeBooks.Count == 0) break;
                    }
                    if (alternativeBooks != null) tokenBooks.UnionWith(alternativeBooks);
                }
                if (matches == null) matches = tokenBooks;
                else matches.IntersectWith(tokenBooks);
                if (matches.Count == 0) return books;
            }
            if (matches == null || matches.Count == 0) return books;

            bool stampLocalFiles = !string.IsNullOrWhiteSpace(localFolder);

            using var command = connection.CreateCommand();
            command.CommandText = SelectBooksByIdSql;
            command.Parameters.AddWithValue("@ids", "[" + string.Join(",", matches) + "]");
            command.Parameters.AddWithValue("@limit", limit);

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

        /// <summary>Ids of the books with an index word that contains <paramref name="fragment"/>.</summary>
        private static HashSet<int> BooksWithWordContaining(SqliteConnection connection, string fragment)
        {
            var books = new HashSet<int>();
            var words = new List<string>();
            using (var command = connection.CreateCommand())
            {
                command.CommandText = SelectWordsContainingSql;
                command.Parameters.AddWithValue("@fragment", fragment);
                using var reader = command.ExecuteReader();
                while (reader.Read()) words.Add(reader.GetString(0));
            }
            if (words.Count == 0) return books;

            using var lookup = connection.CreateCommand();
            if (words.Count <= MaxMatchWords)
            {
                var quoted = new StringBuilder();
                foreach (var word in words)
                {
                    if (quoted.Length > 0) quoted.Append(" OR ");
                    quoted.Append('"').Append(word.Replace("\"", "\"\"")).Append('"');
                }
                lookup.CommandText = SelectBooksMatchingSql;
                lookup.Parameters.AddWithValue("@match", quoted.ToString());
            }
            else
            {
                lookup.CommandText = SelectBooksWithWordContainingSql;
                lookup.Parameters.AddWithValue("@fragment", fragment);
            }
            using (var reader = lookup.ExecuteReader())
                while (reader.Read()) books.Add(reader.GetInt32(0));
            return books;
        }

        /// <summary>
        /// (Re)builds the word index in a catalog file: every book's title, author and categories
        /// through the catalog tokenizer. Run by CI after each catalog or tokenizer change
        /// (HebrewBooksCatalogIndexBuilder); the app only reads the result. Returns false, and
        /// leaves the file untouched, when the index already holds exactly this text.
        /// </summary>
        public static bool BuildSearchIndex(string databasePath)
        {
            using var connection = new SqliteConnection("Data Source=" + databasePath);
            connection.Open();

            var rows = new List<(long Id, string Text)>();
            using (var select = connection.CreateCommand())
            {
                select.CommandText = SelectSearchTextSourceSql;
                using var reader = select.ExecuteReader();
                while (reader.Read())
                    rows.Add((reader.GetInt64(0), string.Join(" ", SeforimDbCatalogTextNormalizer.Tokenize(reader.GetString(1)))));
            }

            string hash;
            using (var sha = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256))
            {
                foreach (var row in rows)
                    sha.AppendData(Encoding.UTF8.GetBytes(row.Id + "\t" + row.Text + "\n"));
                hash = Convert.ToHexString(sha.GetHashAndReset());
            }

            using (var check = connection.CreateCommand())
            {
                check.CommandText = SourceHashTableExistsSql;
                if (Convert.ToInt64(check.ExecuteScalar()) == 1)
                {
                    check.CommandText = SelectSourceHashSql;
                    if (check.ExecuteScalar() is string stored && stored == hash) return false;
                }
            }

            using (var create = connection.CreateCommand())
            {
                create.CommandText = CreateSearchTableSql;
                create.ExecuteNonQuery();
            }

            using (var transaction = connection.BeginTransaction())
            {
                using var insert = connection.CreateCommand();
                insert.Transaction = transaction;
                insert.CommandText = InsertSearchRowSql;
                var id = insert.Parameters.Add("@id", SqliteType.Integer);
                var text = insert.Parameters.Add("@text", SqliteType.Text);
                foreach (var row in rows)
                {
                    id.Value = row.Id;
                    text.Value = row.Text;
                    insert.ExecuteNonQuery();
                }

                using var store = connection.CreateCommand();
                store.Transaction = transaction;
                store.CommandText = StoreSourceHashSql;
                store.Parameters.AddWithValue("@hash", hash);
                store.ExecuteNonQuery();
                transaction.Commit();
            }

            using var finish = connection.CreateCommand();
            finish.CommandText = OptimizeSearchTableSql;
            finish.ExecuteNonQuery();
            finish.CommandText = "VACUUM";
            finish.ExecuteNonQuery();
            return true;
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
