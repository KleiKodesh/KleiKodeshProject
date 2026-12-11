using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The catalogue's per-book commentary verdict, cached. THINKING only - the rows come from
    /// the readers in SeforimDbQueries.cs. Dropped when the database FILE changes (another app
    /// may replace or update it in place; Open() then calls ClearCatalogCache through
    /// ForgetShapeIfFileChanged in SeforimDbConnection.cs) and on idle memory release.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly object _catalogCacheLock = new();
        private readonly Dictionary<int, int[]> _catalogCommentaryBookIdsByBook = new();

        /// <summary>Idle memory release (and a changed library file): drops the cached commentary
        /// verdicts and the hidden shelf. Thread-safe.</summary>
        public void ClearCatalogCache()
        {
            lock (_catalogCacheLock)
            {
                _catalogCommentaryBookIdsByBook.Clear();
            }
            ForgetHiddenShelf();
            ForgetExternalLinkCaches();
            ForgetBookTocViews();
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
