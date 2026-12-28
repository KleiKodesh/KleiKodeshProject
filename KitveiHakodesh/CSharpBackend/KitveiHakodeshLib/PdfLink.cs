using System;
using System.IO;
using System.Text.RegularExpressions;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// A PDF on this computer to open at a page. Two spellings:
    ///
    ///   kitveihakodeshapp://pdf?file=&lt;full path, URL-escaped&gt;&amp;page=&lt;n&gt;   a link (<see cref="TryParse"/>)
    ///   C:\folder\file.pdf#page=&lt;n&gt;                                  the command line, as Edge takes it (<see cref="TryParseArgument"/>)
    ///
    /// The page's own links are written by the frontend's utils/appDeepLink.ts buildPdfPageLink - change both together.
    ///
    /// Any web page can open a link, so a link names only a .pdf by its full path on a drive. A network path
    /// (\\server\...) is refused by its text, before the disk is asked: even File.Exists makes Windows
    /// contact that server and sign in to it.
    /// </summary>
    public sealed class PdfLink
    {
        public string FilePath { get; private set; }

        /// <summary>1-based; null = where the reader left the file.</summary>
        public int? Page { get; private set; }

        private static readonly Regex LinkRe = new Regex(@"^" + HostLink.AppScheme + @"://pdf/?\?([^#]*)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex ArgumentRe = new Regex(@"^(.+\.pdf)#page=([0-9]+)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        // A drive path; no further ':' (it would name a stream inside another file).
        private static readonly Regex DrivePathRe = new Regex(@"^[a-z]:[\\/][^:]*$", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        /// <summary>Returns null unless the URL is a well-formed PDF link. Does not touch the disk.</summary>
        public static PdfLink TryParse(string url)
        {
            Match match = LinkRe.Match((url ?? "").Trim());
            if (!match.Success) return null;
            string file = null, page = null;
            foreach (string part in match.Groups[1].Value.Split('&'))
            {
                int eq = part.IndexOf('=');
                if (eq < 0) continue;
                string name = part.Substring(0, eq).ToLowerInvariant();
                // Not '+' as a space: it is an ordinary letter of a file name.
                if (name == "file" && file == null) file = Uri.UnescapeDataString(part.Substring(eq + 1));
                else if (name == "page" && page == null) page = part.Substring(eq + 1);
            }
            if (file == null || !DrivePathRe.IsMatch(file)) return null;
            return Create(file, page);
        }

        /// <summary>
        /// Returns null unless the command-line argument is a PDF path with #page=. Typed or passed by a
        /// program on this computer, so any path that opens without #page= is accepted here too.
        /// </summary>
        public static PdfLink TryParseArgument(string argument)
        {
            Match match = ArgumentRe.Match((argument ?? "").Trim());
            if (!match.Success || match.Groups[1].Value.Contains("://")) return null;
            return Create(match.Groups[1].Value, match.Groups[2].Value);
        }

        private static PdfLink Create(string file, string pageText)
        {
            int? page = null;
            if (pageText != null)
            {
                if (!int.TryParse(pageText, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out int number) || number < 1) return null;
                page = number;
            }
            string path;
            // One spelling for one file (.., /), so that an open tab is recognised.
            try { path = Path.GetFullPath(file); }
            catch (Exception) { return null; } // not a path Windows can hold
            return path.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase) ? new PdfLink { FilePath = path, Page = page } : null;
        }
    }
}
