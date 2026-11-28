namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Walks the catalog by a path of titles (an address typed or pasted into the address
    /// bar), one level at a time - never the whole catalog.</summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>
        /// Walks titles from the top level: each title is first a subfolder of the folder reached
        /// (exact, ordinal; the first in sibling order wins); failing that, a book filed directly in
        /// it, which ends the walk. Stops at the first title that matches neither. The hidden shelf
        /// is never matched; the orphan folder is matched by its title at the top level.
        /// </summary>
        public CatalogPathMatch ResolveCatalogPath(List<string> titles)
        {
            var match = new CatalogPathMatch();
            if (titles is null) return match;
            int? categoryId = null;
            for (int i = 0; i < titles.Count; i++)
            {
                var title = titles[i] ?? "";
                int? child = FindChildCategory(categoryId, title);
                if (child != null)
                {
                    categoryId = child;
                    match.CategoryId = child;
                    match.MatchedDepth = i + 1;
                    continue;
                }
                // The top level holds no books of its own (orphans sit in their own folder).
                if (categoryId != null)
                {
                    int? book = ReadBookIdByTitleInCategory(categoryId.Value, categoryId == OrphanCategoryId, title);
                    if (book != null)
                    {
                        match.BookId = book;
                        match.MatchedDepth = i + 1;
                    }
                }
                break;
            }
            return match;
        }

        private int? FindChildCategory(int? categoryId, string title)
        {
            if (categoryId == OrphanCategoryId) return null;
            var ids = ReadChildCategoryIdsByTitle(categoryId, title);
            if (categoryId == null)
            {
                var hidden = GetHiddenCategoryIds();
                foreach (var id in ids)
                    if (!hidden.Contains(id)) return id;
                if (string.Equals(title, OrphanFolderTitle, StringComparison.Ordinal)
                    && ReadHasOrphanBooks())
                    return OrphanCategoryId;
                return null;
            }
            return ids.Count > 0 ? ids[0] : null;
        }
    }
}
