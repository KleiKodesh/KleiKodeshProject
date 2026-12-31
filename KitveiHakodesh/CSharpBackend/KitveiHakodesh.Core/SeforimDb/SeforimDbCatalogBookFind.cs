namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Finding catalog books by their title (the Otzaria add-in API names books by title):
    /// a title-contains list and an exact-title lookup, both in the stored tree order
    /// (SeforimDbBookTreeOrderTable.cs; no fallback when it is missing) and both without the
    /// hidden shelf (SeforimDbHiddenShelf.cs).
    /// THINKING only (Core/CLAUDE.md 5a): the SQL is in SeforimDbSqlStrings.cs, the calls in
    /// SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>The most books FindCatalogBooks returns.</summary>
        public const int MaxCatalogBookFindLimit = 200;

        /// <summary>Books whose title contains <paramref name="text"/> - or, with
        /// <paramref name="prefix"/>, starts with it (the search bar's '@' book suggestions) -
        /// (exact, case-sensitive; "" = every book), in catalog tree order, the first
        /// <paramref name="limit"/> (at most 200). Empty when the stored tree order is unavailable.</summary>
        public List<CatalogBookRow> FindCatalogBooks(string? text, int limit, bool prefix = false)
        {
            if (limit <= 0 || !EnsureBookTreeOrder()) return new List<CatalogBookRow>();
            return ReadCatalogBooksByTitleText(text ?? "", prefix, Math.Min(limit, MaxCatalogBookFindLimit), GetHiddenCategoryIds());
        }

        /// <summary>Category titles starting with <paramref name="prefix"/> (exact, case-sensitive; the
        /// search bar's '@' suggestions), each once, the highest in the tree first, the first
        /// <paramref name="limit"/> (at most 200). Categories without any book and the hidden shelf are left out.</summary>
        public List<string> FindCatalogCategoryTitles(string? prefix, int limit)
        {
            if (limit <= 0 || string.IsNullOrEmpty(prefix)) return new List<string>();
            return ReadCatalogCategoryTitles(prefix, Math.Min(limit, MaxCatalogBookFindLimit), GetHiddenCategoryIds());
        }

        /// <summary>
        /// One catalog book by id, or else by exact title (the first in catalog tree order), with
        /// its category path and authors. Null when there is no such book or it is on the hidden
        /// shelf (by title: also when the stored tree order is unavailable).
        /// </summary>
        public BookSummaryRow? ResolveCatalogBook(int? bookId, string? title)
        {
            int? id = bookId;
            if (id is int given)
            {
                if (IsHiddenBook(given)) return null;
            }
            else
            {
                if (string.IsNullOrEmpty(title) || !EnsureBookTreeOrder()) return null;
                id = ReadCatalogBookIdByExactTitle(title, GetHiddenCategoryIds());
                if (id is null) return null;
            }
            return GetBookSummaries(new List<int> { id.Value }).FirstOrDefault();
        }
    }
}
