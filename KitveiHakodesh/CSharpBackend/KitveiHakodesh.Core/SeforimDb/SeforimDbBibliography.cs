using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The bibliography: the library's books searched by title or author, windowed - a thin ranked
    /// id list, then title, path and authors (GetBookSummaries) and print place and year
    /// (GetBookPublications) for the rows on screen. Without the hidden shelf (SeforimDbHiddenShelf.cs).
    /// THINKING only (Core/CLAUDE.md 5): the SQL is in SeforimDbSqlStrings.cs, the calls in
    /// SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Ids of the books whose title or an author's name contains <paramref name="query"/>
        /// (exact text; "" = every book): title equal, starts with, contains, then by author; ties by title.</summary>
        public List<int> SearchBibliography(string? query) =>
            ReadBibliographyBookIds((query ?? "").Trim(), GetHiddenCategoryIds());

        /// <summary>Every author (id, name), for matching them to other sources' names (BiographyBookLinks).</summary>
        public List<(int Id, string Name)> GetAllAuthors() => ReadAllAuthors();

        /// <summary>Ids of the books by the given authors, by title, without the hidden shelf.</summary>
        public List<int> GetBookIdsByAuthors(List<int> authorIds) => ReadBookIdsByAuthors(authorIds, GetHiddenCategoryIds());

        /// <summary>(id, title) of the books titled one of <paramref name="titles"/>, or so with a
        /// " (...)" edition note, without the hidden shelf.</summary>
        public List<(int Id, string Title)> GetBooksByTitles(List<string> titles) => ReadBooksByTitles(titles, GetHiddenCategoryIds());

        /// <summary>Print places and dates of the given books, in the order asked; books with
        /// neither are left out.</summary>
        public List<BookPublicationRow> GetBookPublications(List<int> bookIds)
        {
            var list = new List<BookPublicationRow>();
            if (bookIds is null || bookIds.Count == 0) return list;
            var byId = ReadBookPublications(bookIds);
            var seen = new HashSet<int>();
            foreach (int id in bookIds)
                if (seen.Add(id) && byId.TryGetValue(id, out var row)) list.Add(row);
            return list;
        }
    }
}
