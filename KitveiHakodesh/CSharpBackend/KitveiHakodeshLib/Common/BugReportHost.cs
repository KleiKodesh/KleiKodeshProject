#nullable enable
using System;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Common.BugReport;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.Updates;

namespace KitveiHakodeshLib.Common
{
    /// <summary>
    /// The host's side of "report a problem" (Core/Common/BugReport, linked): the versions only a
    /// desktop process knows, and the Desktop as the place a report that could not be sent is saved.
    /// Used by the app's bridge ("sendBugReport") and the Word add-in's report dialog.
    /// </summary>
    public static class BugReportHost
    {
        /// <summary>The installed Klei Kodesh version (the installer's registry entry); "" when not installed (dev).</summary>
        public static string InstalledVersion()
        {
            try { return UpdateInstallers.InstalledVersion(UserProfile.Hive) ?? ""; }
            catch { return ""; }
        }

        /// <summary>"16.0.18129.20158 ClickToRun x64", or "not found".</summary>
        public static string OfficeVersion()
        {
            try
            {
                var word = WordInstallProbe.Detect();
                if (!word.Found) return "not found";
                return ((word.Version ?? "") + " " + word.Kind + " " + (word.Bitness ?? "")).Trim();
            }
            catch (Exception ex) { return "unknown (" + ex.GetType().Name + ")"; }
        }

        /// <summary>
        /// Sends the report (Core BugReportSender). A report that could not be sent is saved on the
        /// user's Desktop - a file the user is asked to email, not app data, so it is the one file
        /// written outside the app folder.
        /// </summary>
        public static Task<BugReportResult> SendAsync(BugReportRequest request)
        {
            if (string.IsNullOrEmpty(request.AppVersion)) request.AppVersion = InstalledVersion();
            if (string.IsNullOrEmpty(request.OfficeVersion)) request.OfficeVersion = OfficeVersion();
            string desktop = "";
            try { desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory); } catch { }
            return BugReportSender.SendAsync(request, desktop);
        }
    }
}
