namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The nested catalog tree in one command (the Otzaria add-in API's library.getTree returns a
    /// whole tree by definition): the whole library or the subtree at a '/'-joined title path,
    /// folders and optionally their books. Built per call from plain rows, nothing cached.
    ///
    /// The same tree the catalog shows: folders in load order (level, then sibling order, so a
    /// negative orderIndex sorts after its siblings), a folder whose parent row is missing at the
    /// top, the hidden shelf (SeforimDbHiddenShelf.cs) left out with everything under it, books in
    /// book order per folder, and books without a category row in the synthetic last top-level
    /// folder (OrphanCategoryId / OrphanFolderTitle, see SeforimDbCategoryBrowse.cs).
    /// THINKING only (Core/CLAUDE.md 5a): the SQL is in SeforimDbSqlStrings.cs, the calls in
    /// SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private sealed class CatalogTreeFolder
        {
            public int Id;
            public string Title = "";
            public readonly List<CatalogTreeFolder> Children = new();
            public readonly List<CatalogTreeBook> Books = new();
        }

        /// <summary>
        /// The tree at <paramref name="path"/> (null or "" = the whole library, whose root has
        /// title "" and path ""). A path names a folder by its titles joined with '/', the first
        /// match in catalog order when two folders share a path. Null when no folder has it.
        /// Books are filled only when <paramref name="includeBooks"/>.
        /// </summary>
        public CatalogTreeNode? GetCatalogTree(string? path, bool includeBooks)
        {
            var rows = ReadCatalogTreeCategories();
            var byId = new Dictionary<int, CatalogTreeFolder>(rows.Count);
            foreach (var (id, _, title) in rows) byId[id] = new CatalogTreeFolder { Id = id, Title = title };

            var topLevel = new List<CatalogTreeFolder>();
            foreach (var (id, parentId, _) in rows)
            {
                var folder = byId[id];
                if (parentId is int p && byId.TryGetValue(p, out var parent)) parent.Children.Add(folder);
                else topLevel.Add(folder);
            }

            var hidden = GetHiddenCategoryIds();
            topLevel.RemoveAll(f => hidden.Contains(f.Id));
            if (ReadHasOrphanBooks())
                topLevel.Add(new CatalogTreeFolder { Id = OrphanCategoryId, Title = OrphanFolderTitle });

            CatalogTreeFolder target;
            string targetPath;
            if (string.IsNullOrEmpty(path))
            {
                target = new CatalogTreeFolder { Id = int.MinValue, Title = "" };
                target.Children.AddRange(topLevel);
                targetPath = "";
            }
            else
            {
                var found = FindCatalogTreeFolder(topLevel, "", path);
                if (found is null) return null;
                (target, targetPath) = found.Value;
            }

            if (includeBooks) FillCatalogTreeBooks(target);
            return ToCatalogTreeNode(target, targetPath);
        }

        /// <summary>Depth-first, parent before children: the first folder whose joined path equals wanted.</summary>
        private static (CatalogTreeFolder Folder, string Path)? FindCatalogTreeFolder(
            List<CatalogTreeFolder> folders, string parentPath, string wanted)
        {
            foreach (var folder in folders)
            {
                string folderPath = parentPath.Length == 0 ? folder.Title : parentPath + "/" + folder.Title;
                if (string.Equals(folderPath, wanted, StringComparison.Ordinal)) return (folder, folderPath);
                var found = FindCatalogTreeFolder(folder.Children, folderPath, wanted);
                if (found is not null) return found;
            }
            return null;
        }

        /// <summary>Reads the books of every folder in the subtree and files each in its folder.</summary>
        private void FillCatalogTreeBooks(CatalogTreeFolder subtreeRoot)
        {
            var folders = new Dictionary<int, CatalogTreeFolder>();
            var stack = new Stack<CatalogTreeFolder>();
            stack.Push(subtreeRoot);
            while (stack.Count > 0)
            {
                var folder = stack.Pop();
                folders[folder.Id] = folder;
                foreach (var child in folder.Children) stack.Push(child);
            }
            folders.Remove(int.MinValue);   // the whole-library root holds no books of its own

            var realIds = folders.Keys.Where(id => id != OrphanCategoryId).ToList();
            foreach (var (id, categoryId, title, authors) in ReadCatalogTreeBooks(realIds))
                if (folders.TryGetValue(categoryId, out var folder)) folder.Books.Add(ToCatalogTreeBook(id, title, authors));

            if (folders.TryGetValue(OrphanCategoryId, out var orphans))
                foreach (var (id, _, title, authors) in ReadCatalogTreeOrphanBooks())
                    orphans.Books.Add(ToCatalogTreeBook(id, title, authors));
        }

        private static CatalogTreeBook ToCatalogTreeBook(int id, string title, string authors) => new()
        {
            Id = id,
            BookId = title,
            Title = title,
            Type = "text",
            Author = authors.Length == 0 ? null : authors,
        };

        private static CatalogTreeNode ToCatalogTreeNode(CatalogTreeFolder folder, string path)
        {
            var node = new CatalogTreeNode { Title = folder.Title, Path = path, Books = folder.Books };
            foreach (var child in folder.Children)
                node.Categories.Add(ToCatalogTreeNode(child, path.Length == 0 ? child.Title : path + "/" + child.Title));
            return node;
        }
    }
}
