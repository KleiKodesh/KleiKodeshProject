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
            var main = ReadMainTocEntries(bookId);
            var seifimId = GetMergeableSeifimStructureId(bookId);
            if (seifimId == null) return main;
            var seifim = GetAllAltTocEntries(seifimId.Value);
            return SeifimTocMerge.Merge(main, seifim, seifimId.Value);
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
            var structures = GetAltTocStructures(bookId);
            var entries = ReadAltTocEntriesForStructures(structures.ConvertAll(s => s.Id));
            return structures.ConvertAll(s => new AltTocStructureWithEntries
            {
                Structure = s,
                Entries = entries.TryGetValue(s.Id, out var rows) ? rows : new List<TocEntryRow>(),
            });
        }

        public List<TocTitleRow> GetTocTitlesForBooks(List<int> bookIds, string? filterWord)
        {
            if (bookIds is null || bookIds.Count == 0) return new List<TocTitleRow>();

            string word = (filterWord ?? "").ToLowerInvariant();
            bool usePrefilter = word.Length > 0 && IsLikeSafe(word);
            return ReadTocTitlesForBooks(bookIds, usePrefilter ? EscapeLikeWord(word) : null);
        }

        // Mirrors the frontend LIKE_SAFE_WORD_RE = /^[ -~֐-׿]+$/ and escapeLikeWord().
        private static bool IsLikeSafe(string word)
        {
            if (word.Length == 0) return false;
            foreach (char c in word)
            {
                bool ascii = c is >= ' ' and <= '~';
                bool hebrew = c is >= '֐' and <= '׿'; // Hebrew block
                if (!ascii && !hebrew) return false;
            }
            return true;
        }

        private static string EscapeLikeWord(string word)
        {
            var sb = new System.Text.StringBuilder(word.Length);
            foreach (char c in word)
            {
                if (c is '\\' or '%' or '_') sb.Append('\\');
                sb.Append(c);
            }
            return sb.ToString();
        }
    }
}
