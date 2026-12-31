namespace KitveiHakodesh.Core.SeforimDb
{
    public sealed partial class SeforimDbQueries
    {
        /// <summary>One book's metadata for the book view: line count, which connections it has, its
        /// title and category path, and the publisher's copy limit and credit line (when the library
        /// has them). Null for a book the library does not have.</summary>
        public BookInfo? GetBookById(int id)
        {
            if (id >= SeforimDbLibraryId.SmallIdBand) return GetBookByIdOfAdditionalLibrary(id);
            var schema = CurrentSchema();
            var data = ReadBookInfo(id, schema.HasBookProtectionLevels, schema.HasBookBanners);
            if (data == null) return null;

            var book = data.Info;
            if (data.ProtectionLevel is int level && level > 0)
                book.Protection = BookProtection.ForLevel(level);
            if (data.BannerText != null)
            {
                string banner = ExpandBannerTitle(data.BannerText, data.BannerBookTitle ?? "");
                if (banner.Trim().Length > 0) book.PublisherBanner = banner;
            }
            SetBackLinkFlags(book, id);
            return book;
        }

        /// <summary>The user's file behind a book of Otzaria's personal-books library that keeps no text of it.
        /// Only there: a path written in any other library is never opened (Otzaria's rule for a library
        /// file it did not make). <paramref name="book"/> still has this library's own category path.</summary>
        internal string? SourceFileOf(BookInfo book, int id)
        {
            var schema = CurrentSchema();
            if (!schema.BookHas("filePath") || !schema.BookHas("fileType")) return null;
            if (book.CategoryPath.Count == 0 || !SeforimDbCategoryGraph.IsPersonalBooksRoot(book.CategoryPath[0])) return null;
            return ReadBookSourceFile(id);
        }
    }
}
