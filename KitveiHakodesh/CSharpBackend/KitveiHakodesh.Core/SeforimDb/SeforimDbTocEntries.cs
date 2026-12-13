using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// A book's TOC as the reader sees it, and TOC titles of many books. THINKING only: the
    /// Seifim merge decision, the alt-structure list without a merged structure, and the LIKE
    /// pre-filter rules; the rows come from the readers in SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>
        /// The book's TOC. When its "Seifim" alt structure only adds a seif level under the main
        /// TOC's simanim (see IsSeifimStructureMergeable), the seifim are merged in as the
        /// simanim's children - and GetAltTocStructures leaves that structure out.
        /// </summary>
        public List<TocEntryRow> GetAllTocEntries(int bookId)
        {
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return GetAllTocEntriesOfAdditionalLibrary(bookId);
            var main = ReadMainTocEntries(bookId);
            var seifimId = GetMergeableSeifimStructureId(bookId);
            if (seifimId == null) return main;
            var seifim = GetAllAltTocEntries(seifimId.Value);
            return SeifimTocMerge.Merge(main, seifim, seifimId.Value);
        }

        /// <summary>
        /// The line of the book's TOC entry that a scanned edition's bookmark stands for (the daf the PDF shows), or
        /// null. <paramref name="titles"/> = the bookmark before it, the bookmark, the bookmark after it (null at an
        /// end). A TOC entry with the bookmark's title counts only when the PDF's outline runs parallel to the TOC
        /// there: the entry before or after it has the neighbouring bookmark's title (so a PDF whose bookmarks merely
        /// share a title, an introduction or a chapter, keeps the book's saved place). Candidates: the same title
        /// (FindTocEntriesByExactTitle, an index lookup), else a title written otherwise (more or fewer words, quotes;
        /// <see cref="TocTitleKey"/>), equal keys first, then the longest. Each candidate costs two index seeks.
        /// The main library's books only.
        /// </summary>
        public int? FindTocLineByTitle(int bookId, string? previousTitle, string title, string? nextTitle)
        {
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return null;
            var key = TocTitleKey.Of(title);
            if (key.Length < 2) return null;
            var previousKey = previousTitle is null ? "" : TocTitleKey.Of(previousTitle);
            var nextKey = nextTitle is null ? "" : TocTitleKey.Of(nextTitle);
            if (previousKey.Length == 0 && nextKey.Length == 0) return null;

            return ParallelLineOf(bookId, ReadTocEntriesByExactTitle(bookId, title.Trim()), key, previousKey, nextKey)
                ?? ParallelLineOf(bookId, ReadTocEntriesByTitleKey(bookId, key), key, previousKey, nextKey);
        }

        /// <summary>The line of the first candidate titled like <paramref name="key"/> (equal keys first) whose TOC neighbour has a neighbouring bookmark's title.</summary>
        private int? ParallelLineOf(int bookId, List<(int Id, string Text, int LineIndex)> candidates, string key, string previousKey, string nextKey)
        {
            foreach (var candidate in candidates
                .Where(c => TocTitleKey.Same(TocTitleKey.Of(c.Text), key))
                .OrderBy(c => TocTitleKey.Of(c.Text) == key ? 0 : 1))
            {
                var (previous, next) = ReadTocNeighbourTitles(bookId, candidate.Id);
                bool previousAgrees = previousKey.Length > 0 && previous is not null && TocTitleKey.Same(TocTitleKey.Of(previous), previousKey);
                bool nextAgrees = nextKey.Length > 0 && next is not null && TocTitleKey.Same(TocTitleKey.Of(next), nextKey);
                if (previousAgrees || nextAgrees) return candidate.LineIndex;
            }
            return null;
        }

        /// <summary>The book's Seifim structure when it merges into the main TOC: it exists, no
        /// siman twin has children of its own, and the structure passes the mergeable check.</summary>
        private int? GetMergeableSeifimStructureId(int bookId)
        {
            if (ReadSeifimStructureId(bookId) is not int structureId) return null;
            if (ReadSeifimTwinHasChildren(bookId, structureId)) return null;
            return ReadSeifimStructureMergeable(bookId, structureId) ? structureId : null;
        }

        public List<AltTocStructureRow> GetAltTocStructures(int bookId)
        {
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return new List<AltTocStructureRow>();   // an additional library has no alt TOCs yet
            var list = ReadAltTocStructures(bookId);
            // A Seifim structure merged into the main TOC (GetAllTocEntries) is not an alt TOC.
            if (list.Exists(s => s.Key == "Seifim") && GetMergeableSeifimStructureId(bookId) is int merged)
                list.RemoveAll(s => s.Id == merged);
            return list;
        }

        /// <summary>The book's alt TOCs (as GetAltTocStructures lists them) each with all its
        /// entries (as GetAllAltTocEntries reads them), in one call.</summary>
        public List<AltTocStructureWithEntries> GetAltTocForBook(int bookId)
        {
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return new List<AltTocStructureWithEntries>();
            var structures = GetAltTocStructures(bookId);
            var entries = ReadAltTocEntriesForStructures(structures.ConvertAll(s => s.Id));
            return structures.ConvertAll(s => new AltTocStructureWithEntries
            {
                Structure = s,
                Entries = entries.TryGetValue(s.Id, out var rows) ? rows : new List<TocEntryRow>(),
            });
        }

    }
}
