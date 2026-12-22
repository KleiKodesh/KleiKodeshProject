using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.Settings
{
    /// <summary>One extra seforim-shaped library the user added beside seforim.db.</summary>
    public sealed class SeforimDbAdditionalLibrary
    {
        /// <summary>The persisted id-space slot (1..MaxSlot). Assigned once, never reused.</summary>
        public int Slot { get; }
        public string Path { get; }
        /// <summary>The name shown on the library badge.</summary>
        public string Label { get; }

        public SeforimDbAdditionalLibrary(int slot, string path, string label)
        {
            Slot = slot;
            Path = path;
            Label = label;
        }

        /// <summary>The SQLite schema name the library is ATTACHed as.</summary>
        public string Alias => "lib" + Slot.ToString(CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// The extra libraries the user pointed the app at (Settings > Advanced). Additive: the primary
    /// seforim.db keeps working through <see cref="SeforimDbPathResolver"/> whether or not any
    /// library is listed here.
    ///
    /// Every entry carries a PERSISTED slot, assigned once by <see cref="Add"/> from a
    /// never-decreasing counter. A slot is never derived from list position and never reused after
    /// <see cref="Remove"/>: global ids built from it live in bookmarks and annotations forever, so
    /// a shifted or recycled slot would silently point them at another library's books.
    ///
    /// Stored in the registry (see <see cref="AppSettingsRegistry"/>) as one line per library,
    /// "slot TAB label TAB path"; a path or label never contains TAB or a line break.
    /// </summary>
    public static class SeforimDbAdditionalLibraries
    {
        private const string App = "KitveiHakodesh";
        private const string Section = "Library";
        private const string ListKey = "AdditionalLibraries";
        private const string NextSlotKey = "AdditionalLibrariesNextSlot";

        private static readonly object Gate = new();

        /// <summary>Every library that is switched ON, in the order added: what the catalog, the tree,
        /// links and book opening read. A switched-off library is left out of all of them.</summary>
        public static IReadOnlyList<SeforimDbAdditionalLibrary> GetAll()
        {
            lock (Gate) return Read().FindAll(l => !GetDisabled(l.Slot));
        }

        /// <summary>Every configured library, switched on or off, in the order added: for the settings
        /// list, updates, and the search indexes (which keep a switched-off library's books and hide
        /// them at search time, so switching never rebuilds an index).</summary>
        public static IReadOnlyList<SeforimDbAdditionalLibrary> GetAllIncludingDisabled()
        {
            lock (Gate) return Read();
        }

        // ── Switched off / duplicates hidden (both off by default, library by library) ───────

        private static string DisabledKey(int slot) => "AdditionalLibraryDisabled" + slot.ToString(CultureInfo.InvariantCulture);
        private static string HideDuplicatesKey(int slot) => "AdditionalLibraryHideDuplicates" + slot.ToString(CultureInfo.InvariantCulture);

        /// <summary>Whether the user switched this library off (its books leave the app; its settings stay).</summary>
        public static bool GetDisabled(int slot) => AppSettingsRegistry.Get(App, Section, DisabledKey(slot), "") == "1";

        public static void SetDisabled(int slot, bool disabled) =>
            AppSettingsRegistry.Set(App, Section, DisabledKey(slot), disabled ? "1" : "");

        /// <summary>Whether this library's books that the main library already has (same folder, same title) are hidden.</summary>
        public static bool GetHideDuplicates(int slot) => AppSettingsRegistry.Get(App, Section, HideDuplicatesKey(slot), "") == "1";

        public static void SetHideDuplicates(int slot, bool hide) =>
            AppSettingsRegistry.Set(App, Section, HideDuplicatesKey(slot), hide ? "1" : "");

        /// <summary>
        /// Adds the file at <paramref name="path"/> (or returns the entry it already has - the same
        /// path is never given a second slot). Throws when the file is missing or no slot is left.
        /// </summary>
        public static SeforimDbAdditionalLibrary Add(string path, string label)
        {
            if (string.IsNullOrWhiteSpace(path)) throw new ArgumentException("A library path is required.", nameof(path));
            string full = System.IO.Path.GetFullPath(path.Trim());
            if (!File.Exists(full)) throw new FileNotFoundException("The library file does not exist.", full);

            lock (Gate)
            {
                var all = Read();
                foreach (var existing in all)
                    if (string.Equals(existing.Path, full, StringComparison.OrdinalIgnoreCase)) return existing;

                int slot = ReadNextSlot(all);
                if (slot > SeforimDbLibraryId.MaxSlot)
                    throw new InvalidOperationException("No library slots are left on this install (" + SeforimDbLibraryId.MaxSlot + " used).");

                string shown = CleanField(string.IsNullOrWhiteSpace(label) ? System.IO.Path.GetFileNameWithoutExtension(full) : label);
                var added = new SeforimDbAdditionalLibrary(slot, full, shown);
                all.Add(added);
                Write(all);
                AppSettingsRegistry.Set(App, Section, NextSlotKey, (slot + 1).ToString(CultureInfo.InvariantCulture));
                return added;
            }
        }

        /// <summary>Changes the name shown on the library's badge. False when no library has this slot.</summary>
        public static bool Rename(int slot, string label)
        {
            lock (Gate)
            {
                var all = Read();
                int index = all.FindIndex(l => l.Slot == slot);
                if (index < 0) return false;
                string shown = CleanField(label);
                if (shown.Length == 0) shown = all[index].Label;   // an empty name keeps the old one
                all[index] = new SeforimDbAdditionalLibrary(slot, all[index].Path, shown);
                Write(all);
                return true;
            }
        }

        /// <summary>Removes the library with this slot. The slot is retired, not freed.</summary>
        public static bool Remove(int slot)
        {
            lock (Gate)
            {
                var all = Read();
                int removed = all.RemoveAll(l => l.Slot == slot);
                if (removed == 0) return false;
                Write(all);
                SetAutoUpdate(slot, false);
                SetDisabled(slot, false);
                SetHideDuplicates(slot, false);
                AppSettingsRegistry.Set(App, Section, LastCheckKey(slot), "");
                AppSettingsRegistry.Set(App, Section, AutoAttemptKey(slot), "");
                AppSettingsRegistry.Set(App, Section, "AdditionalLibraryUpdateKey" + slot.ToString(CultureInfo.InvariantCulture), "");   // the pinned update key
                return true;
            }
        }

        // ── Automatic updates (off until the user turns them on, library by library) ─────────

        private static string AutoUpdateKey(int slot) => "AdditionalLibraryAutoUpdate" + slot.ToString(CultureInfo.InvariantCulture);
        private static string LastCheckKey(int slot) => "AdditionalLibraryLastAutoCheck" + slot.ToString(CultureInfo.InvariantCulture);

        private static string AutoAttemptKey(int slot) => "AdditionalLibraryAutoAttempt" + slot.ToString(CultureInfo.InvariantCulture);

        /// <summary>The newest version an AUTOMATIC install was already tried for (0 = none): a failed one is not
        /// retried by itself until a newer version appears (the user can still press "Update now").</summary>
        public static int GetAutoAttemptedVersion(int slot) =>
            int.TryParse(AppSettingsRegistry.Get(App, Section, AutoAttemptKey(slot), ""), NumberStyles.None, CultureInfo.InvariantCulture, out int v) ? v : 0;

        public static void SetAutoAttemptedVersion(int slot, int version) =>
            AppSettingsRegistry.Set(App, Section, AutoAttemptKey(slot), version.ToString(CultureInfo.InvariantCulture));

        /// <summary>Whether the user turned automatic updates on for this library (default: off).</summary>
        public static bool GetAutoUpdate(int slot) => AppSettingsRegistry.Get(App, Section, AutoUpdateKey(slot), "") == "1";

        public static void SetAutoUpdate(int slot, bool enabled) =>
            AppSettingsRegistry.Set(App, Section, AutoUpdateKey(slot), enabled ? "1" : "");

        /// <summary>When the automatic check last ran for this library, or null when it never did.</summary>
        public static DateTime? GetLastAutoCheckUtc(int slot) =>
            long.TryParse(AppSettingsRegistry.Get(App, Section, LastCheckKey(slot), ""), NumberStyles.None, CultureInfo.InvariantCulture, out long ticks)
                ? new DateTime(ticks, DateTimeKind.Utc) : null;

        public static void SetLastAutoCheckUtc(int slot, DateTime utc) =>
            AppSettingsRegistry.Set(App, Section, LastCheckKey(slot), utc.Ticks.ToString(CultureInfo.InvariantCulture));

        private static List<SeforimDbAdditionalLibrary> Read()
        {
            var list = new List<SeforimDbAdditionalLibrary>();
            string raw = AppSettingsRegistry.Get(App, Section, ListKey, "");
            foreach (string line in raw.Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string[] parts = line.TrimEnd('\r').Split('\t');
                if (parts.Length != 3) continue;
                if (!int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out int slot)) continue;
                if (slot < 1 || slot > SeforimDbLibraryId.MaxSlot) continue;
                list.Add(new SeforimDbAdditionalLibrary(slot, parts[2], parts[1]));
            }
            return list;
        }

        private static void Write(List<SeforimDbAdditionalLibrary> all)
        {
            var lines = new List<string>(all.Count);
            foreach (var l in all)
                lines.Add(l.Slot.ToString(CultureInfo.InvariantCulture) + "\t" + l.Label + "\t" + l.Path);
            AppSettingsRegistry.Set(App, Section, ListKey, string.Join("\n", lines));
        }

        /// <summary>The next unused slot: the stored counter, but never at or below a slot in use
        /// (guards a counter that was lost).</summary>
        private static int ReadNextSlot(List<SeforimDbAdditionalLibrary> all)
        {
            int next = 1;
            if (int.TryParse(AppSettingsRegistry.Get(App, Section, NextSlotKey, "1"), NumberStyles.None,
                    CultureInfo.InvariantCulture, out int stored) && stored > 1) next = stored;
            foreach (var l in all) if (l.Slot >= next) next = l.Slot + 1;
            return next;
        }

        private static string CleanField(string value) =>
            value.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
    }
}
