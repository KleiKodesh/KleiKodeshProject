using System.Globalization;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// Which library release a seforim.db is: schema_meta's db_version and db_schema_version.
    /// Reading these to STAMP or ROUTE an update is fine; detecting the database's SHAPE still
    /// goes by table structure (see SeforimDbSchema's remarks).
    /// </summary>
    public readonly record struct SeforimLibraryLocalVersion(int DbVersion, int? SchemaVersion)
    {
        /// <summary>The version of the database at <paramref name="dbPath"/>, or null when it has
        /// none — an update then has nothing to start from and must download in full.</summary>
        public static SeforimLibraryLocalVersion? Read(string dbPath)
        {
            try
            {
                using var db = SeforimDbQueries.OpenLibraryForReading(dbPath);
                int? version = ReadInt(db, "db_version");
                return version == null ? null : new SeforimLibraryLocalVersion(version.Value, ReadInt(db, "db_schema_version"));
            }
            catch (SqliteException)
            {
                return null;
            }
        }

        internal static int? ReadInt(SeforimDbQueries.LibraryFileSession db, string key, string schema = "main") =>
            int.TryParse(System.Convert.ToString(db.ReadSchemaMeta(key, schema), CultureInfo.InvariantCulture), NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed)
                ? parsed
                : null;
    }
}
