using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using KitveiHakodesh.Core.Settings;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>One additional library as the settings page lists it.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibraryRow
    {
        public int Slot { get; set; }
        public string Label { get; set; } = "";
        public string Path { get; set; } = "";
        /// <summary>Empty when the library can be read; else why it is left out of the catalog.</summary>
        public string Problem { get; set; } = "";
        /// <summary>The library file names an update address and key (so it can be checked and updated).</summary>
        public bool HasUpdateSource { get; set; }
        /// <summary>The user turned automatic updates on for this library.</summary>
        public bool AutoUpdate { get; set; }
        /// <summary>False when the user switched the library off: its books are hidden everywhere.</summary>
        public bool Enabled { get; set; } = true;
        /// <summary>Its books that the main library already has (same folder, same title) are hidden.</summary>
        public bool HideDuplicates { get; set; }
    }

    /// <summary>One on/off option of one library (switched on, hide duplicates).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibraryOptionArgs
    {
        public int Slot { get; set; }
        public bool Value { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibraryRenameArgs
    {
        public int Slot { get; set; }
        public string Label { get; set; } = "";
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibraryAutoUpdateArgs
    {
        public int Slot { get; set; }
        public bool Enabled { get; set; }
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibrariesResult
    {
        public List<AdditionalLibraryRow> Rows { get; set; } = new();
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AddAdditionalLibraryArgs
    {
        public string Path { get; set; } = "";
        public string Label { get; set; } = "";
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class AdditionalLibrarySlotArgs
    {
        public int Slot { get; set; }
    }

    /// <summary>
    /// The settings page's three commands for the extra libraries: list, add, remove. THINKING only
    /// (Core/CLAUDE.md 5a): the file check is one call into the queries file.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Every configured library with the reason it cannot be read, when it cannot.</summary>
        public AdditionalLibrariesResult GetAdditionalLibraries()
        {
            var result = new AdditionalLibrariesResult();
            foreach (var library in SeforimDbAdditionalLibraries.GetAllIncludingDisabled())
            {
                string problem = File.Exists(library.Path) ? (ProbeLibraryFile(library.Path) ?? "") : "the file is not on disk";
                result.Rows.Add(new AdditionalLibraryRow
                {
                    Slot = library.Slot,
                    Label = library.Label,
                    Path = library.Path,
                    Problem = problem,
                    HasUpdateSource = problem.Length == 0 && SeforimDbLibraryUpdateCheck.HasUpdateSource(library.Path),
                    AutoUpdate = SeforimDbAdditionalLibraries.GetAutoUpdate(library.Slot),
                    Enabled = !SeforimDbAdditionalLibraries.GetDisabled(library.Slot),
                    HideDuplicates = SeforimDbAdditionalLibraries.GetHideDuplicates(library.Slot),
                });
            }
            return result;
        }

        /// <summary>Adds the file as a library. Throws, with the reason, when it is not a seforim database.</summary>
        public AdditionalLibrariesResult AddAdditionalLibrary(string path, string label)
        {
            string full = Path.GetFullPath(path.Trim());
            if (!File.Exists(full)) throw new FileNotFoundException("The library file does not exist.", full);
            if (!string.IsNullOrEmpty(_databasePath) &&
                string.Equals(Path.GetFullPath(_databasePath), full, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("This is the main library already; choose a different file.");
            string? problem = ProbeLibraryFile(full);
            if (problem != null) throw new InvalidDataException(problem);
            SeforimDbAdditionalLibraries.Add(full, ShortTag(full, label));
            return GetAdditionalLibraries();
        }

        /// <summary>
        /// The badge name for a new library: the one given when it is not just the file name, else the library's own
        /// display name (its schema_meta), else the file name without its extension, version number and separators
        /// ("otzarya-unofficial-books-53.db" is shown as "otzarya unofficial books"). The user renames it in settings.
        /// </summary>
        private static string ShortTag(string path, string given)
        {
            string stem = Path.GetFileNameWithoutExtension(path);
            if (!string.IsNullOrWhiteSpace(given) && !string.Equals(given.Trim(), stem, StringComparison.OrdinalIgnoreCase))
                return given.Trim();
            var meta = ReadSchemaMetaOfFile(path);
            foreach (string key in new[] { "display_name", "library_name" })
                if (meta.TryGetValue(key, out string? name) && !string.IsNullOrWhiteSpace(name)) return name.Trim();
            string cleaned = System.Text.RegularExpressions.Regex.Replace(stem, @"[-_ ]*(v|ver|version)?[-_ ]*\d+([.]\d+)*$", "");
            cleaned = cleaned.Replace('-', ' ').Replace('_', ' ').Trim();
            return cleaned.Length > 0 ? cleaned : stem;
        }

        /// <summary>Renames the library's badge (the name shown after a book's title).</summary>
        public AdditionalLibrariesResult RenameAdditionalLibrary(int slot, string label)
        {
            if (!SeforimDbAdditionalLibraries.Rename(slot, label))
                throw new InvalidOperationException("There is no library in slot " + slot + ".");
            return GetAdditionalLibraries();
        }

        /// <summary>Asks the library's own update source whether a newer version exists (the user pressed
        /// "check"; nothing is downloaded or changed).</summary>
        public async System.Threading.Tasks.Task<AdditionalLibraryUpdateResult> CheckAdditionalLibraryUpdateAsync(
            int slot, System.Threading.CancellationToken ct = default)
        {
            var library = SeforimDbAdditionalLibraries.GetAllIncludingDisabled().FirstOrDefault(l => l.Slot == slot)
                ?? throw new InvalidOperationException("There is no library in slot " + slot + ".");
            return await SeforimDbLibraryUpdateCheck.CheckAsync(library, ct);
        }

        /// <summary>Raised when an update has replaced a library's file (the slot): whatever was built from the
        /// old file, the full-text index first, is out of date.</summary>
        public static event Action<int>? AdditionalLibraryInstalled;

        internal static void RaiseAdditionalLibraryInstalled(int slot) => AdditionalLibraryInstalled?.Invoke(slot);

        /// <summary>Starts installing the newer version of the library in the background (the user pressed
        /// "update"); progress is read with <see cref="GetAdditionalLibraryUpdateStatus"/>.</summary>
        public AdditionalLibraryUpdateStatus StartAdditionalLibraryUpdate(int slot)
        {
            var library = SeforimDbAdditionalLibraries.GetAllIncludingDisabled().FirstOrDefault(l => l.Slot == slot)
                ?? throw new InvalidOperationException("There is no library in slot " + slot + ".");
            SeforimDbLibraryUpdateApply.Start(library);
            return SeforimDbLibraryUpdateApply.StatusOf(slot);
        }

        public AdditionalLibraryUpdateStatus GetAdditionalLibraryUpdateStatus(int slot) =>
            SeforimDbLibraryUpdateApply.StatusOf(slot);

        /// <summary>Turns automatic updates on or off for a library. Only a library whose file names an update
        /// address can have them on.</summary>
        public AdditionalLibrariesResult SetAdditionalLibraryAutoUpdate(int slot, bool enabled)
        {
            var library = SeforimDbAdditionalLibraries.GetAllIncludingDisabled().FirstOrDefault(l => l.Slot == slot)
                ?? throw new InvalidOperationException("There is no library in slot " + slot + ".");
            if (enabled && !SeforimDbLibraryUpdateCheck.HasUpdateSource(library.Path))
                throw new InvalidOperationException("This library does not provide an update address, so it cannot be updated automatically.");
            SeforimDbAdditionalLibraries.SetAutoUpdate(slot, enabled);
            return GetAdditionalLibraries();
        }

        /// <summary>Switches a library on or off. Off: its books leave the tree, links and every search, and
        /// nothing of it is deleted; no index is rebuilt (searches hide it, SeforimDbLibraryBookFilter.cs).</summary>
        public AdditionalLibrariesResult SetAdditionalLibraryEnabled(int slot, bool enabled)
        {
            RequireLibrary(slot);
            SeforimDbAdditionalLibraries.SetDisabled(slot, !enabled);
            return GetAdditionalLibraries();
        }

        /// <summary>Hides (or shows again) the library's books that the main library already has in the same
        /// folder under the very same title.</summary>
        public AdditionalLibrariesResult SetAdditionalLibraryHideDuplicates(int slot, bool hide)
        {
            RequireLibrary(slot);
            SeforimDbAdditionalLibraries.SetHideDuplicates(slot, hide);
            return GetAdditionalLibraries();
        }

        private static void RequireLibrary(int slot)
        {
            if (!SeforimDbAdditionalLibraries.GetAllIncludingDisabled().Any(l => l.Slot == slot))
                throw new InvalidOperationException("There is no library in slot " + slot + ".");
        }

        /// <summary>
        /// Removes a library from the app: its entry and settings, and any update files left beside it. The library
        /// FILE itself is the user's and is never touched. Refused while an update of it is running (that would
        /// leave its download half-way).
        /// </summary>
        public AdditionalLibrariesResult RemoveAdditionalLibrary(int slot)
        {
            var library = SeforimDbAdditionalLibraries.GetAllIncludingDisabled().FirstOrDefault(l => l.Slot == slot);
            if (library != null && SeforimDbLibraryUpdateApply.StatusOf(slot).Phase is not ("idle" or "done"))
                throw new InvalidOperationException("An update of this library is running; wait until it has finished, then remove it.");
            SeforimDbAdditionalLibraries.Remove(slot);
            if (library != null)
            {
                DeleteUpdateLeftovers(library.Path);
                DeleteBackLinkIndexes(library);
            }
            return GetAdditionalLibraries();
        }

        /// <summary>The files an update stages beside the library file (parts, resume records, the unpacked copy, the
        /// lock). Only files with those exact name patterns are removed; one that is in use stays.</summary>
        private static void DeleteUpdateLeftovers(string libraryPath)
        {
            string? folder = Path.GetDirectoryName(Path.GetFullPath(libraryPath));
            if (folder == null || !Directory.Exists(folder)) return;
            string name = Path.GetFileName(libraryPath);
            foreach (string file in Directory.EnumerateFiles(folder, name + ".update*"))
            {
                string rest = Path.GetFileName(file).Substring(name.Length);
                bool ours = rest == ".update" || rest == ".update-lock" || rest.StartsWith(".update-part", StringComparison.Ordinal) ||
                            rest.StartsWith(".update-patch", StringComparison.Ordinal);
                if (!ours) continue;
                try { File.Delete(file); }
                catch (IOException) { /* in use by something else: left for the user; the file is only our own staging copy */ }
                catch (UnauthorizedAccessException) { /* read-only or protected: same */ }
            }
        }
    }
}
