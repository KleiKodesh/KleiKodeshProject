using System;
using System.Text.RegularExpressions;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// A link that switches the app to one of the reader's workspaces, in this app's own scheme:
    ///
    ///   kitveihakodeshapp://workspace/&lt;workspace id, URL-escaped&gt;
    ///
    /// The taskbar jump list's tasks launch the app with these (<see cref="TaskbarJumpList"/>);
    /// the page switches as a click in its workspaces menu does.
    /// </summary>
    public sealed class WorkspaceLink
    {
        /// <summary>The page's workspace id (unescaped).</summary>
        public string WorkspaceId { get; private set; }

        private static readonly Regex LinkRe = new Regex(
            @"^" + HostLink.AppScheme + @"://workspace/([^/?#\s]+)/?$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        /// <summary>The link for a workspace id.</summary>
        public static string For(string workspaceId) =>
            HostLink.AppScheme + "://workspace/" + Uri.EscapeDataString(workspaceId);

        /// <summary>Returns null unless the URL is a workspace link.</summary>
        public static WorkspaceLink TryParse(string url)
        {
            if (string.IsNullOrWhiteSpace(url)) return null;
            Match match = LinkRe.Match(url.Trim());
            if (!match.Success) return null;
            string id;
            try { id = Uri.UnescapeDataString(match.Groups[1].Value); }
            catch (UriFormatException) { return null; }
            return string.IsNullOrEmpty(id) ? null : new WorkspaceLink { WorkspaceId = id };
        }
    }
}
