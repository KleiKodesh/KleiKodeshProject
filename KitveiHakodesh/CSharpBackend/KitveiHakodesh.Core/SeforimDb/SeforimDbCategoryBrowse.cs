using System.Globalization;
using System.IO;
using System.Text;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Lazy catalog browsing: one folder at a time, thin (subfolders + book ids).
    /// Row details come per rendered row from GetBookSummaries.</summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>The id the catalog gives the synthetic folder of books whose category row is missing.</summary>
        public const int OrphanCategoryId = -999999;

        // Escapes keep this source ASCII.
        private const string OrphanFolderTitle = "\u05E1\u05E4\u05E8\u05D9\u05DD \u05E0\u05D5\u05E1\u05E4\u05D9\u05DD";

        /// <summary>One folder's contents. categoryId null = the top level (minus the hidden shelf,
        /// plus the orphan folder when some book has no category).</summary>
        public CategoryContents GetCategoryContents(int? categoryId)
        {
            if (categoryId == OrphanCategoryId)
                return new CategoryContents { BookIds = AllOrphanBookIds() };

            // Additional libraries configured: one merged tree. None: the primary library alone, as always.
            var libraries = LibrariesInUse();
            if (libraries.Count > 0) return GetMergedCategoryContents(categoryId, libraries);

            var (folders, bookIds) = ReadCategoryContents(categoryId, orphans: false);
            var contents = new CategoryContents();
            // The hidden shelf (SeforimDbHiddenShelf.cs) is a top-level folder; deeper folders can't be it.
            var hiddenCategories = categoryId == null ? GetHiddenCategoryIds() : null;
            foreach (var f in folders)
                if (hiddenCategories == null || !hiddenCategories.Contains(f.Id)) contents.Folders.Add(f);
            if (categoryId != null && GetHiddenCategoryIds().Contains(categoryId.Value))
                return new CategoryContents();
            if (categoryId == null)
            {
                // At the top level the book ids read are the orphans'.
                if (bookIds.Count > 0)
                    contents.Folders.Add(new CategoryFolderRow { Id = OrphanCategoryId, Title = OrphanFolderTitle, BookCount = bookIds.Count });
            }
            else contents.BookIds = bookIds;
            return contents;
        }

        /// <summary>The books with no category row: the primary library's, then each additional library's
        /// (global ids). The "more books" folder lists them all.</summary>
        private List<int> AllOrphanBookIds()
        {
            var ids = ReadCategoryContents(null, orphans: true).BookIds;
            foreach (var (slot, localId) in ReadOrphanBookIdsOfLibraries())
                ids.Add(SeforimDbLibraryId.ToGlobalSmall(slot, localId));
            return ids;
        }

        /// <summary>The merged folder tree of the main library and every extra library that opens (cached while the files stay).</summary>
        internal SeforimDbCategoryGraph MergedCategoryGraph() => CategoryGraphFor(LibrariesInUse());

        /// <summary>Whether a library file has Otzaria's personal-books folder at its top level. A file that is
        /// locked right now throws <see cref="SeforimDbUnreadableException"/> ("cannot tell": an index stamp
        /// must not change over it); one that does not open, or is not a library, answers false: it adds no folders.</summary>
        internal static bool HasPersonalBooksRoot(string libraryPath)
        {
            try
            {
                return ForAdditionalLibrary(libraryPath).ReadTopLevelCategories()
                    .Exists(c => SeforimDbCategoryGraph.IsPersonalBooksRoot(c.Title));
            }
            catch (Microsoft.Data.Sqlite.SqliteException e) when (e.SqliteErrorCode is 5 or 6)   // busy, locked
            {
                throw new SeforimDbUnreadableException(libraryPath);
            }
            catch (Microsoft.Data.Sqlite.SqliteException) { return false; }
        }

        private readonly object _categoryGraphLock = new();
        private string? _categoryGraphSignature;
        private SeforimDbCategoryGraph? _categoryGraph;

        /// <summary>One folder of the tree that merges the primary library with the additional ones
        /// (see <see cref="SeforimDbCategoryGraph"/>). Book ids come back global.</summary>
        private CategoryContents GetMergedCategoryContents(int? categoryId, IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
        {
            var graph = CategoryGraphFor(libraries);
            var children = graph.ChildFolders(categoryId);
            if (children == null) return new CategoryContents();

            var hidden = GetHiddenCategoryIds();
            if (categoryId != null && hidden.Contains(categoryId.Value)) return new CategoryContents();

            var contents = new CategoryContents();
            foreach (var (id, title, count, hasSubfolders) in children)
                if (categoryId != null || !hidden.Contains(id))
                    contents.Folders.Add(new CategoryFolderRow { Id = id, Title = title, BookCount = count, HasSubfolders = hasSubfolders });

            if (categoryId == null)
            {
                int orphans = AllOrphanBookIds().Count;
                if (orphans > 0)
                    contents.Folders.Add(new CategoryFolderRow { Id = OrphanCategoryId, Title = OrphanFolderTitle, BookCount = orphans });
                return contents;
            }

            foreach (var (slot, localId) in graph.SourcesOf(categoryId.Value) ?? System.Array.Empty<(int, int)>())
                foreach (int bookId in ReadCategoryBookIdsIn(slot, localId))
                    contents.BookIds.Add(SeforimDbLibraryId.ToGlobalSmall(slot, bookId));
            // "Hide duplicates" (SeforimDbLibraryBookFilter.cs): a library's copy of a book this folder already has.
            var hiddenBooks = GetLibraryHiddenBookIdsOrEmpty();
            if (hiddenBooks.Count > 0) contents.BookIds.RemoveAll(hiddenBooks.Contains);
            return contents;
        }

        /// <summary>The merged folder tree, rebuilt only when a library file or the list of libraries changes.</summary>
        private SeforimDbCategoryGraph CategoryGraphFor(IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
        {
            string signature = CategoryGraphSignature(libraries);
            lock (_categoryGraphLock)
            {
                if (_categoryGraph != null && _categoryGraphSignature == signature) return _categoryGraph;
                var graph = SeforimDbCategoryGraph.Build(ReadCategorySources());
                _categoryGraph = graph;
                _categoryGraphSignature = signature;
                return graph;
            }
        }

        private string CategoryGraphSignature(IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
        {
            var sb = new StringBuilder();
            AppendFileStamp(sb, 0, _databasePath);
            foreach (var library in libraries) AppendFileStamp(sb, library.Slot, library.Path);
            return sb.ToString();
        }

        private static void AppendFileStamp(StringBuilder sb, int slot, string? path)
        {
            sb.Append(slot.ToString(CultureInfo.InvariantCulture)).Append('|').Append(path).Append('|');
            var file = string.IsNullOrEmpty(path) ? null : new FileInfo(path);
            if (file is { Exists: true })
                sb.Append(file.Length.ToString(CultureInfo.InvariantCulture)).Append(':')
                  .Append(file.LastWriteTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture));
            sb.Append(';');
        }

        /// <summary>A category's ancestors and itself, root first; the orphan folder is its own chain.</summary>
        public List<CategoryChainStep> GetCategoryChain(int categoryId)
        {
            if (categoryId == OrphanCategoryId)
                return new List<CategoryChainStep> { new() { Id = OrphanCategoryId, Title = OrphanFolderTitle } };
            return MergedCategoryChain(categoryId) ?? ReadCategoryChain(categoryId);
        }

        /// <summary>The chain from the merged tree when additional libraries exist (a folder of a library
        /// is not in the primary tables), else null: the primary library answers.</summary>
        private List<CategoryChainStep>? MergedCategoryChain(int categoryId)
        {
            var libraries = LibrariesInUse();
            if (libraries.Count == 0) return null;
            var chain = CategoryGraphFor(libraries).ChainOf(categoryId);
            return chain?.ConvertAll(step => new CategoryChainStep { Id = step.Id, Title = step.Title });
        }

        /// <summary>Per id, its chain exactly as <see cref="GetCategoryChain"/> answers it, in one
        /// call; same order as the ids.</summary>
        public List<List<CategoryChainStep>> GetCategoryChains(IReadOnlyList<int> categoryIds)
        {
            if (LibrariesInUse().Count > 0)
            {
                var merged = new List<List<CategoryChainStep>>(categoryIds.Count);
                foreach (int id in categoryIds) merged.Add(GetCategoryChain(id));
                return merged;
            }

            var chains = new List<List<CategoryChainStep>>(categoryIds.Count);
            var real = new List<int>();
            foreach (int id in categoryIds) if (id != OrphanCategoryId) real.Add(id);
            var read = ReadCategoryChains(real);
            int next = 0;
            foreach (int id in categoryIds)
                chains.Add(id == OrphanCategoryId
                    ? new List<CategoryChainStep> { new() { Id = OrphanCategoryId, Title = OrphanFolderTitle } }
                    : read[next++]);
            return chains;
        }
    }
}
