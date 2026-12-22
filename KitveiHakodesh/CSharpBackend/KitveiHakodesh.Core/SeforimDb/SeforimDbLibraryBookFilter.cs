using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The books of added libraries the user chose not to see (issue #439), as global ids:
    /// - every book of a library that is switched OFF in settings;
    /// - with "hide duplicates" on for a library, each of its books that lands in the same folder of the
    ///   merged tree as a main-library book with exactly the same title.
    /// The search indexes keep these books (switching never rebuilds an index); every search drops them at
    /// query time, beside the hidden shelf. The tree leaves out switched-off libraries itself (they are not
    /// in <see cref="SeforimDbAdditionalLibraries.GetAll"/>) and the duplicates through this set.
    /// Built from small metadata (each file's id, title and category per book, no text), kept until a
    /// library file, the list of libraries or one of the two options changes.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly object _libraryBookFilterLock = new();
        private string? _libraryBookFilterSignature;
        private HashSet<int>? _libraryHiddenBookIds;

        /// <summary>Global ids of the added-library books that are hidden. Empty when no option is on.</summary>
        public IReadOnlySet<int> GetLibraryHiddenBookIds()
        {
            var all = SeforimDbAdditionalLibraries.GetAllIncludingDisabled();
            bool any = false;
            foreach (var library in all)
                if (SeforimDbAdditionalLibraries.GetDisabled(library.Slot) || SeforimDbAdditionalLibraries.GetHideDuplicates(library.Slot)) { any = true; break; }
            if (!any) return EmptyIdSet;

            string signature = LibraryBookFilterSignature(all);
            lock (_libraryBookFilterLock)
                if (_libraryHiddenBookIds != null && _libraryBookFilterSignature == signature) return _libraryHiddenBookIds;

            var hidden = new HashSet<int>();
            foreach (var library in all)
            {
                if (!SeforimDbAdditionalLibraries.GetDisabled(library.Slot) || !File.Exists(library.Path)) continue;
                foreach (var book in ForAdditionalLibrary(library.Path).ReadAllBookTitlesAndCategories())
                    hidden.Add(SeforimDbLibraryId.ToGlobalSmall(library.Slot, book.Id));
            }
            AddDuplicateBookIds(hidden);

            lock (_libraryBookFilterLock)
            {
                _libraryHiddenBookIds = hidden;
                _libraryBookFilterSignature = signature;
            }
            return hidden;
        }

        /// <summary>For a search: the hidden library books, or an empty set when they cannot be read right now
        /// (a search never fails over this filter).</summary>
        public IReadOnlySet<int> GetLibraryHiddenBookIdsOrEmpty()
        {
            try { return GetLibraryHiddenBookIds(); }
            catch (Exception) { return EmptyIdSet; }
        }

        /// <summary>For a search: the hidden shelf's books and the hidden library books together.</summary>
        public IReadOnlySet<int> GetSearchHiddenBookIdsOrEmpty()
        {
            var shelf = GetHiddenBookIdsOrEmpty();
            var library = GetLibraryHiddenBookIdsOrEmpty();
            if (library.Count == 0) return shelf;
            if (shelf.Count == 0) return library;
            var both = new HashSet<int>(shelf);
            both.UnionWith(library);
            return both;
        }

        private static readonly IReadOnlySet<int> EmptyIdSet = new HashSet<int>();

        /// <summary>Adds the books of switched-on libraries with "hide duplicates" whose merged folder already
        /// holds a main-library book of the very same title (ordinal, outer spaces ignored).</summary>
        private void AddDuplicateBookIds(HashSet<int> hidden)
        {
            var libraries = SeforimDbAdditionalLibraries.GetAll();
            var withOption = libraries.Where(l => SeforimDbAdditionalLibraries.GetHideDuplicates(l.Slot) && File.Exists(l.Path)).ToList();
            if (withOption.Count == 0) return;

            var graph = MergedCategoryGraph();
            var mainBooks = new HashSet<(int Folder, string Title)>();
            foreach (var book in ReadAllBookTitlesAndCategories())
                if (book.CategoryId is int category && graph.FolderIdOf(0, category) is int folder)
                    mainBooks.Add((folder, book.Title.Trim()));
            if (mainBooks.Count == 0) return;

            foreach (var library in withOption)
                foreach (var book in ForAdditionalLibrary(library.Path).ReadAllBookTitlesAndCategories())
                    if (book.CategoryId is int category && graph.FolderIdOf(library.Slot, category) is int folder
                        && mainBooks.Contains((folder, book.Title.Trim())))
                        hidden.Add(SeforimDbLibraryId.ToGlobalSmall(library.Slot, book.Id));
        }

        /// <summary>The files (main and every library) and both options of every library: any change rebuilds the set.</summary>
        private string LibraryBookFilterSignature(IReadOnlyList<SeforimDbAdditionalLibrary> all)
        {
            var sb = new StringBuilder();
            AppendFileStamp(sb, 0, _databasePath);
            foreach (var library in all)
            {
                AppendFileStamp(sb, library.Slot, library.Path);
                sb.Append(SeforimDbAdditionalLibraries.GetDisabled(library.Slot) ? 'D' : '-')
                  .Append(SeforimDbAdditionalLibraries.GetHideDuplicates(library.Slot) ? 'H' : '-').Append(';');
            }
            return sb.ToString();
        }
    }
}
