using System;
using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Cross references of the books of an EXTRA library. Such a library has no <c>link</c> table;
    /// its cross references sit in <c>external_link</c>: per source line (local book id + line index)
    /// a target named by TITLE and line index, in the main library (<c>targetSource = 'official'</c>)
    /// or in the same library (any other source), with one of four connection types.
    ///
    /// The commentary panel reads the <c>external_link</c> counts and windows in SQL
    /// (SeforimDbCommentaryWindow.cs). This file only resolves target titles to books (exact title,
    /// then the catalog's folded spelling when that names ONE book), reads target line ids by index
    /// from the target book's own file, and lifts ids and book facts into the global id space.
    ///
    /// Types: SOURCE -> SOURCE (the text the line is based on), REFERENCE -> REFERENCE, COMMENTARY ->
    /// COMMENTARY, FOOTNOTES -> COMMENTARY (the footnotes are lines of a notes book of the library;
    /// shown under that book in the commentary section, checked by default like a commentary).
    ///
    /// Nothing is read until a library book is opened: the title index of a file (ids and titles of
    /// its books, a few thousand rows) is read on the first link request that needs it, and a book's
    /// link types on its first open; both are kept per file and dropped with the catalog cache.
    /// THINKING only (Core/CLAUDE.md 5a): no SQL, no connection.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary><c>external_link.targetSource</c> of a target in the MAIN library.</summary>
        internal const string ExternalTargetInMainLibrary = "official";

        private readonly object _externalLinkCacheLock = new();
        private BookTitleIndex? _bookTitleIndex;
        private readonly Dictionary<int, string[]> _externalLinkTypesByBook = new();

        /// <summary>This file's books by title: exact titles (the lowest id of a repeated title) and
        /// folded titles that name exactly one book.</summary>
        private sealed record BookTitleIndex(Dictionary<string, int> Exact, Dictionary<string, int> FoldedUnique);

        /// <summary>How a target title was resolved (the CI rig reports the rate).</summary>
        internal enum ExternalTitleMatch { None, Exact, Folded }

        /// <summary>The panel's canonical type of an external link type; null for one it does not show.</summary>
        internal static string? CanonicalExternalConnectionType(string type) => type.ToUpperInvariant() switch
        {
            "SOURCE" => "SOURCE",
            "REFERENCE" => "REFERENCE",
            "COMMENTARY" => "COMMENTARY",
            "FOOTNOTES" => "COMMENTARY",
            "TARGUM" => "TARGUM",
            "OTHER" => "OTHER",
            _ => null,
        };

        /// <summary>
        /// The global book id a link of library <paramref name="slot"/> targets, and how its title
        /// matched: a target in the main library (<see cref="ExternalTargetInMainLibrary"/>) is looked up
        /// there, any other in the same library. 0 when the title names no book (or, folded, several).
        /// </summary>
        internal (int BookId, ExternalTitleMatch Match) ResolveExternalTargetBook(int slot, string targetSource, string title)
        {
            bool inMain = string.Equals(targetSource, ExternalTargetInMainLibrary, StringComparison.Ordinal);
            var owner = inMain ? this : ReaderOfLibrary(slot);
            if (owner == null) return (0, ExternalTitleMatch.None);
            var (local, match) = owner.FindBookByTitle(title);
            if (local == 0) return (0, ExternalTitleMatch.None);
            return (inMain ? local : SeforimDbLibraryId.ToGlobalSmall(slot, local), match);
        }

        /// <summary>This file's book of <paramref name="title"/>: the exact title, else the folded title
        /// when it names one book only.</summary>
        private (int BookId, ExternalTitleMatch Match) FindBookByTitle(string title)
        {
            var index = BookTitles();
            if (index.Exact.TryGetValue(title.Trim(), out int exact)) return (exact, ExternalTitleMatch.Exact);
            if (index.FoldedUnique.TryGetValue(FoldTitle(title), out int folded) && folded > 0) return (folded, ExternalTitleMatch.Folded);
            return (0, ExternalTitleMatch.None);
        }

        private BookTitleIndex BookTitles()
        {
            lock (_externalLinkCacheLock)
                if (_bookTitleIndex is { } known) return known;
            var exact = new Dictionary<string, int>(StringComparer.Ordinal);
            var folded = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var (id, title) in ReadAllBookTitles())   // by id: a repeated title keeps its lowest id
            {
                exact.TryAdd(title.Trim(), id);
                string key = FoldTitle(title);
                if (key.Length == 0) continue;
                // A folded spelling shared by two books names neither (marked 0).
                if (folded.TryGetValue(key, out int other)) { if (other != id) folded[key] = 0; }
                else folded[key] = id;
            }
            var index = new BookTitleIndex(exact, folded);
            lock (_externalLinkCacheLock) _bookTitleIndex ??= index;
            return index;
        }

        /// <summary>line index -> global line id of some lines of a book of any library.</summary>
        private Dictionary<int, long> LineIdsByIndexesAcrossLibraries(int globalBookId, List<int> lineIndexes)
        {
            var (slot, local) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            var owner = slot == 0 ? this : ReaderOfLibrary(slot);
            if (owner == null) return new Dictionary<int, long>();
            var ids = owner.ReadLineIdsByIndexes(local, lineIndexes);
            if (slot == 0) return ids;
            var lifted = new Dictionary<int, long>(ids.Count);
            foreach (var (index, id) in ids) lifted[index] = SeforimDbLibraryId.ToGlobalLarge(slot, id);
            return lifted;
        }

        /// <summary>Each book's authors (', '-joined), books of any library, by global id; a book
        /// without authors is absent.</summary>
        private Dictionary<int, string> BookAuthorsAcrossLibraries(List<int> globalBookIds)
        {
            var all = new Dictionary<int, string>();
            foreach (var group in globalBookIds.GroupBy(id => SeforimDbLibraryId.ResolveSmall(id).Slot))
            {
                int slot = group.Key;
                var owner = slot == 0 ? this : ReaderOfLibrary(slot);
                if (owner == null) continue;
                var locals = group.Select(id => SeforimDbLibraryId.ResolveSmall(id).LocalId).ToList();
                foreach (var (local, names) in owner.ReadBookAuthorsOf(locals))
                    if (names.Length > 0) all[slot == 0 ? local : SeforimDbLibraryId.ToGlobalSmall(slot, local)] = names;
            }
            return all;
        }

        /// <summary>Title, folder chain and tree order of books of any library, in the global id space
        /// (an extra library's folder ids lifted too, so they never meet the main library's; its folder
        /// chain is the merged tree's). An extra library's books have no stored tree order: they sort
        /// after the main library's.</summary>
        private BookFactsData BookFactsAcrossLibraries(List<int> globalBookIds)
        {
            var all = new BookFactsData();
            foreach (var group in globalBookIds.GroupBy(id => SeforimDbLibraryId.ResolveSmall(id).Slot))
            {
                int slot = group.Key;
                var locals = group.Select(id => SeforimDbLibraryId.ResolveSmall(id).LocalId).ToList();
                if (slot == 0)
                {
                    bool withTreeOrders = EnsureBookTreeOrder();
                    using var db = OpenReadSession();
                    var main = db.ReadBookFactsData(locals, withTreeOrders);
                    foreach (var (id, book) in main.Books) all.Books[id] = book;
                    foreach (var (id, chain) in main.CategoryChains) all.CategoryChains[id] = chain;
                    foreach (var (id, order) in main.TreeOrders) all.TreeOrders[id] = order;
                    continue;
                }
                var reader = ReaderOfLibrary(slot);
                if (reader == null) continue;
                // The folders are those of the MERGED catalog tree (a library file need not have
                // category_closure), leaf first like the main library's chains.
                var graph = CategoryGraphFor(SeforimDbAdditionalLibraries.GetAll());
                foreach (var (local, title, categoryId) in reader.ReadBookTitlesAndCategories(locals))
                {
                    int? globalCategory = categoryId is int category ? SeforimDbLibraryId.ToGlobalSmall(slot, category) : null;
                    all.Books[SeforimDbLibraryId.ToGlobalSmall(slot, local)] = (title, globalCategory);
                    if (globalCategory is int lifted && !all.CategoryChains.ContainsKey(lifted)
                        && graph.PathTitles(slot, categoryId!.Value) is { } rootFirst)
                        all.CategoryChains[lifted] = Enumerable.Reverse(rootFirst).ToList();
                }
            }
            return all;
        }

        /// <summary>
        /// The "has links" flags of a book of an extra library (its <c>book</c> table has no such
        /// columns), from the types of its external links: SOURCE -> source, REFERENCE -> reference,
        /// COMMENTARY and FOOTNOTES -> commentary. Read once per book (an index range read) and kept.
        /// </summary>
        private void SetExternalLinkFlags(BookInfo book, int localBookId)
        {
            if (!CurrentSchema().HasExternalLinkTable) return;
            string[]? types;
            lock (_externalLinkCacheLock) _externalLinkTypesByBook.TryGetValue(localBookId, out types);
            if (types == null)
            {
                types = ReadExternalLinkTypesOfBook(localBookId).ToArray();
                lock (_externalLinkCacheLock) _externalLinkTypesByBook[localBookId] = types;
            }
            foreach (string type in types)
                switch (CanonicalExternalConnectionType(type))
                {
                    case "SOURCE": book.HasSourceConnection = 1; break;
                    case "REFERENCE": book.HasReferenceConnection = 1; break;
                    case "COMMENTARY": book.HasCommentaryConnection = 1; break;
                    case "TARGUM": book.HasTargumConnection = 1; break;
                    case "OTHER": book.HasOtherConnection = 1; break;
                }
        }

        /// <summary>Drops the title index and the per-book link types (a changed file, idle release).</summary>
        private void ForgetExternalLinkCaches()
        {
            lock (_externalLinkCacheLock)
            {
                _bookTitleIndex = null;
                _externalLinkTypesByBook.Clear();
            }
        }

        /// <summary>
        /// The text of lines of any library (the commentary panel's rows): the main library's as
        /// <see cref="GetLineContents"/> reads them, an extra library's from its own file with their ids
        /// lifted. A line of a library that is not configured is absent.
        /// </summary>
        public List<LineContentRow> GetLineContentsAcrossLibraries(List<long> lineIds)
        {
            const long firstLibraryLine = 1L << SeforimDbLibraryId.LargeIdShift;
            lineIds ??= new List<long>();
            var result = GetLineContents(lineIds.FindAll(id => id < firstLibraryLine));
            foreach (var group in lineIds.FindAll(id => id >= firstLibraryLine && !SeforimDbNoteIds.IsVirtual(id))
                         .Distinct().GroupBy(id => SeforimDbLibraryId.ResolveLarge(id).Slot))
            {
                var reader = ReaderOfLibrary(group.Key);
                if (reader == null) continue;
                foreach (var row in reader.GetLineContents(group.Select(id => SeforimDbLibraryId.ResolveLarge(id).LocalId).ToList()))
                {
                    row.Id = SeforimDbLibraryId.ToGlobalLarge(group.Key, row.Id);
                    result.Add(row);
                }
            }
            return result;
        }
    }
}
