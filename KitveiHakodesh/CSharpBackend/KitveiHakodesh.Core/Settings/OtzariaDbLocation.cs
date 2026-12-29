using System;
using System.Collections.Generic;
using System.IO;

namespace KitveiHakodesh.Core.Settings
{
    /// <summary>
    /// Where Otzaria keeps its seforim.db when it is NOT in the default place
    /// (<see cref="SeforimDbPathResolver.OtzariaDatabasePath"/>). From Otzaria's lib/core/app_paths.dart:
    ///   - it writes the folder of its database to <c>library_database_path.txt</c> in its data folder
    ///     (writeLibraryPathRecords), so a library the user moved is found through that file;
    ///   - an all-users install keeps the library in <c>%ProgramData%\otzaria\books</c>
    ///     (_getSystemWideLibraryRootIfNeeded);
    ///   - a portable Otzaria has its data folder, <c>otzaria_data</c>, beside its exe (getDataRootPath).
    ///     Nothing outside that folder says where it is, so the user points at it (<see cref="FindInFolder"/>).
    /// The installer looks in the same places (Build/installer-rs seforim_db.rs): change them together.
    /// </summary>
    public static class OtzariaDbLocation
    {
        public const string DatabaseFileName = "seforim.db";
        public const string DatabaseFolderRecord = "library_database_path.txt";
        public const string PortableDataFolder = "otzaria_data";

        /// <summary>The library of an installed Otzaria outside the default place (existence not checked).</summary>
        public static List<string> InstalledElsewhere(string roamingAppData, string programData)
        {
            var list = new List<string>();
            if (RecordedDatabase(Path.Combine(roamingAppData, "otzaria")) is { } recorded) list.Add(recorded);
            if (programData.Length > 0) list.Add(Path.Combine(programData, "otzaria", "books", DatabaseFileName));
            return list;
        }

        /// <summary>
        /// The seforim.db of the Otzaria in <paramref name="folder"/> (the portable program's folder, its data
        /// folder or the library folder itself), or null when there is none. Only these places are looked at;
        /// the folder is never searched through.
        /// </summary>
        public static string? FindInFolder(string folder)
        {
            string data = Path.Combine(folder, PortableDataFolder);
            string?[] candidates =
            {
                Path.Combine(folder, DatabaseFileName),
                RecordedDatabase(data),
                Path.Combine(data, "books", DatabaseFileName),
                RecordedDatabase(folder),
                Path.Combine(folder, "books", DatabaseFileName),
            };
            foreach (string? candidate in candidates)
                if (candidate != null && File.Exists(candidate)) return candidate;
            return null;
        }

        /// <summary>The database named by the record in an Otzaria data folder; null without a usable record.</summary>
        private static string? RecordedDatabase(string dataFolder)
        {
            try
            {
                string record = Path.Combine(dataFolder, DatabaseFolderRecord);
                if (!File.Exists(record)) return null;
                // Written with a BOM; ReadAllText removes it.
                string folder = File.ReadAllText(record).Trim();
                return folder.Length > 0 && Path.IsPathRooted(folder) ? Path.Combine(folder, DatabaseFileName) : null;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is ArgumentException)
            {
                return null; // unreadable or not a path: as if Otzaria had written none
            }
        }
    }
}
