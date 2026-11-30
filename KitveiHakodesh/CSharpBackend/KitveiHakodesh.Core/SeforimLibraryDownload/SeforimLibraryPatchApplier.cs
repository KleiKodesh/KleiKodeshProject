using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// Applies one unpacked update patch to seforim.db, in place, in ONE transaction, and
    /// verifies the result against the manifest before committing — so the database is either
    /// the old release or exactly the new one, never in between. Readers keep the old release
    /// until the commit.
    ///
    /// A patch is itself a SQLite file: patch_meta, migrations(version, sql), upsert_&lt;table&gt;
    /// (rows to insert or replace), delete_&lt;table&gt; (primary keys to drop), stat1_snapshot.
    /// Port of otzaria_library_updater services/patch_applier.dart, with Otzaria's settings:
    /// no "from" hash, no foreign-key count, and only the tables the patch can have changed
    /// re-hashed (plus schema_meta).
    /// </summary>
    public static class SeforimLibraryPatchApplier
    {
        /// <summary>
        /// Applies <paramref name="patchPath"/> to <paramref name="dbPath"/>.
        /// </summary>
        /// <exception cref="InvalidDataException">The database is not the patch's starting
        /// release, the patch is malformed, or the result does not hash to the manifest —
        /// nothing was changed. The caller falls back to a full download.</exception>
        public static void Apply(string dbPath, string patchPath, SeforimLibraryPatchManifest manifest)
        {
            // Both hash orders must be known before anything is opened or written.
            if (!SeforimLibraryPatchTables.IsHashableSchema(manifest.FromSchemaVersion)
                || !SeforimLibraryPatchTables.IsHashableSchema(manifest.ToSchemaVersion))
                throw new InvalidDataException($"no content hash for schema {manifest.FromSchemaVersion} -> {manifest.ToSchemaVersion}");

            using var db = SeforimDbQueries.OpenLibraryForPatch(dbPath);
            db.ApplyPatchPragmas();

            int? localVersion = SeforimLibraryLocalVersion.ReadInt(db, "db_version");
            int? localSchema = SeforimLibraryLocalVersion.ReadInt(db, "db_schema_version");
            if (localVersion != manifest.FromVersion)
                throw new InvalidDataException($"library is v{localVersion}, the patch starts at v{manifest.FromVersion}");
            if (localSchema != null && localSchema != manifest.FromSchemaVersion)
                throw new InvalidDataException($"library schema {localSchema}, the patch expects {manifest.FromSchemaVersion}");

            // Attached by plain path: nothing here writes to it, and the provider is not guaranteed
            // to open with URI filenames enabled.
            db.AttachPatch(patchPath);
            try
            {
                AssertPatchMatchesManifest(db, manifest);

                db.BeginImmediate();
                try
                {
                    db.DeferForeignKeys();
                    RunMigrations(db);
                    RunUpserts(db);
                    RunDeletes(db);
                    ApplyStat1Snapshot(db);
                    VerifyChangedTables(db, manifest);
                    db.Commit();
                }
                catch
                {
                    try { db.Rollback(); } catch (SqliteException swallowed) { HandledErrorLog.Report("SeforimLibraryPatchApplier.Apply", swallowed); /* already rolled back */ }
                    throw;
                }
            }
            finally
            {
                db.DetachPatch();
            }
        }

        private static void AssertPatchMatchesManifest(SeforimDbQueries.LibraryFileSession db, SeforimLibraryPatchManifest manifest)
        {
            int? format = ReadPatchMetaInt(db, "schema_version");
            if (format is null or < 1 or > SeforimLibraryPatchManifest.SupportedPatchFormatVersion)
                throw new InvalidDataException($"patch format {format} is not supported");
            if (manifest.PatchFormatVersion != null && format != manifest.PatchFormatVersion)
                throw new InvalidDataException($"patch format {format}, manifest says {manifest.PatchFormatVersion}");
            int? from = ReadPatchMetaInt(db, "from_version");
            int? to = ReadPatchMetaInt(db, "to_version");
            if (from != manifest.FromVersion || to != manifest.ToVersion)
                throw new InvalidDataException($"patch is v{from}->v{to}, manifest says v{manifest.FromVersion}->v{manifest.ToVersion}");
        }

        private static void RunMigrations(SeforimDbQueries.LibraryFileSession db)
        {
            if (!db.HasTable("patch", "migrations")) return;
            foreach (string sql in db.ReadPatchMigrations()) db.RunPatchMigration(sql);
        }

        /// <summary>Insert-or-update, parents before children. An update only touches rows that
        /// actually differ, so unchanged rows are not rewritten.</summary>
        private static void RunUpserts(SeforimDbQueries.LibraryFileSession db)
        {
            foreach (var table in SeforimLibraryPatchTables.InForeignKeyOrder)
            {
                string patchTable = "upsert_" + table.Name;
                if (!db.HasTable("patch", patchTable)) continue;
                List<string> columns = db.ReadPatchTableColumns(patchTable);
                if (columns.Count == 0) continue;
                try
                {
                    db.Upsert(table.Name, patchTable, columns, table.PrimaryKey, table.Updatable);
                }
                catch (SqliteException ex) when (ex.SqliteErrorCode == 19)
                {
                    throw new InvalidDataException($"patch conflicts with table {table.Name}: {ex.Message}", ex);
                }
            }
        }

        /// <summary>Deletes, children before parents.</summary>
        private static void RunDeletes(SeforimDbQueries.LibraryFileSession db)
        {
            foreach (var table in SeforimLibraryPatchTables.InForeignKeyOrder.Reverse())
            {
                string patchTable = "delete_" + table.Name;
                if (!db.HasTable("patch", patchTable)) continue;
                db.Delete(table.Name, patchTable, table.PrimaryKey);
            }
        }

        /// <summary>The producer's optimizer statistics replace ours, so query plans match the new data.</summary>
        private static void ApplyStat1Snapshot(SeforimDbQueries.LibraryFileSession db)
        {
            string snapshot = SeforimLibraryPatchTables.Stat1SnapshotTable;
            if (!db.HasTable("patch", snapshot)) return;
            if (!db.HasTable("main", "sqlite_stat1")) db.Analyze();
            db.ClearStat1();
            db.CopyStat1(snapshot);
            if (db.HasTable("main", "sqlite_stat4")) db.ClearStat4();
        }

        /// <summary>
        /// Checks the patched database against the manifest, in the TARGET schema's hash order
        /// (a schema-changing patch, 6 -> 7, ends in schema 7). With a consistent pair of per-table
        /// maps, only the tables the patch could have changed are re-hashed (plus schema_meta);
        /// otherwise the whole database is hashed against toContentHash, as Otzaria does
        /// (patch_applier.dart, _tablesToVerify). A mismatch throws, which rolls the whole
        /// transaction back.
        /// </summary>
        private static void VerifyChangedTables(SeforimDbQueries.LibraryFileSession db, SeforimLibraryPatchManifest manifest)
        {
            var fromOrder = SeforimLibraryPatchTables.HashOrder(manifest.FromSchemaVersion);
            var toOrder = SeforimLibraryPatchTables.HashOrder(manifest.ToSchemaVersion);
            var toRows = SeforimLibraryPatchTables.RowOrder(manifest.ToSchemaVersion);
            var from = manifest.FromTableContentHashes;
            var to = manifest.ToTableContentHashes;

            if (from == null || to == null || !SameKeys(from.Keys, fromOrder) || !SameKeys(to.Keys, toOrder))
            {
                string whole = SeforimLibraryContentHasher.HashWhole(db, toOrder, toRows);
                if (!string.Equals(whole, manifest.ToContentHash, StringComparison.Ordinal))
                    throw new InvalidDataException($"the library differs from the release after patching: {whole}, expected {manifest.ToContentHash}");
                return;
            }

            var tables = toOrder.Where(t =>
                    t == "schema_meta"
                    || !string.Equals(from.GetValueOrDefault(t), to[t], StringComparison.Ordinal)
                    || PatchHasRows(db, "upsert_" + t)
                    || PatchHasRows(db, "delete_" + t))
                .ToList();

            var actual = SeforimLibraryContentHasher.HashTables(db, tables, toRows);
            var mismatched = tables.Where(t => !string.Equals(actual[t], to[t], StringComparison.Ordinal)).ToList();
            if (mismatched.Count > 0)
                throw new InvalidDataException("tables differ from the release after patching: " + string.Join(", ", mismatched));
        }

        private static bool SameKeys(IEnumerable<string> keys, IReadOnlyList<string> order)
        {
            var set = new HashSet<string>(keys, StringComparer.Ordinal);
            return set.Count == order.Count && order.All(set.Contains);
        }

        private static bool PatchHasRows(SeforimDbQueries.LibraryFileSession db, string table) =>
            db.HasTable("patch", table) && db.PatchHasRows(table);

        private static int? ReadPatchMetaInt(SeforimDbQueries.LibraryFileSession db, string key)
        {
            if (!db.HasTable("patch", "patch_meta")) return null;
            return int.TryParse(Convert.ToString(db.ReadPatchMeta(key), CultureInfo.InvariantCulture),
                NumberStyles.Integer, CultureInfo.InvariantCulture, out int value) ? value : null;
        }
    }
}
