using System;
using System.Collections.Generic;
using System.IO;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.TalmudPdf
{
    /// <summary>
    /// The per-tractate Talmud Bavli PDFs ("tractate title.pdf"): first Otzaria's own, a folder named
    /// after the Talmud Bavli category beside the library's seforim.db (or one level up, the library
    /// root) - wherever that library is; then the copy this app downloads beside itself
    /// (<see cref="TalmudBavliPdfDownload.AppFolder"/>). A folder whose ".version" reads "installing" is skipped.
    /// </summary>
    public static class TalmudBavliPdfLocator
    {
        /// <summary>The category and folder name (Hebrew "Talmud Bavli").</summary>
        internal const string TalmudBavliName = "תלמוד בבלי";

        /// <summary>Second-level category prefix (Hebrew "Seder ").</summary>
        private const string SederPrefix = "סדר ";

        /// <summary>Folders (Hebrew "Rashi", "Tosafot", without quote marks) of the commentaries printed on the
        /// scanned page itself: their books get the scan of the tractate they are on.</summary>
        private static readonly string[] OnThePageCommentaries = { "רשי", "תוספות" };

        /// <summary>Between a commentary's name and its tractate in a book title (Hebrew "on").</summary>
        private const string OnTractate = " על ";

        /// <summary>Whether a book's category path (root first) is under Talmud Bavli: only such a
        /// book can be a tractate or a commentary on its page, so callers skip <see cref="Describe"/> (its reads and file probes) for the rest.</summary>
        public static bool IsUnderTalmudBavli(IReadOnlyList<string> categoryPath)
            => categoryPath.Count > 0 && categoryPath[0].Trim().StartsWith(TalmudBavliName, StringComparison.Ordinal);

        /// <summary>Full path of the tractate's PDF, or null when the book is not a tractate
        /// (or Rashi or Tosafot on one) or no PDF is on disk.</summary>
        public static string? TalmudPdfPathOf(int bookId) => Describe(bookId).Path;

        /// <summary>Whether the file sits directly in one of the tractate-scan folders: only such a file can be a tractate's scan.</summary>
        public static bool IsInScansFolder(string filePath)
        {
            string? seforimDbPath = SeforimDbPathResolver.Resolve().Path;
            string? folder = Path.GetDirectoryName(filePath);
            if (string.IsNullOrWhiteSpace(seforimDbPath) || string.IsNullOrEmpty(folder)) return false;
            foreach (string candidate in CandidateFolders(seforimDbPath!))
                if (string.Equals(candidate.TrimEnd('\\', '/'), folder!.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        /// <summary>The book as a Talmud Bavli tractate, or as Rashi or Tosafot on one: the tractate's PDF on disk, or - when there is none
        /// anywhere - that the scans can be downloaded beside the app (<see cref="TalmudBavliPdfDownload"/>).</summary>
        public static TalmudBavliTractate Describe(int bookId)
        {
            string? seforimDbPath = SeforimDbPathResolver.Resolve().Path;
            if (string.IsNullOrWhiteSpace(seforimDbPath) || !File.Exists(seforimDbPath)) return TalmudBavliTractate.None;

            string? title = null;
            var categories = new List<string>();   // root first
            // The book's folder chain from category_closure, root first (category.level ascending).
            foreach (var (bookTitle, folderTitle) in SeforimDbQueries.ReadBookTitleWithFolderChain(seforimDbPath!, bookId))
            {
                if (title == null && bookTitle != null) title = bookTitle;
                categories.Add(folderTitle == null ? "" : folderTitle.Trim());
            }

            if (string.IsNullOrWhiteSpace(title) || categories.Count == 0) return TalmudBavliTractate.None;
            if (!categories[0].StartsWith(TalmudBavliName, StringComparison.Ordinal)) return TalmudBavliTractate.None;
            string? tractate = title!.Trim();
            bool isCommentary = categories.Count > 1 && !categories[1].StartsWith(SederPrefix, StringComparison.Ordinal);
            if (isCommentary) tractate = TractateOfCommentary(tractate, categories);
            if (string.IsNullOrEmpty(tractate)) return TalmudBavliTractate.None;

            string fileName = tractate + ".pdf";
            if (fileName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return TalmudBavliTractate.None;

            foreach (string folder in CandidateFolders(seforimDbPath!))
            {
                try
                {
                    if (!Directory.Exists(folder) || IsInstalling(folder)) continue;
                    string path = Path.Combine(folder, fileName);
                    if (File.Exists(path)) return new TalmudBavliTractate(path, false);
                }
                catch { /* unreadable folder - try the next one */ }
            }
            // A commentary on a tractate the library has no text of (Tosafot on Kinnim) has no scan to download either.
            if (isCommentary && !SeforimDbQueries.HasBookTitled(seforimDbPath!, tractate!)) return TalmudBavliTractate.None;
            return new TalmudBavliTractate(null, true);
        }

        /// <summary>The tractate Rashi or Tosafot is on, from the book's title ("commentary on tractate"); null for any other book.</summary>
        internal static string? TractateOfCommentary(string title, IReadOnlyList<string> categories)
        {
            bool onThePage = false;
            foreach (string category in categories)
                if (Array.IndexOf(OnThePageCommentaries, category.Replace("\"", "").Replace("״", "").Trim()) >= 0) onThePage = true;
            int on = onThePage ? title.IndexOf(OnTractate, StringComparison.Ordinal) : -1;
            return on < 0 ? null : title.Substring(on + OnTractate.Length).Trim();
        }

        private static IEnumerable<string> CandidateFolders(string seforimDbPath)
        {
            string? dbFolder = Path.GetDirectoryName(seforimDbPath);
            if (dbFolder == null) yield break;
            yield return Path.Combine(dbFolder, TalmudBavliName);
            string? libraryRoot = Path.GetDirectoryName(dbFolder);
            if (!string.IsNullOrEmpty(libraryRoot)) yield return Path.Combine(libraryRoot, TalmudBavliName);
            yield return TalmudBavliPdfDownload.AppFolder;
        }

        internal static bool IsInstalling(string folder)
        {
            string versionFile = Path.Combine(folder, ".version");
            return File.Exists(versionFile)
                && string.Equals(File.ReadAllText(versionFile).Trim(), "installing", StringComparison.OrdinalIgnoreCase);
        }
    }

    /// <summary>What <see cref="TalmudBavliPdfLocator.Describe"/> found: the PDF on disk, or whether it can be downloaded.</summary>
    public sealed record TalmudBavliTractate(string? Path, bool Downloadable)
    {
        public static readonly TalmudBavliTractate None = new(null, false);
    }
}
