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
            foreach (var library in SeforimDbAdditionalLibraries.GetAll())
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
            SeforimDbAdditionalLibraries.Add(full, label);
            return GetAdditionalLibraries();
        }

        /// <summary>Asks the library's own update source whether a newer version exists (the user pressed
        /// "check"; nothing is downloaded or changed).</summary>
        public async System.Threading.Tasks.Task<AdditionalLibraryUpdateResult> CheckAdditionalLibraryUpdateAsync(
            int slot, System.Threading.CancellationToken ct = default)
        {
            var library = SeforimDbAdditionalLibraries.GetAll().FirstOrDefault(l => l.Slot == slot)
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
            var library = SeforimDbAdditionalLibraries.GetAll().FirstOrDefault(l => l.Slot == slot)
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
            var library = SeforimDbAdditionalLibraries.GetAll().FirstOrDefault(l => l.Slot == slot)
                ?? throw new InvalidOperationException("There is no library in slot " + slot + ".");
            if (enabled && !SeforimDbLibraryUpdateCheck.HasUpdateSource(library.Path))
                throw new InvalidOperationException("This library does not provide an update address, so it cannot be updated automatically.");
            SeforimDbAdditionalLibraries.SetAutoUpdate(slot, enabled);
            return GetAdditionalLibraries();
        }

        public AdditionalLibrariesResult RemoveAdditionalLibrary(int slot)
        {
            SeforimDbAdditionalLibraries.Remove(slot);
            return GetAdditionalLibraries();
        }
    }
}
