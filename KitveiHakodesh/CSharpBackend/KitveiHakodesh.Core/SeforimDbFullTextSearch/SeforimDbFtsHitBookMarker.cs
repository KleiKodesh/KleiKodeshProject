using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The per-book flags of a streaming search (<see cref="FtsStreamChunk.BookFlags"/>), read
    /// AFTER each hits batch is sent: the batch's (source) books not seen before in THIS search
    /// are read once, in one indexed lookup (book primary key,
    /// <see cref="SeforimDbQueries.GetNonBaseBookIds"/>). Lives for one search only - nothing is
    /// kept beyond it. A note hit counts as its source book.
    /// </summary>
    public sealed class SeforimDbFtsHitBookMarker
    {
        private readonly SeforimDbQueries _db;
        private readonly HashSet<int> _seen = new();

        public SeforimDbFtsHitBookMarker(SeforimDbQueries db) => _db = db;

        /// <summary>Why the last <see cref="TakeNewBookFlags"/> read failed (its pairs then carry
        /// <see cref="FtsStreamChunk.BookFlagUnknown"/>); null when it did not.</summary>
        public System.Exception? ReadError { get; private set; }

        /// <summary>Flat (bookId, flags) pairs for EVERY new book of the batch (0 = no flag), so the
        /// receiver knows each book's flags once its pair arrives; null when the batch has no new book.
        /// A book id outside int range (none in a library today) is skipped, never truncated.</summary>
        public List<int>? TakeNewBookFlags(List<FtsHit> hits) => TakeNewBookFlags(hits, out _);

        /// <summary>As above, plus each new book's category chain (root first, as
        /// <see cref="SeforimDbQueries.GetBookCategoryChains"/> answers it), one entry per new book in
        /// the same order. One batched indexed read (book primary key + category_closure on
        /// descendantId), for the batch's new books only. A book whose chain could not be read (read
        /// failed, or the library lacks it) gets an EMPTY CategoryIds: the receiver asks for it itself.</summary>
        public List<int>? TakeNewBookFlags(List<FtsHit> hits, out List<BookCategoryChain>? chains)
        {
            chains = null;
            List<int>? fresh = null;
            foreach (var hit in hits)
            {
                long source = hit.SourceBookId;
                if (source < int.MinValue || source > int.MaxValue) continue;
                int book = (int)source;
                if (_seen.Add(book)) (fresh ??= new List<int>()).Add(book);
            }
            if (fresh == null) return null;
            HashSet<int>? nonBase = null;
            ReadError = null;
            try { nonBase = new HashSet<int>(_db.GetNonBaseBookIds(fresh)); }
            catch (System.Exception ex) { ReadError = ex; }   // the books still get pairs: flag unknown
            Dictionary<int, List<int>>? chainOf = null;
            try { chainOf = _db.GetBookCategoryChains(fresh).ToDictionary(c => c.BookId, c => c.CategoryIds); }
            catch (System.Exception ex) { ReadError ??= ex; }   // the books still get entries: chain unknown
            chains = new List<BookCategoryChain>(fresh.Count);
            foreach (int book in fresh)
                chains.Add(new BookCategoryChain
                {
                    BookId = book,
                    CategoryIds = chainOf != null && chainOf.TryGetValue(book, out var ids) ? ids : new List<int>(),
                });
            var pairs = new List<int>(fresh.Count * 2);
            foreach (int book in fresh)
            {
                pairs.Add(book);
                pairs.Add(nonBase == null ? FtsStreamChunk.BookFlagUnknown : nonBase.Contains(book) ? FtsStreamChunk.BookFlagNonBase : 0);
            }
            return pairs;
        }
    }
}
