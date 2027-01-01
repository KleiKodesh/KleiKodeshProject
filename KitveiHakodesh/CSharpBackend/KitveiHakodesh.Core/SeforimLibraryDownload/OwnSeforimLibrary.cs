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
    /// Only OUR folder is ever touched. Refuses while that library is the one in use, because
    /// the service holds it open and deleting it would take the whole app down with it.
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
                HasOther = SeforimDbPathResolver.ResolveOtherThan(database) != null,
            };
        }

        /// <summary>The user chose to keep our copy while another library is in use.</summary>
        public static void Decline() => Declined = true;

        // Its own registry section: the Database key is watched, and a write there restarts the service.
        private const string RegistryApp = "KitveiHakodesh";
        private const string RegistrySection = "OwnLibrary";
        private const string RegistryDeclinedName = "KeepChosen";
        private const string RegistryDeleteName = "DeleteAtStart";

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
        /// Returns that library, or null when none is left. Throws, with nothing asked, when the notes could not be
        /// copied: that needs this library's file, so it cannot be done later.
        /// </summary>
        public static string? AskDeleteAtStart()
        {
            string ours = SeforimLibraryDownloadLocations.DatabasePath;
            string? next = SeforimDbPathResolver.ResolveOtherThan(ours);
            if (next != null) UserAnnotations.UserAnnotationDbCarryOver.MergeInto(ours, next);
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
            AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryDeleteName, "");
            for (int attempt = 0; File.Exists(database); attempt++)
            {
                try { File.Delete(database); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    if (attempt == 20) return;
                    System.Threading.Thread.Sleep(200); // the stopped host lets go of it
                }
            }
            TryDelete(); // what stood beside it
            // No longer the choice: a later download must come as a change of library, which brings the notes along.
            if (IsSame(SeforimDbPathResolver.GetSavedPath(), database)) SeforimDbPathResolver.ClearSavedPath();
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
