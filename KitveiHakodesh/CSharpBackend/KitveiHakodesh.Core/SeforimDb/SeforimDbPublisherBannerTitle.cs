using System;
using System.Collections.Generic;
using System.Text;

namespace KitveiHakodesh.Core.SeforimDb
{
    public sealed partial class SeforimDbQueries
    {
        /// <summary>
        /// Otzaria's expandBannerTitle (lib/book_protection/utils/banner_title.dart): <c>{title}</c>
        /// becomes the book title - percent-encoded inside a link target <c>[label](target)</c>,
        /// as-is everywhere else.
        /// </summary>
        internal static string ExpandBannerTitle(string text, string title)
        {
            const string Placeholder = "{title}";
            if (!text.Contains(Placeholder, StringComparison.Ordinal)) return text;
            string encoded = PercentEncodeTitle(title);
            string linked = System.Text.RegularExpressions.Regex.Replace(
                text, @"\[([^\]\n]*)\]\(([^)\n]*)\)",
                m => "[" + m.Groups[1].Value + "](" + m.Groups[2].Value.Replace(Placeholder, encoded, StringComparison.Ordinal) + ")");
            return linked.Replace(Placeholder, title, StringComparison.Ordinal);
        }

        // Java's URLEncoder.encode(title, UTF_8) with space as %20 - what Otzaria matches.
        private static string PercentEncodeTitle(string title)
        {
            var sb = new StringBuilder();
            foreach (byte b in Encoding.UTF8.GetBytes(title))
            {
                bool kept = (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
                    || b == '.' || b == '-' || b == '*' || b == '_';
                if (kept) sb.Append((char)b);
                else sb.Append('%').Append(b.ToString("X2", System.Globalization.CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }
    }
}
