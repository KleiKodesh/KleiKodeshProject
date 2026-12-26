using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.TalmudPdf;
using KitveiHakodesh.Core.UserAnnotations;

namespace KitveiHakodesh.Core.BookView
{
    /// <summary>
    /// A book's open in the book view, in ONE command: the book's bare metadata (line count,
    /// connection flags, publisher limits and credit line, whether it has versions, its Talmud
    /// scan) and the window the reader opens on, exactly as <see cref="BookLineWindow"/> returns
    /// it. Everything else (the TOC, the alt TOC, the word-link targets, the version list, the
    /// HebrewBooks editions) the page asks for beside it or later; the first paint waits on this only.
    /// Every read is by key or by an indexed line range.
    /// </summary>
    public static class BookOpen
    {
        public static BookOpenResult Read(
            SeforimDbQueries library, UserAnnotationStore? annotations,
            int bookId, int fromLineIndex, int limit, int versionId, bool withDecorations)
        {
            var book = library.GetBookById(bookId);
            var result = new BookOpenResult { Book = book };
            if (book == null) return result;
            // An additional library's books have no versions or Talmud scans.
            if (bookId < SeforimDbLibraryId.SmallIdBand)
            {
                result.HasVersions = library.HasBookVersions(bookId);
                // Only a Talmud Bavli book (a tractate, Rashi, Tosafot) can have the tractate scan: the rest skip its reads and file probes.
                if (TalmudBavliPdfLocator.IsUnderTalmudBavli(book.CategoryPath))
                {
                    var tractate = TalmudBavliPdfLocator.Describe(bookId);
                    result.TalmudPdfPath = tractate.Path;
                    result.TalmudPdfDownloadable = tractate.Downloadable;
                }
            }
            if (limit > 0)
                result.Window = BookLineWindow.Read(library, annotations, bookId, limit, fromLineIndex, versionId, withDecorations);
            return result;
        }
    }

    /// <summary>A book's open (see <see cref="BookOpen"/>).</summary>
    [MessagePack.MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookOpenResult
    {
        /// <summary>Null when the library does not have the book.</summary>
        public BookInfo? Book { get; set; }
        /// <summary>The book has an alternate version with text: the toolbar shows the version control.</summary>
        public bool HasVersions { get; set; }
        /// <summary>Otzaria's scan of this tractate (or of the one this Rashi or Tosafot is on) on disk, or null.</summary>
        public string? TalmudPdfPath { get; set; }
        /// <summary>No scan on disk, but the scans can be downloaded beside the app.</summary>
        public bool TalmudPdfDownloadable { get; set; }
        /// <summary>The opening window; null when the book is missing or no window was asked.</summary>
        public BookLineWindowResult? Window { get; set; }
    }
}
