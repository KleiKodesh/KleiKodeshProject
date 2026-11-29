using System;
using System.Collections.Generic;
using System.Text;

namespace KitveiHakodesh.Core.SeforimDb
{
    public sealed partial class SeforimDbQueries
    {
        // Otzaria schema 7+: book_protection(bookId, level) and banner(id, text) +
        // book_banner(bookId, bannerId). Older DBs (schema 6, Zayit) have none of them -
        // then every book is unprotected and has no banner. Protected/credited books are
        // few, so each table is read whole, once, with the catalog (and dropped with it when
        // the file changes - ForgetShapeIfFileChanged clears the catalog cache). The read
        // (SeforimDbSchema) treats tables of another shape like missing ones.

        /// <summary>Fills <see cref="BookRow.Protection"/> and <see cref="BookRow.PublisherBanner"/>
        /// on catalog rows. Leaves both null on a DB without the tables.</summary>
        private void AttachBookProtection(List<BookRow> books)
        {
            var schema = CurrentSchema();
            var (levels, bannerRows) = ReadBookProtectionTables(schema.HasBookProtectionLevels, schema.HasBookBanners);
            var banners = new Dictionary<int, string>();
            foreach (var (bookId, title, text) in bannerRows)
                banners[bookId] = ExpandBannerTitle(text, title);

            if (levels.Count == 0 && banners.Count == 0) return;
            foreach (var book in books)
            {
                if (levels.TryGetValue(book.Id, out int level) && level > 0)
                    book.Protection = BookProtection.ForLevel(level);
                if (banners.TryGetValue(book.Id, out string? banner) && banner.Trim().Length > 0)
                    book.PublisherBanner = banner;
            }
        }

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
