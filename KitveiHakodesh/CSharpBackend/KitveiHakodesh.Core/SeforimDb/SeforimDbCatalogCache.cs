using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The catalog caches: every category and book row, and the catalogue's per-book commentary
    /// verdict. THINKING only - the rows come from the readers in SeforimDbQueries.cs.
    ///
    /// The catalog (categories + books) is static while the database FILE is unchanged - we
    /// never write it, but another app may replace or update it in place; Open() then drops this
    /// cache (ForgetShapeIfFileChanged in SeforimDbConnection.cs). Both reads are also the
    /// heaviest catalog cost (getAllBooks is a 3-table GROUP BY + group_concat over every book,
    /// ~70-90ms), so they are served from memory after the first load.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private List<CategoryRow>? _categoriesCache;
        private List<BookRow>? _booksCache;
        private readonly object _catalogCacheLock = new();
        private readonly Dictionary<int, int[]> _catalogCommentaryBookIdsByBook = new();

        /// <summary>
        /// Idle memory release: drops the cached catalog (every book + category row). The next
        /// <see cref="GetAllBooks"/>/<see cref="GetAllCategories"/> reloads it from the database
        /// once. Thread-safe: callers already holding a list keep using it unchanged; a load
        /// racing this simply re-caches correct data.
        /// </summary>
        public void ClearCatalogCache()
        {
            lock (_catalogCacheLock)
            {
                _categoriesCache = null;
                _booksCache = null;
                _catalogCommentaryBookIdsByBook.Clear();
            }
            ForgetHiddenShelf();
        }

        public List<CategoryRow> GetAllCategories()
        {
            lock (_catalogCacheLock)
                if (_categoriesCache is { } cached) return cached;

            var list = ReadAllCategories();
            if (list.Count > 0)
                lock (_catalogCacheLock) _categoriesCache ??= list;
            return list;
        }

        public List<BookRow> GetAllBooks()
        {
            lock (_catalogCacheLock)
                if (_booksCache is { } cached) return cached;

            var list = ReadAllBooks();

            // The precedence every consumer ranks by, computed ONCE here (not in the frontend,
            // not per index) and shipped on the row; rows go out in that order.
            var (categories, books) = ReadBookTreeOrderInputs();
            var treeOrder = SeforimDbBookTreeOrder.Compute(categories, books);
            foreach (var row in list)
                row.TreeOrder = treeOrder.TryGetValue(row.Id, out int o) ? o : int.MaxValue;
            list = list.OrderBy(b => b.TreeOrder).ToList();
            AttachBookProtection(list);

            if (list.Count > 0)
                lock (_catalogCacheLock) _booksCache ??= list;
            return list;
        }

        /// <summary>The catalogue's commentary verdict for <paramref name="bookId"/> when it was
        /// already read: a per-book constant of the catalogue, so it is read once per book and kept
        /// until the catalogue cache is cleared (ClearCatalogCache), not once per line. Null = not yet read.</summary>
        private int[]? CachedCatalogCommentaryBookIds(int bookId)
        {
            lock (_catalogCacheLock)
                return _catalogCommentaryBookIdsByBook.TryGetValue(bookId, out var cached) ? cached : null;
        }

        private void RememberCatalogCommentaryBookIds(int bookId, int[] ids)
        {
            lock (_catalogCacheLock) _catalogCommentaryBookIdsByBook[bookId] = ids;
        }
    }
}
