using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.Biographies
{
    /// <summary>
    /// Reads Biographies.db, the "Toldot Gedolei Yisrael" cards (by abaye; AGPL-3.0 with an
    /// attribution term, see Biographies\NOTICE). Built by Biographies\build_biographies_db.py,
    /// whose docstring describes the schema. Opened read-only.
    ///
    /// The list is windowed: <see cref="Search"/> returns the thin ranked id list,
    /// <see cref="Cards"/> the rows a window shows, <see cref="Details"/> one opened card.
    /// A small database, so its SQL sits here (project rule 5).
    /// </summary>
    public sealed class BiographiesDbQueries
    {
        /// <summary>Most ids <see cref="Cards"/> takes in one call.</summary>
        public const int MaxCardsPerCall = 200;

        private const string MetaSql = "SELECT key, value FROM meta";

        private const string ErasSql =
            "SELECT era.id, era.label, count(*) FROM entry INDEXED BY entry_era " +
            "JOIN era ON era.id = entry.era GROUP BY era.id ORDER BY era.id";

        private const string CreditsSql =
            "SELECT name, author, author_site, publisher, site, license, license_url, attribution, required " +
            "FROM credit ORDER BY id";

        private const string AllIdsSql =
            "SELECT id FROM entry INDEXED BY entry_era WHERE @era IS NULL OR era = @era ORDER BY id";

        /// <summary>
        /// Names and other names containing the query, best match first: exact, then starts
        /// with, then a whole word, then anywhere; a name ranks before an equal match on another
        /// name, ties by name. The name index keeps the scan off the long summary rows.
        /// Names hold ASCII ' and " only (the builder refuses Hebrew geresh / gershayim), so
        /// only the query is normalized; replace() on every name doubled the time.
        /// One Hebrew prefix letter (ה ו ב ל מ ש כ) before the query does not lower an exact or
        /// starts-with match: "הרמב"ם" is an exact match for "רמב"ם", so the Rambam ranks first.
        /// Checked only on names that already contain the query - no measurable cost.
        /// </summary>
        private const string SearchSql =
            "WITH names(entry, name, alias) AS (" +
            "  SELECT id, name, 0 FROM entry INDEXED BY entry_name" +
            "  UNION ALL SELECT entry, name, 1 FROM alias" +
            "), ranked AS (" +
            "  SELECT entry, min((CASE WHEN name = @exact" +
            "      OR (substr(name, 1, 1) IN ('ה', 'ו', 'ב', 'ל', 'מ', 'ש', 'כ') AND substr(name, 2) = @exact) THEN 0" +
            "    WHEN name LIKE @prefix ESCAPE '\\'" +
            "      OR (substr(name, 1, 1) IN ('ה', 'ו', 'ב', 'ל', 'מ', 'ש', 'כ') AND substr(name, 2) LIKE @prefix ESCAPE '\\') THEN 1" +
            "    WHEN ' ' || name || ' ' LIKE @word ESCAPE '\\' THEN 2 ELSE 3 END) * 2 + alias) AS rank" +
            "  FROM names WHERE name LIKE @contains ESCAPE '\\' GROUP BY entry" +
            ") SELECT e.id FROM ranked r JOIN entry e ON e.id = r.entry" +
            " WHERE @era IS NULL OR e.era = @era ORDER BY r.rank, e.name, e.id";

        private const string CardsSqlHead =
            "SELECT e.id, e.name, h.name, era.label, g.name," +
            " e.born_hebrew, e.born_gregorian, bp.name, e.died_hebrew, e.died_gregorian, dp.name, e.summary" +
            " FROM entry e JOIN era ON era.id = e.era" +
            " LEFT JOIN honorific h ON h.id = e.honorific LEFT JOIN generation g ON g.id = e.generation" +
            " LEFT JOIN place bp ON bp.id = e.born_place LEFT JOIN place dp ON dp.id = e.died_place" +
            " WHERE e.id IN ";

        private const string AliasesSqlHead = "SELECT entry, name FROM alias WHERE entry IN ";

        private const string DetailsSql =
            "SELECT b.name, m.name, e.remember FROM entry e" +
            " LEFT JOIN place b ON b.id = e.buried LEFT JOIN mention m ON m.id = e.mention WHERE e.id = @id";

        private const string RegionsSql =
            "SELECT p.name FROM entry_region r JOIN place p ON p.id = r.place WHERE r.entry = @id ORDER BY r.seq";

        private const string RolesSql = "SELECT role FROM entry_role WHERE entry = @id ORDER BY seq";

        private const string LinksSql =
            "SELECT l.kind, p.name, r.name, l.ref FROM link l JOIN person p ON p.id = l.person" +
            " LEFT JOIN relation r ON r.id = l.relation WHERE l.entry = @id ORDER BY l.seq";

        private const string WorksSql = "SELECT title, description FROM work WHERE entry = @id ORDER BY seq";

        private const string SourcesSql =
            "SELECT c.name, s.title, s.url FROM source s JOIN credit c ON c.id = s.credit WHERE s.entry = @id ORDER BY s.seq";

        private const string NamesOfEntrySql =
            "SELECT name FROM entry WHERE id = @id UNION ALL SELECT name FROM alias WHERE entry = @id";

        private const string WorkTitlesOfEntrySql = "SELECT title FROM work WHERE entry = @id ORDER BY seq";

        private const string EntriesByNamesHead =
            "SELECT name, id FROM entry INDEXED BY entry_name WHERE name IN {0} UNION SELECT name, entry FROM alias WHERE name IN {0}";

        private const string EntriesByWorkTitleSql = "SELECT DISTINCT entry FROM work WHERE title = @title";

        private const int TeacherKind = 0;
        private const int StudentKind = 1;

        private readonly string _databasePath;

        public BiographiesDbQueries(string databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath))
                throw new ArgumentException("databasePath is required", nameof(databasePath));
            _databasePath = databasePath;
        }

        /// <summary>The file these queries read.</summary>
        public string DatabasePath => _databasePath;

        /// <summary>The format this code reads (meta.format / meta.version, build_biographies_db.py).</summary>
        public const string DbFormat = "biographies-db";
        public const string DbVersion = "1";

        private const string FormatSql = "SELECT key, value FROM meta WHERE key IN ('format', 'version', 'release')";

        /// <summary>
        /// The newest readable Biographies.db: the one shipped beside the app (Content of this
        /// project) or one the update downloaded (<see cref="BiographiesDbUpdater"/>), whichever
        /// carries the newer data release. Null when there is none.
        /// </summary>
        public static string? Locate()
        {
            string? best = null, bestRelease = null;
            var candidates = new List<string>();
            string? shipped = AppFileLocator.FindFile(Path.Combine("Biographies", "Biographies.db"));
            if (shipped is not null) candidates.Add(shipped);
            candidates.AddRange(BiographiesDbUpdater.DownloadedDatabases());
            foreach (string path in candidates)
            {
                string? release = ReadRelease(path);
                if (release is null) continue;
                if (best is null || Updates.UpdateInstallers.CompareVersions(release, bestRelease) > 0)
                    (best, bestRelease) = (path, release);
            }
            return best;
        }

        /// <summary>
        /// The data release (meta.release, e.g. "v0.3.1") of a Biographies.db this code can read;
        /// null when the file is missing, unreadable or of another format.
        /// The file is read with an unpooled connection and left closed, so it can be moved or
        /// deleted right after: the updater renames a checked download and removes old ones.
        /// </summary>
        public static string? ReadRelease(string path)
        {
            if (!File.Exists(path)) return null;
            try
            {
                var builder = new SqliteConnectionStringBuilder
                {
                    DataSource = path,
                    Mode = SqliteOpenMode.ReadOnly,
                    Pooling = false,
                };
                using var connection = new SqliteConnection(builder.ToString());
                connection.Open();
                var meta = new Dictionary<string, string>(StringComparer.Ordinal);
                using (var command = connection.CreateCommand())
                {
                    command.CommandText = FormatSql;
                    using var reader = command.ExecuteReader();
                    while (reader.Read()) meta[reader.GetString(0)] = reader.GetString(1);
                }
                return meta.GetValueOrDefault("format") == DbFormat && meta.GetValueOrDefault("version") == DbVersion
                    ? meta.GetValueOrDefault("release") ?? ""
                    : null;
            }
            catch (SqliteException) { return null; }
        }

        public BiographiesInfo Info()
        {
            var info = new BiographiesInfo { Available = true };
            using var connection = Open();

            using (var reader = Command(connection, MetaSql).ExecuteReader())
            {
                while (reader.Read())
                {
                    string value = reader.GetString(1);
                    switch (reader.GetString(0))
                    {
                        case "attribution": info.Attribution = value; break;
                        case "license": info.License = value; break;
                        case "notice": info.Notice = value; break;
                        case "release": info.Release = value; break;
                        case "built": info.Built = value; break;
                    }
                }
            }

            using (var reader = Command(connection, ErasSql).ExecuteReader())
            {
                while (reader.Read())
                {
                    var era = new BiographyEra { Id = reader.GetInt32(0), Label = reader.GetString(1), Count = reader.GetInt32(2) };
                    info.Eras.Add(era);
                    info.TotalCount += era.Count;
                }
            }

            using (var reader = Command(connection, CreditsSql).ExecuteReader())
            {
                while (reader.Read())
                {
                    info.Credits.Add(new BiographyCredit
                    {
                        Name = reader.GetString(0),
                        Author = Text(reader, 1),
                        AuthorSite = Text(reader, 2),
                        Publisher = Text(reader, 3),
                        Site = Text(reader, 4),
                        License = Text(reader, 5),
                        LicenseUrl = Text(reader, 6),
                        Attribution = Text(reader, 7),
                        Required = reader.GetInt32(8) != 0,
                    });
                }
            }
            return info;
        }

        /// <summary>
        /// Ids of the entries whose name or another name contains <paramref name="query"/>,
        /// best match first; all entries in era-then-year order when the query is empty.
        /// <paramref name="eraId"/> keeps one era.
        /// </summary>
        public List<int> Search(string? query, int? eraId)
        {
            string normalized = (query ?? "").Replace('״', '"').Replace('׳', '\'').Trim();
            using var connection = Open();
            using var command = Command(connection, normalized.Length == 0 ? AllIdsSql : SearchSql);
            command.Parameters.AddWithValue("@era", eraId.HasValue ? eraId.Value : DBNull.Value);
            if (normalized.Length > 0)
            {
                string escaped = EscapeLike(normalized);
                command.Parameters.AddWithValue("@exact", normalized);
                command.Parameters.AddWithValue("@prefix", escaped + "%");
                command.Parameters.AddWithValue("@word", "% " + escaped + " %");
                command.Parameters.AddWithValue("@contains", "%" + escaped + "%");
            }

            var ids = new List<int>();
            using var reader = command.ExecuteReader();
            while (reader.Read()) ids.Add(reader.GetInt32(0));
            return ids;
        }

        /// <summary>The cards of <paramref name="ids"/>, in the order asked; unknown ids are left out.</summary>
        public List<BiographyCard> Cards(IReadOnlyList<int> ids)
        {
            if (ids.Count == 0) return new List<BiographyCard>();
            if (ids.Count > MaxCardsPerCall)
                throw new ArgumentException($"At most {MaxCardsPerCall} ids per call", nameof(ids));

            using var connection = Open();
            var byId = new Dictionary<int, BiographyCard>(ids.Count);
            using (var command = WithIds(connection, CardsSqlHead, ids))
            using (var reader = command.ExecuteReader())
            {
                while (reader.Read())
                {
                    var card = new BiographyCard
                    {
                        Id = reader.GetInt32(0),
                        Name = reader.GetString(1),
                        Honorific = Text(reader, 2),
                        Era = reader.GetString(3),
                        Generation = Text(reader, 4),
                        Born = LifeEvent(reader, 5),
                        Died = LifeEvent(reader, 8),
                        Summary = Text(reader, 11),
                    };
                    byId[card.Id] = card;
                }
            }
            using (var command = WithIds(connection, AliasesSqlHead, ids, " ORDER BY entry, seq"))
            using (var reader = command.ExecuteReader())
            {
                while (reader.Read())
                    if (byId.TryGetValue(reader.GetInt32(0), out var card)) card.KnownAs.Add(reader.GetString(1));
            }

            var cards = new List<BiographyCard>(byId.Count);
            foreach (int id in ids)
                if (byId.TryGetValue(id, out var card)) cards.Add(card);
            return cards;
        }

        /// <summary>The rest of one card, or null when there is no such entry.</summary>
        public BiographyDetails? Details(int id)
        {
            using var connection = Open();
            var details = new BiographyDetails { Id = id };

            using (var command = Command(connection, DetailsSql, id))
            using (var reader = command.ExecuteReader())
            {
                if (!reader.Read()) return null;
                details.Buried = Text(reader, 0);
                details.MentionedIn = Text(reader, 1);
                details.Remember = Text(reader, 2);
            }

            ReadEach(connection, RegionsSql, id, r => details.Region.Add(r.GetString(0)));
            ReadEach(connection, RolesSql, id, r => details.Roles.Add(r.GetString(0)));
            ReadEach(connection, LinksSql, id, r =>
            {
                var person = new BiographyPerson
                {
                    Name = r.GetString(1),
                    Relation = Text(r, 2),
                    Ref = r.IsDBNull(3) ? null : r.GetInt32(3),
                };
                int kind = r.GetInt32(0);
                (kind == TeacherKind ? details.Teachers : kind == StudentKind ? details.Students : details.Family).Add(person);
            });
            ReadEach(connection, WorksSql, id, r => details.Works.Add(new BiographyWork { Title = r.GetString(0), Description = Text(r, 1) }));
            ReadEach(connection, SourcesSql, id, r => details.Sources.Add(new BiographySource
            {
                Credit = r.GetString(0),
                Title = Text(r, 1),
                Url = r.GetString(2),
            }));
            return details;
        }

        /// <summary>An entry's name and its other names.</summary>
        public List<string> NamesOf(int id)
        {
            using var connection = Open();
            var names = new List<string>();
            ReadEach(connection, NamesOfEntrySql, id, r => names.Add(r.GetString(0)));
            return names;
        }

        /// <summary>The titles of an entry's works, in its order.</summary>
        public List<string> WorkTitlesOf(int id)
        {
            using var connection = Open();
            var titles = new List<string>();
            ReadEach(connection, WorkTitlesOfEntrySql, id, r => titles.Add(r.GetString(0)));
            return titles;
        }

        /// <summary>(name, entry id) of the entries whose name or another name is exactly one of
        /// <paramref name="names"/>; a name several entries share comes once per entry.</summary>
        public List<(string Name, int Entry)> EntriesByNames(IReadOnlyList<string> names)
        {
            var found = new List<(string, int)>();
            if (names.Count == 0) return found;
            using var connection = Open();
            using var command = connection.CreateCommand();
            var list = new StringBuilder("(");
            for (int i = 0; i < names.Count; i++)
            {
                if (i > 0) list.Append(", ");
                list.Append("@n").Append(i);
                command.Parameters.AddWithValue("@n" + i, names[i]);
            }
            command.CommandText = string.Format(System.Globalization.CultureInfo.InvariantCulture, EntriesByNamesHead, list.Append(')'));
            using var reader = command.ExecuteReader();
            while (reader.Read()) found.Add((reader.GetString(0), reader.GetInt32(1)));
            return found;
        }

        /// <summary>Ids of the entries listing a work titled exactly <paramref name="title"/>.</summary>
        public List<int> EntriesByWorkTitle(string title)
        {
            using var connection = Open();
            using var command = connection.CreateCommand();
            command.CommandText = EntriesByWorkTitleSql;
            command.Parameters.AddWithValue("@title", title);
            var ids = new List<int>();
            using var reader = command.ExecuteReader();
            while (reader.Read()) ids.Add(reader.GetInt32(0));
            return ids;
        }

        private SqliteConnection Open() => SqliteConnectionFactory.OpenCorpusRead(_databasePath);

        private static SqliteCommand Command(SqliteConnection connection, string sql, int? id = null)
        {
            var command = connection.CreateCommand();
            command.CommandText = sql;
            if (id.HasValue) command.Parameters.AddWithValue("@id", id.Value);
            return command;
        }

        private static void ReadEach(SqliteConnection connection, string sql, int id, Action<SqliteDataReader> read)
        {
            using var command = Command(connection, sql, id);
            using var reader = command.ExecuteReader();
            while (reader.Read()) read(reader);
        }

        /// <summary>"head (@i0, @i1, ...) tail", one parameter per id.</summary>
        private static SqliteCommand WithIds(SqliteConnection connection, string head, IReadOnlyList<int> ids, string tail = "")
        {
            var command = connection.CreateCommand();
            var sql = new StringBuilder(head).Append('(');
            for (int i = 0; i < ids.Count; i++)
            {
                if (i > 0) sql.Append(", ");
                sql.Append("@i").Append(i);
                command.Parameters.AddWithValue("@i" + i, ids[i]);
            }
            command.CommandText = sql.Append(')').Append(tail).ToString();
            return command;
        }

        private static string? Text(SqliteDataReader reader, int column) =>
            reader.IsDBNull(column) ? null : reader.GetString(column);

        private static BiographyLifeEvent? LifeEvent(SqliteDataReader reader, int first)
        {
            string? hebrew = Text(reader, first), gregorian = Text(reader, first + 1), place = Text(reader, first + 2);
            return hebrew is null && gregorian is null && place is null
                ? null
                : new BiographyLifeEvent { Hebrew = hebrew, Gregorian = gregorian, Place = place };
        }

        private static string EscapeLike(string text) =>
            text.Replace("\\", "\\\\", StringComparison.Ordinal)
                .Replace("%", "\\%", StringComparison.Ordinal)
                .Replace("_", "\\_", StringComparison.Ordinal);
    }
}
