using System;
using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Sends a request about a book of an additional library to that library's own file. A global
    /// book id says which library owns it (<see cref="SeforimDbLibraryId.ResolveSmall"/>); the request
    /// goes to a reader of that one file (<see cref="ForAdditionalLibrary"/>), so the file is read with
    /// its own schema probe and compression dictionary and every query works unchanged. What comes back
    /// holds the library's LOCAL ids, which are lifted into the global id space here.
    /// THINKING only (Core/CLAUDE.md 5a): no SQL, no connection.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly object _libraryReadersLock = new();
        private readonly Dictionary<int, (string Path, SeforimDbQueries Reader)> _libraryReaders = new();

        /// <summary>The reader of the library in <paramref name="slot"/>, or null when the user no longer has it configured.</summary>
        private SeforimDbQueries? ReaderOfLibrary(int slot)
        {
            var library = LibrariesInUse().FirstOrDefault(l => l.Slot == slot);
            if (library == null) return null;
            lock (_libraryReadersLock)
            {
                if (_libraryReaders.TryGetValue(slot, out var known) &&
                    string.Equals(known.Path, library.Path, StringComparison.OrdinalIgnoreCase))
                    return known.Reader;
                var reader = ForAdditionalLibrary(library.Path);
                _libraryReaders[slot] = (library.Path, reader);
                return reader;
            }
        }

        private BookInfo? GetBookByIdOfAdditionalLibrary(int globalBookId)
        {
            var (slot, localId) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            var reader = ReaderOfLibrary(slot);
            var book = reader?.GetBookById(localId);
            if (reader == null || book == null) return book;
            reader.SetExternalLinkFlags(book, localId);
            book.SourceFilePath = reader.SourceFileOf(book, localId);

            // The path shown is the one in the merged catalog tree, root first.
            var category = reader.ReadBookTitlesAndCategories(new List<int> { localId });
            if (category.Count > 0 && category[0].CategoryId is int categoryId &&
                CategoryGraphFor(LibrariesInUse()).PathTitles(slot, categoryId) is { } path)
                book.CategoryPath = path;
            return book;
        }

        /// <summary>The book's main TOC from its library, its ids lifted into the global id space. No
        /// Seifim merge and no alt structures: the library file need not have those tables.</summary>
        private List<TocEntryRow> GetAllTocEntriesOfAdditionalLibrary(int globalBookId)
        {
            var (slot, localId) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            var reader = ReaderOfLibrary(slot);
            if (reader == null) return new List<TocEntryRow>();
            var entries = reader.ReadMainTocEntries(localId);
            foreach (var entry in entries)
            {
                entry.Id = SeforimDbLibraryId.ToGlobalLarge(slot, entry.Id);
                if (entry.ParentId is long parent) entry.ParentId = SeforimDbLibraryId.ToGlobalLarge(slot, parent);
                if (entry.LineId is long line) entry.LineId = SeforimDbLibraryId.ToGlobalLarge(slot, line);
            }
            return entries;
        }

        /// <summary>Stretch weights of an additional library's book; null when the library is gone or has no charCount.</summary>
        private long[]? GetLineCharSumsOfAdditionalLibrary(int globalBookId, int[] fromIndexes, int[] toIndexes)
        {
            var (slot, localId) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            return ReaderOfLibrary(slot)?.GetLineCharSums(localId, fromIndexes, toIndexes);
        }

        private List<LineRow> GetLinesPagedOfAdditionalLibrary(int globalBookId, int limit, int fromLineIndex, int versionId)
        {
            var (slot, localId) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            var reader = ReaderOfLibrary(slot);
            if (reader == null) return new List<LineRow>();
            var lines = reader.GetLinesPaged(localId, limit, fromLineIndex, versionId);
            foreach (var line in lines) line.Id = SeforimDbLibraryId.ToGlobalLarge(slot, line.Id);
            return lines;
        }

        /// <summary>
        /// The category chain of each given book of an additional library (global book ids): the ids of
        /// its folder in the MERGED tree and every folder above it, root first (empty when the book has
        /// no category). A book whose library is not configured, or that its file lacks, is absent.
        /// </summary>
        private Dictionary<int, List<int>> ReadBookCategoryChainsOfAdditionalLibraries(List<int> globalBookIds)
        {
            var chains = new Dictionary<int, List<int>>();
            var libraries = LibrariesInUse();
            if (libraries.Count == 0) return chains;
            var graph = CategoryGraphFor(libraries);
            foreach (var group in globalBookIds.Distinct().GroupBy(id => SeforimDbLibraryId.ResolveSmall(id).Slot))
            {
                int slot = group.Key;
                var reader = slot == 0 ? null : ReaderOfLibrary(slot);
                if (reader == null) continue;
                var locals = group.Select(id => SeforimDbLibraryId.ResolveSmall(id).LocalId).ToList();
                foreach (var (localId, _, categoryId) in reader.ReadBookTitlesAndCategories(locals))
                    chains[SeforimDbLibraryId.ToGlobalSmall(slot, localId)] =
                        categoryId is int category && graph.ChainIds(slot, category) is { } chain ? chain : new List<int>();
            }
            return chains;
        }

        /// <summary>
        /// The TOC path of each line (search result rows): the primary library's lines as
        /// <see cref="GetTocPathsForLines"/> answers them, an additional library's lines from that
        /// library's file with their line, book and TOC entry ids lifted into the global id space.
        /// A line of a library that is not configured, and a footnote line, has no path.
        /// </summary>
        public TocPathsForLinesResult GetTocPathsForLinesAcrossLibraries(List<long> lineIds)
        {
            const long firstLibraryLine = 1L << SeforimDbLibraryId.LargeIdShift;
            var result = GetTocPathsForLines(lineIds.FindAll(id => id < firstLibraryLine));
            var ofLibraries = lineIds.FindAll(id => id >= firstLibraryLine && !SeforimDbNoteIds.IsVirtual(id));
            if (ofLibraries.Count == 0) return result;
            foreach (var group in ofLibraries.Distinct().GroupBy(id => SeforimDbLibraryId.ResolveLarge(id).Slot))
            {
                int slot = group.Key;
                var reader = ReaderOfLibrary(slot);
                if (reader == null) continue;
                var part = reader.GetTocPathsForLines(group.Select(id => SeforimDbLibraryId.ResolveLarge(id).LocalId).ToList());
                foreach (var line in part.Lines)
                {
                    line.LineId = SeforimDbLibraryId.ToGlobalLarge(slot, line.LineId);
                    line.BookId = SeforimDbLibraryId.ToGlobalSmall(slot, line.BookId);
                    line.TocEntryId = SeforimDbLibraryId.ToGlobalLarge(slot, line.TocEntryId);
                    result.Lines.Add(line);
                }
                foreach (var path in part.Paths)
                {
                    path.TocEntryId = SeforimDbLibraryId.ToGlobalLarge(slot, path.TocEntryId);
                    result.Paths.Add(path);
                }
            }
            return result;
        }

        /// <summary>
        /// Book and lineIndex of each line (search result click): the primary library's lines as
        /// <see cref="GetLinePositions"/> answers them, an additional library's lines from that
        /// library's file with line and book ids lifted into the global id space. A footnote line and a
        /// line of a library that is not configured are absent.
        /// </summary>
        public List<LinePositionRow> GetLinePositionsAcrossLibraries(List<long> lineIds)
        {
            const long firstLibraryLine = 1L << SeforimDbLibraryId.LargeIdShift;
            var result = GetLinePositions(lineIds.FindAll(id => id < firstLibraryLine).ConvertAll(id => (int)id));
            var ofLibraries = lineIds.FindAll(id => id >= firstLibraryLine && !SeforimDbNoteIds.IsVirtual(id));
            foreach (var group in ofLibraries.Distinct().GroupBy(id => SeforimDbLibraryId.ResolveLarge(id).Slot))
            {
                int slot = group.Key;
                var reader = ReaderOfLibrary(slot);
                if (reader == null) continue;
                foreach (var (localLine, localBook, lineIndex) in reader.ReadLinePositions(group.Select(id => SeforimDbLibraryId.ResolveLarge(id).LocalId).ToList()))
                    result.Add(new LinePositionRow
                    {
                        LineId = SeforimDbLibraryId.ToGlobalLarge(slot, localLine),
                        BookId = SeforimDbLibraryId.ToGlobalSmall(slot, localBook),
                        LineIndex = lineIndex,
                    });
            }
            return result;
        }

        /// <summary>The summaries of books that may belong to different libraries, in the order asked.</summary>
        private List<BookSummaryRow> GetBookSummariesAcrossLibraries(List<int> globalBookIds)
        {
            var found = new Dictionary<int, BookSummaryRow>();
            foreach (var group in globalBookIds.Distinct().GroupBy(id => SeforimDbLibraryId.ResolveSmall(id).Slot))
            {
                int slot = group.Key;
                var locals = group.Select(id => SeforimDbLibraryId.ResolveSmall(id).LocalId).ToList();
                if (slot == 0)
                {
                    foreach (var row in GetBookSummaries(locals)) found[row.Id] = row;
                    continue;
                }

                var reader = ReaderOfLibrary(slot);
                if (reader == null) continue;
                var libraries = LibrariesInUse();
                string label = libraries.FirstOrDefault(l => l.Slot == slot)?.Label ?? "";
                var graph = CategoryGraphFor(libraries);
                var authors = reader.ReadBookAuthorsOf(locals);
                foreach (var (localId, title, categoryId) in reader.ReadBookTitlesAndCategories(locals))
                {
                    var row = new BookSummaryRow
                    {
                        Id = SeforimDbLibraryId.ToGlobalSmall(slot, localId),
                        Title = title,
                        Library = label,
                        Authors = authors.TryGetValue(localId, out var names) ? names : "",
                    };
                    // The path of the merged tree (root first), not the library's own category table.
                    if (categoryId is int category && graph.PathTitles(slot, category) is { } path) row.CategoryPath = path;
                    found[row.Id] = row;
                }
            }
            var ordered = new List<BookSummaryRow>(globalBookIds.Count);
            foreach (int id in globalBookIds.Distinct()) if (found.TryGetValue(id, out var row)) ordered.Add(row);
            return ordered;
        }

        /// <summary>The related-books list of an additional library's book: the main library's
        /// algorithm run on that library's own file (its <c>link</c>, <c>connection_type</c> and
        /// category tables; no stored pairs or tree order, as it joins no companion), every book id
        /// lifted into the global id space. Empty when the library is gone.</summary>
        private RelatedBooksList GetRelatedBooksOfAdditionalLibrary(int globalBookId)
        {
            var (slot, localId) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            var reader = ReaderOfLibrary(slot);
            if (reader == null) return new RelatedBooksList();
            return LiftRelatedBooks(reader.GetRelatedBooks(localId), slot);
        }

        /// <summary>The click target of a related book of an additional library's book, resolved in
        /// that library's file with local ids. Null (the book's start) when the library is gone or the
        /// target is not a book of the same library.</summary>
        private int? ResolveRelatedTargetOfAdditionalLibrary(int fromBookId, int topLineIndex, RelatedBook target)
        {
            var (slot, localFrom) = SeforimDbLibraryId.ResolveSmall(fromBookId);
            var reader = ReaderOfLibrary(slot);
            if (reader == null || target == null) return null;
            int? Lower(int? id)
            {
                if (id is not int global) return null;
                var (s, local) = SeforimDbLibraryId.ResolveSmall(global);
                return s == slot ? local : -1;
            }
            int? book = Lower(target.BookId), via = Lower(target.ViaSourceBookId), chain = Lower(target.ChainBaseBookId);
            if (book is not int localBook || localBook < 0 || via < 0 || chain < 0) return null;
            return reader.ResolveRelatedTarget(localFrom, topLineIndex, new RelatedBook
            {
                BookId = localBook,
                Title = target.Title,
                IsBaseText = target.IsBaseText,
                ViaSourceBookId = via,
                ChainBaseBookId = chain,
            });
        }

        /// <summary>A related-books list read from library <paramref name="slot"/>'s file, its local
        /// book ids lifted into the global id space (in place).</summary>
        internal static RelatedBooksList LiftRelatedBooks(RelatedBooksList list, int slot)
        {
            int Lift(int id) => SeforimDbLibraryId.ToGlobalSmall(slot, id);
            foreach (var section in list.Sections)
            {
                if (section.CommentariesOfBookId is int of) section.CommentariesOfBookId = Lift(of);
                foreach (var book in section.Books)
                {
                    book.BookId = Lift(book.BookId);
                    if (book.ViaSourceBookId is int via) book.ViaSourceBookId = Lift(via);
                    if (book.ChainBaseBookId is int chain) book.ChainBaseBookId = Lift(chain);
                }
            }
            return list;
        }
    }
}
