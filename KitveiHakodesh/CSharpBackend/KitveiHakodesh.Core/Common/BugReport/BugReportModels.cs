#nullable enable
using System.Collections.Generic;

namespace KitveiHakodesh.Core.Common.BugReport
{
    /// <summary>
    /// What the user filled in on the "report a problem" form, plus the versions the host knows.
    /// Built by the host (the desktop app's bridge handler, the Word add-in's dialog); never sent
    /// over the service pipe, so no MessagePack attributes.
    /// </summary>
    public sealed class BugReportRequest
    {
        /// <summary>The user's own words. Posted publicly (as a GitHub issue) by the relay.</summary>
        public string Description { get; set; } = "";

        /// <summary>Where the maintainer answers. Kept private by the relay - never in the issue.</summary>
        public string Email { get; set; } = "";

        /// <summary>Zip the logs and send them along (the form's checkbox, on by default).</summary>
        public bool AttachLogs { get; set; } = true;

        /// <summary>"app" (Kitvei Hakodesh) or "addin" (Klei Kodesh in Word).</summary>
        public string Source { get; set; } = "app";

        public string AppVersion { get; set; } = "";
        public string AddinVersion { get; set; } = "";
        public string OfficeVersion { get; set; } = "";

        /// <summary>Log folders beyond the app root's logs\ (the add-in's own logs\ beside its dll).</summary>
        public List<string> ExtraLogFolders { get; set; } = new List<string>();
    }

    /// <summary>How the send ended. Exactly one of: Sent, or SavedZipPath / Error set.</summary>
    public sealed class BugReportResult
    {
        public bool Sent { get; set; }

        /// <summary>The relay's ticket id (also in the issue and the email subject).</summary>
        public string Ticket { get; set; } = "";

        /// <summary>The GitHub issue number the relay opened, 0 when unknown.</summary>
        public int Issue { get; set; }

        /// <summary>Not sent: the report (description + logs) saved here for the user to email by hand.</summary>
        public string SavedZipPath { get; set; } = "";

        /// <summary>Why it was not sent (technical; the UI shows its own Hebrew text).</summary>
        public string Error { get; set; } = "";
    }
}
