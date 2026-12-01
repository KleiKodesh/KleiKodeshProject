using System.Collections.Generic;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The precedence order of EVERY book of the merged catalog - the main library's and each extra
    /// library's - as ONE number per book (global book ids). It is <see cref="SeforimDbBookTreeOrder"/>
    /// run over the merged folder tree (<see cref="SeforimDbCategoryGraph"/>): a folder a library
    /// shares with the main library (same full path) is one folder, its books main first then the
    /// library's, so a full-text search lists results in the order the catalog shows. The main
    /// library's books keep their relative order exactly.
    /// THINKING only: the rows come from the existing readers.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Global book id -> order (0-based) over the merged catalog; just the main library's order
        /// when no extra library is configured. A library that does not open is left out.</summary>
        public Dictionary<int, int> GetMergedBookTreeOrder()
        {
            var libraries = SeforimDbAdditionalLibraries.GetAll();
            var main = ReadBookTreeOrderInputs();
            if (libraries.Count == 0) return SeforimDbBookTreeOrder.Compute(main.Categories, main.Books);

            var graph = CategoryGraphFor(libraries);

            // The folders, parents before children, siblings in the merged tree's order.
            var categories = new List<SeforimDbBookTreeOrder.CategoryInput>();
            void Walk(int? parentId)
            {
                var children = graph.ChildFolders(parentId);
                if (children == null) return;
                foreach (var (id, title, _) in children)
                {
                    categories.Add(new SeforimDbBookTreeOrder.CategoryInput(id, parentId, title));
                    Walk(id);
                }
            }
            Walk(null);

            // The books: the main library's (their folders keep their ids in the merged tree), then each
            // library's, under the merged folder their own folder joined.
            var books = new List<SeforimDbBookTreeOrder.BookInput>(main.Books);
            foreach (var library in libraries)
            {
                if (graph.SkippedSlots.Contains(library.Slot)) continue;
                var reader = ReaderOfLibrary(library.Slot);
                if (reader == null) continue;
                foreach (var book in reader.ReadBookTreeOrderInputs().Books)
                {
                    int merged = graph.ChainIds(library.Slot, book.CategoryId) is { Count: > 0 } chain ? chain[chain.Count - 1] : 0;
                    books.Add(book with { Id = SeforimDbLibraryId.ToGlobalSmall(library.Slot, book.Id), CategoryId = merged });
                }
            }
            return SeforimDbBookTreeOrder.Compute(categories, books);
        }
    }
}
