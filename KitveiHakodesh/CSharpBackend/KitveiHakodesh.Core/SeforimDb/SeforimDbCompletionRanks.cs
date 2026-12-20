using System;
using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The places autocomplete looks in, from the library. The order is the user's rule: the more
    /// basic a book, the better its match; the notebook's own book and its commentaries come first.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>The base-book groups, most basic first: their root category titles, compared
        /// without quote marks (the catalog writes them several ways).</summary>
        private static readonly string[] CompletionBaseRankRoots =
        {
            "תנך", "משנה", "תוספתא", "תלמוד בבלי", "תלמוד ירושלמי", "מדרש", "הלכה",
        };

        /// <summary>
        /// The base books (book.isBaseBook) of each group in <see cref="CompletionBaseRankRoots"/>,
        /// in that order; a group the library does not have is an empty list (the positions stay fixed). A few hundred ids in all.
        /// </summary>
        public List<List<long>> ReadCompletionBaseRanks()
        {
            using var db = OpenReadSession();
            var roots = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var (id, title) in db.ReadRootCategories())
                roots[WithoutQuoteMarks(title)] = id;
            var ranks = new List<List<long>>();
            foreach (string title in CompletionBaseRankRoots)
            {
                ranks.Add(roots.TryGetValue(title, out int root) ? db.ReadBaseBooksUnderCategory(root) : new List<long>());
            }
            return ranks;
        }

        /// <summary>The book a notebook is on and its commentaries, the book first: the
        /// related-books list's own groups, which hold only the books that depend on it
        /// (commentary, super-commentary, targum, midrash, parshanut, dibur hamatchil links and the
        /// books the library lists as based on it), never references or its base texts.</summary>
        public List<long> ReadCompletionNotebookRank(int bookId)
        {
            var books = new List<long> { bookId };
            foreach (var section in GetRelatedBooks(bookId).Sections)
                foreach (var b in section.Books)
                    if (!b.IsBaseText && b.ViaSourceBookId == null && !books.Contains(b.BookId))
                        books.Add(b.BookId);
            return books;
        }

        /// <summary>The books the library lists as based on <paramref name="baseBookId"/> (its
        /// commentaries proper: Tosafot on a tractate, not a collection that quotes them).</summary>
        public List<long> ReadCompletionCommentaries(long baseBookId)
        {
            using var db = OpenReadSession();
            return db.ReadBooksOnBase(baseBookId);
        }

        private static string WithoutQuoteMarks(string s) =>
            new string(s.Where(c => c != '"' && c != '\'' && c != '״' && c != '׳').ToArray()).Trim();
    }
}
