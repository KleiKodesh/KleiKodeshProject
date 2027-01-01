using System;
using System.IO;
using KitveiHakodesh.Core.Settings;
using MessagePack;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>The library this app downloaded itself: whether it is on disk and how much room it takes.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class OwnSeforimLibraryInfo
    {
        /// <summary>Where it lives, whether or not it exists — the page compares this with the path being left.</summary>
        public string Path { get; set; } = "";

        public bool Exists { get; set; }

        /// <summary>The database plus every leftover of a download or update beside it.</summary>
        public long SizeBytes { get; set; }

        /// <summary>It is the library being read right now — nothing to offer to delete.</summary>
        public bool InUse { get; set; }

        /// <summary>The user was asked while another library was in use and chose to keep it. Asked
        /// again only after this copy has been the one in use again.</summary>
        public bool Declined { get; set; }

        /// <summary>Another library is on this computer, and is read once ours is deleted.</summary>
        public bool HasOther { get; set; }
    }

    /// <summary>
    /// Frees the disk space of the library this app downloaded, once the user has moved to
    /// Otzaria's or Zayit's copy (or any other file) and no longer needs it.
    ///
    /// Only OUR folder is ever touched. While that library is the one in use the service holds it open: <see cref="TryDelete"/>
    /// refuses, and the user's own request (settings page) is carried out at the next start (<see cref="DeleteIfAsked"/>).
    /// </summary>
    public static class OwnSeforimLibrary
    {
        public static OwnSeforimLibraryInfo Describe()
        {
            string database = SeforimLibraryDownloadLocations.DatabasePath;
            bool inUse = IsInUse();
            // Back in use: whatever the user said last time no longer applies to the next switch.
            if (inUse && Declined) Declined = false;
            return new OwnSeforimLibraryInfo
            {
                Path = database,
                Exists = File.Exists(database),
                SizeBytes = SizeOnDisk(),
                InUse = inUse,
                Declined = Declined,
                HasOther = Next(database) != null,
            };
        }

        /// <summary>The user chose to keep our copy while another library is in use.</summary>
        public static void Decline() => Declined = true;

        // Its own registry section: the Database key is watched, and a write there restarts the service.
        private const string RegistryApp = "KitveiHakodesh";
        private const string RegistrySection = "OwnLibrary";
        private const string RegistryDeclinedName = "KeepChosen";
        private const string RegistryDeleteName = "DeleteAtStart";
        private const string RegistryReplacedName = "Replaced";

        /// <summary>Call before a choice is saved: when ours takes the place of the one the user had chosen (or of none), that one
        /// is what the app goes back to when ours is deleted.</summary>
        internal static void RememberReplaced(string newChoice)
        {
            string ours = SeforimLibraryDownloadLocations.DatabasePath;
            string? before = SeforimDbPathResolver.GetSavedPath();
            if (!IsSame(newChoice, ours) || IsSame(before, ours)) return;
            AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryReplacedName, before ?? "");
        }

        private static string? Replaced()
        {
            string path = AppSettingsRegistry.Get(RegistryApp, RegistrySection, RegistryReplacedName, "");
            return path.Length > 0 && File.Exists(path) && !IsSame(path, SeforimLibraryDownloadLocations.DatabasePath) ? path : null;
        }

        /// <summary>The library read when ours is gone.</summary>
        private static string? Next(string ours) => Replaced() ?? SeforimDbPathResolver.ResolveOtherThan(ours);

        /// <summary>Ours is the saved choice but its file is gone (deleted by hand): no longer the choice, so that the new one comes
        /// as a change of library, which brings the notes along.</summary>
        internal static void ForgetMissingChoice()
        {
            string ours = SeforimLibraryDownloadLocations.DatabasePath;
            if (!File.Exists(ours) && IsSame(SeforimDbPathResolver.GetSavedPath(), ours)) SeforimDbPathResolver.ClearSavedPath();
        }

        private static bool Declined
        {
            get => AppSettingsRegistry.Get(RegistryApp, RegistrySection, RegistryDeclinedName, "") == "1";
            set => AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryDeclinedName, value ? "1" : "");
        }

        /// <summary>Deletes the library and its download leftovers. False when it is the library
        /// in use right now, or when a file could not be removed (still open); nothing is half-reported.</summary>
        public static bool TryDelete()
        {
            if (IsInUse()) return false;

            string folder = SeforimLibraryDownloadLocations.Folder;
            if (!Directory.Exists(folder)) return true;

            bool allDeleted = true;
            foreach (string file in Directory.GetFiles(folder))
            {
                try { File.Delete(file); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { allDeleted = false; }
            }
            return allDeleted;
        }

        /// <summary>
        /// The user deletes the library in use (settings page). It is open now, so the files go at the host's next start
        /// (<see cref="DeleteIfAsked"/>); the host restarts right after this. The user's notes stay: they are copied into
        /// the library read from then on, when there is one, and their own file in our folder is never deleted.
        /// Returns that library, or null when none is left. What is on books that are not in it stays in our file, and is there
        /// again with the next download. Throws, with nothing asked, when the notes could not be copied: that needs this
        /// library's file, so it cannot be done later.
        /// </summary>
        public static string? AskDeleteAtStart()
        {
            string ours = SeforimLibraryDownloadLocations.DatabasePath;
            string? next = Next(ours);
            if (next != null && UserAnnotations.UserAnnotationDbCarryOver.MergeInto(ours, next) is { LibrariesRead: false })
                throw new IOException("One of the libraries could not be read, so the notes could not be matched to " + next);
            // By its path: another copy of the app on this computer (a portable one) has a library of its own.
            AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryDeleteName, ours);
            return next;
        }

        /// <summary>
        /// Deletes the library when the user asked for it. Call at host start-up, before the database is opened. Asked once:
        /// when another program still holds the file after a few seconds the library stays whole, and the page says so.
        /// </summary>
        public static void DeleteIfAsked()
        {
            string database = SeforimLibraryDownloadLocations.DatabasePath;
            if (!IsSame(AppSettingsRegistry.Get(RegistryApp, RegistrySection, RegistryDeleteName, ""), database)) return;
            for (int attempt = 0; File.Exists(database); attempt++)
            {
                try { File.Delete(database); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    if (attempt == 20) { AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryDeleteName, ""); return; }
                    System.Threading.Thread.Sleep(200); // the stopped host lets go of it
                }
            }
            TryDelete(); // what stood beside it
            // No longer the choice: a later download must come as a change of library, which brings the notes along.
            if (IsSame(SeforimDbPathResolver.GetSavedPath(), database))
            {
                if (Replaced() is { } before) SeforimDbPathResolver.SavePath(before);
                else SeforimDbPathResolver.ClearSavedPath();
            }
            // Last: a start cut short before this does the rest at the next one.
            AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryDeleteName, "");
        }

        private static bool IsSame(string? path, string database) =>
            !string.IsNullOrWhiteSpace(path) && string.Equals(Path.GetFullPath(path!), Path.GetFullPath(database), StringComparison.OrdinalIgnoreCase);

        private static bool IsInUse() => IsSame(SeforimDbPathResolver.Resolve().Path, SeforimLibraryDownloadLocations.DatabasePath);

        private static long SizeOnDisk()
        {
            string folder = SeforimLibraryDownloadLocations.Folder;
            if (!Directory.Exists(folder)) return 0;

            long total = 0;
            foreach (string file in Directory.GetFiles(folder))
            {
                try { total += new FileInfo(file).Length; }
                catch (IOException) { /* vanished while counting */ }
            }
            return total;
        }
    }
}
