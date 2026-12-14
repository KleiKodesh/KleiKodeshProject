using System;
using System.Text.RegularExpressions;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// A link to one entry of the home page history (the page's recent locations), in this
    /// app's own scheme:
    ///
    ///   kitveihakodeshapp://recent/&lt;location id, URL-escaped&gt;
    ///
    /// The taskbar jump list's items launch the app with these (<see cref="TaskbarJumpList"/>);
    /// the page opens the entry exactly as a click on its home page card does.
    /// </summary>
    public sealed class RecentLocationLink
    {
        /// <summary>The page's location id (unescaped).</summary>
        public string LocationId { get; private set; }

        private static readonly Regex LinkRe = new Regex(
            @"^(?:" + HostLink.AppScheme + "|" + HostLink.LegacyAppScheme + @")://recent/([^/?#\s]+)/?$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        /// <summary>The link for a location id.</summary>
        public static string For(string locationId) =>
            HostLink.AppScheme + "://recent/" + Uri.EscapeDataString(locationId);

        /// <summary>Returns null unless the URL is a recent-location link.</summary>
        public static RecentLocationLink TryParse(string url)
        {
            if (string.IsNullOrWhiteSpace(url)) return null;
            Match match = LinkRe.Match(url.Trim());
            if (!match.Success) return null;
            string id;
            try { id = Uri.UnescapeDataString(match.Groups[1].Value); }
            catch (UriFormatException) { return null; }
            return string.IsNullOrEmpty(id) ? null : new RecentLocationLink { LocationId = id };
        }
    }
}
