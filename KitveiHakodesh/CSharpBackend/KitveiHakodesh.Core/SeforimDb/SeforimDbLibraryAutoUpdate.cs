using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Automatic updates of extra libraries. Off by default: only a library the user turned them on for is
    /// touched, and only one whose file names an update address. Called by the service now and then (it
    /// decides what is due: each library is checked at most once a day); a newer version found is installed
    /// in the background by the same installer the "Update now" button uses (signed manifest, verified file,
    /// the old file untouched on any failure). The address comes from the library file itself, so it may
    /// change or stop working: a failed check is reported in the returned messages and tried again the next day.
    /// </summary>
    public static class SeforimDbLibraryAutoUpdate
    {
        private static readonly TimeSpan Interval = TimeSpan.FromHours(24);

        /// <summary>An update is downloading or installing.</summary>
        public static bool IsAnyUpdateRunning => SeforimDbLibraryUpdateApply.AnyRunning;

        /// <summary>Checks every library that is due and starts the installs; returns one line per outcome worth logging.</summary>
        public static async Task<IReadOnlyList<string>> RunDueAsync(CancellationToken ct)
        {
            var messages = new List<string>();
            foreach (var library in SeforimDbAdditionalLibraries.GetAllIncludingDisabled())
            {
                if (!SeforimDbAdditionalLibraries.GetAutoUpdate(library.Slot)) continue;
                var now = DateTime.UtcNow;
                var last = SeforimDbAdditionalLibraries.GetLastAutoCheckUtc(library.Slot);
                // A clock set back counts as due (the stamp is in the future); otherwise once a day.
                if (last is DateTime when && when <= now && now - when < Interval) continue;
                if (SeforimDbLibraryUpdateApply.StatusOf(library.Slot).Phase is not ("idle" or "done")) continue;   // already running

                SeforimDbAdditionalLibraries.SetLastAutoCheckUtc(library.Slot, now);
                var check = await SeforimDbLibraryUpdateCheck.CheckAsync(library, ct);
                if (check.Error.Length > 0)
                {
                    // A failed check (often no network yet right after start-up) is tried again in an hour, not a day.
                    SeforimDbAdditionalLibraries.SetLastAutoCheckUtc(library.Slot, now - (Interval - TimeSpan.FromHours(1)));
                    messages.Add("automatic update check of '" + library.Label + "' failed: " + check.Error);
                }
                else if (!check.HasUpdateSource) messages.Add("'" + library.Label + "' no longer provides an update address; nothing checked");
                else if (check.UpdateAvailable)
                {
                    // One automatic attempt per version: a download that failed (bad file, full disk) must not repeat
                    // a gigabyte every day. The "Update now" button stays available.
                    if (SeforimDbAdditionalLibraries.GetAutoAttemptedVersion(library.Slot) >= check.LatestVersion)
                    {
                        messages.Add("version " + check.LatestVersion + " of '" + library.Label + "' was already tried automatically; use \"Update now\" to try again");
                        continue;
                    }
                    // The user may have turned it off or removed the library while the manifest was being fetched.
                    var still = SeforimDbAdditionalLibraries.GetAllIncludingDisabled().FirstOrDefault(l => l.Slot == library.Slot);
                    if (still == null || !SeforimDbAdditionalLibraries.GetAutoUpdate(library.Slot)) continue;
                    SeforimDbAdditionalLibraries.SetAutoAttemptedVersion(library.Slot, check.LatestVersion);
                    messages.Add("installing version " + check.LatestVersion + " of '" + library.Label + "' (installed: " + check.InstalledVersion + ")");
                    SeforimDbLibraryUpdateApply.Start(still);
                }
            }
            return messages;
        }
    }
}
