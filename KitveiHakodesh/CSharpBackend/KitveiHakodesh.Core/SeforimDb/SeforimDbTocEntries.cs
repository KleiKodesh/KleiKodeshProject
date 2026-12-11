using System.Collections.Generic;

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

        /// <summary>The book's Seifim structure when it merges into the main TOC: it exists, no
        /// siman twin has children of its own, and the structure passes the mergeable check.</summary>
        internal int? GetMergeableSeifimStructureId(int bookId)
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
