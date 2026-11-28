namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// THE one rule of the hidden shelf: the top-level category that holds the collection's own
    /// about/credits material, not seforim. Neither the folder nor any book under it is ever shown:
    /// not in browsing, catalog/title search, full-text search or any book list.
    /// Recognised by the first word of a TOP-LEVEL category title. The ids are a small set, cached
    /// per open library: dropped with the catalog cache (ClearCatalogCache, which also runs when
    /// the library file changes in place) and re-checked against the file stamp on every read.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        // Escapes keep this source ASCII.
        private const string HiddenRootFirstWord = "אודות";

        private HashSet<int>? _hiddenCategoryIds;
        private HashSet<int>? _hiddenBookIds;
        private long _hiddenShelfGeneration;   // bumped by ForgetHiddenShelf; a read started before a bump is not stored
        private readonly object _hiddenShelfLock = new();

        /// <summary>True when a top-level category title names the hidden shelf.</summary>
        public static bool IsHiddenRootTitle(string? title) =>
            !string.IsNullOrEmpty(title)
            && string.Equals(title.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault(),
                             HiddenRootFirstWord, StringComparison.Ordinal);

        /// <summary>Ids of the hidden top-level categories (usually one, often none). Throws
        /// like any read when the library is missing or busy; nothing is cached then.</summary>
        public IReadOnlySet<int> GetHiddenCategoryIds()
        {
            ForgetIfLibraryFileChanged();
            long generation;
            lock (_hiddenShelfLock)
            {
                if (_hiddenCategoryIds is { } cached) return cached;
                generation = _hiddenShelfGeneration;
            }
            var ids = new HashSet<int>();
            foreach (var (id, title) in ReadTopLevelCategories())
                if (IsHiddenRootTitle(title)) ids.Add(id);
            lock (_hiddenShelfLock)
                if (generation == _hiddenShelfGeneration) _hiddenCategoryIds ??= ids;
            return ids;
        }

        /// <summary>Ids of every book under the hidden shelf (a small set).</summary>
        public IReadOnlySet<int> GetHiddenBookIds()
        {
            ForgetIfLibraryFileChanged();
            long generation;
            lock (_hiddenShelfLock)
            {
                if (_hiddenBookIds is { } cached) return cached;
                generation = _hiddenShelfGeneration;
            }
            var categories = GetHiddenCategoryIds();
            var ids = categories.Count == 0
                ? new HashSet<int>()
                : new HashSet<int>(ReadBookIdsUnderCategories(categories.ToList()));
            lock (_hiddenShelfLock)
                if (generation == _hiddenShelfGeneration) _hiddenBookIds ??= ids;
            return ids;
        }

        /// <summary>For a search: the hidden categories, or an empty set when they cannot be read
        /// right now (no library, file busy) - a search never fails over this; nothing is cached.</summary>
        public IReadOnlySet<int> GetHiddenCategoryIdsOrEmpty()
        {
            try { return GetHiddenCategoryIds(); }
            catch (Exception) { return EmptyIds; }
        }

        /// <summary>For a search: the hidden books, or an empty set (see GetHiddenCategoryIdsOrEmpty).</summary>
        public IReadOnlySet<int> GetHiddenBookIdsOrEmpty()
        {
            try { return GetHiddenBookIds(); }
            catch (Exception) { return EmptyIds; }
        }

        private static readonly IReadOnlySet<int> EmptyIds = new HashSet<int>();

        public bool IsHiddenBook(int bookId) => GetHiddenBookIds().Contains(bookId);

        /// <summary>The given ids minus hidden books, order kept.</summary>
        public List<int> WithoutHiddenBooks(IEnumerable<int> bookIds)
        {
            var hidden = GetHiddenBookIds();
            return hidden.Count == 0 ? bookIds.ToList() : bookIds.Where(id => !hidden.Contains(id)).ToList();
        }

        private void ForgetHiddenShelf()
        {
            lock (_hiddenShelfLock)
            {
                _hiddenCategoryIds = null;
                _hiddenBookIds = null;
                _hiddenShelfGeneration++;
            }
        }
    }
}
