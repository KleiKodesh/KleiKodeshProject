using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The base texts of many books at once, best first, for the related-books list.
    ///
    /// A book's bases are its rows in the library's <c>book_base_text</c> table; a book with no
    /// row there (and every book on a library without the table - Zayit) takes the books that
    /// link to it with a DECLARED base link (schema.DeclaredBaseColumn &gt; 0). Bases inferred
    /// from undeclared links are used only for the open book, when it has no other
    /// (<see cref="BasesOfOpenBook"/>). Several bases rank as GetReverseBooks ranked them:
    /// declared flag (declared links only), a base-text book first, catalogue order, then how
    /// much of the book the base covers - counted only when the order still needs it.
    ///
    /// <see cref="PairAllowedUndeclared"/> serves the click resolver, whose per-line link rules
    /// are GetReverseLineData's and unchanged.
    /// THINKING only: every read is a SeforimDbQueries.ReadSession reader.
    /// </summary>
    internal sealed class BaseTextLookup
    {
        private readonly SeforimDbQueries.ReadSession _db;
        private readonly SeforimDbSchema _schema;
        private readonly List<int> _typeIds;
        /// <summary>Per call only: books already looked up (isBaseBook, orderIndex, corpus).</summary>
        private readonly Dictionary<int, BookFacts> _facts = new();

        private struct BookFacts
        {
            public int IsBaseBook;
            public int OrderIndex;
            public long? Corpus;
        }

        public BaseTextLookup(SeforimDbQueries.ReadSession db, List<int> dependantTypeIds)
        {
            _db = db;
            _schema = db.Schema;
            _typeIds = dependantTypeIds;
        }

        /// <summary>Every id in <paramref name="bookIds"/> mapped to its base texts, best first
        /// (empty when it has none). <paramref name="primaryOnly"/>: only the first of each list
        /// is wanted (the rest come back unordered), which spares most coverage counts.</summary>
        public Dictionary<int, List<int>> BasesOf(IReadOnlyCollection<int> bookIds, bool primaryOnly = false)
        {
            var result = bookIds.Distinct().ToDictionary(id => id, _ => new List<int>());
            if (result.Count == 0) return result;
            var kept = new List<Ranked>();

            // The table first: one indexed read for all of them.
            if (_schema.HasBookBaseText)
                foreach (var (bookId, baseBookId) in _db.ReadBookBaseTextRows(result.Keys))
                    kept.Add(new Ranked { Target = bookId, Source = baseBookId, FromTable = true });

            // Books with no row: their declared base links, one grouped statement.
            var withoutRow = result.Keys.Where(id => !kept.Any(k => k.Target == id)).ToList();
            if (withoutRow.Count > 0 && _typeIds.Count > 0 && _schema.HasDeclaredBaseColumn)
                foreach (var (target, source, maxDeclared) in _db.ReadDeclaredBaseLinkBooks(withoutRow, _typeIds))
                    kept.Add(new Ranked { Target = target, Source = source, MaxDeclared = maxDeclared, DeclaredOnly = true });
            if (kept.Count == 0) return result;

            LoadFacts(kept.Select(k => k.Source));
            kept.RemoveAll(k => !_facts.ContainsKey(k.Source)); // a base missing from the book table
            foreach (var k in kept)
            {
                var f = _facts[k.Source];
                k.IsBase = f.IsBaseBook;
                k.Order = f.OrderIndex;
            }

            // Coverage (COUNT DISTINCT target lines) only breaks ties on the keys above -
            // counted in ONE statement, only for the books that have such a tie.
            static (long, int, int) Key(Ranked x) => (x.MaxDeclared, x.IsBase, x.Order);
            var byTarget = kept.GroupBy(k => k.Target)
                .ToDictionary(g => g.Key, g => g.OrderByDescending(x => x.MaxDeclared).ThenByDescending(x => x.IsBase).ThenBy(x => x.Order).ToList());
            var needCounts = new List<Ranked>();
            foreach (var ordered in byTarget.Values)
            {
                var ties = ordered.GroupBy(Key).Where(g => g.Count() > 1);
                if (primaryOnly) ties = ties.Where(g => g.Key == Key(ordered[0]));
                foreach (var tie in ties) needCounts.AddRange(tie);
            }
            if (needCounts.Count > 0) LoadCoverageCounts(needCounts);
            foreach (var ordered in byTarget.Values)
                foreach (var x in ordered.OrderByDescending(x => x.MaxDeclared).ThenByDescending(x => x.IsBase)
                             .ThenBy(x => x.Order).ThenByDescending(x => x.Count).ThenBy(x => x.Source))
                    result[x.Target].Add(x.Source);
            return result;
        }

        /// <summary>Fewer links than this are citations, not a base text.</summary>
        private const int InferredBaseMinLinks = 20;

        /// <summary>The open book's base texts: <see cref="BasesOf"/>, and when the library names
        /// none, the one book that holds more than half of the dependant-type links into it (Gittin
        /// for the Ritva on Gittin). Never for a book that is itself a base text.</summary>
        public List<int> BasesOfOpenBook(int bookId)
        {
            var bases = BasesOf(new[] { bookId })[bookId];
            if (bases.Count > 0 || _typeIds.Count == 0) return bases;
            LoadFacts(new[] { bookId });
            if (!_facts.TryGetValue(bookId, out var own) || own.IsBaseBook != 0) return bases;

            var counts = _db.ReadDependantLinkCountsInto(bookId, _typeIds);
            if (counts.Count == 0) return bases;
            var top = counts.OrderByDescending(c => c.Count).First();
            if (top.Count < InferredBaseMinLinks || top.Count * 2 <= counts.Sum(c => c.Count)) return bases;
            LoadFacts(new[] { top.SourceBookId });
            if (_facts.ContainsKey(top.SourceBookId)) bases.Add(top.SourceBookId);
            return bases;
        }

        /// <summary>The books whose table row names <paramref name="baseBookIds"/> as a base
        /// (idx_book_base_text_base). Empty on a library without the table.</summary>
        public List<int> BooksBasedOn(IReadOnlyCollection<int> baseBookIds)
        {
            if (!_schema.HasBookBaseText || baseBookIds.Count == 0) return new List<int>();
            return _db.ReadBooksBasedOn(baseBookIds);
        }

        private sealed class Ranked
        {
            public int Target, Source, IsBase, Order;
            public long MaxDeclared, Count;
            public bool DeclaredOnly, FromTable;
        }

        private void LoadCoverageCounts(List<Ranked> pairs)
        {
            var targets = pairs.Select(p => p.Target).Distinct().ToList();
            var sources = pairs.Select(p => p.Source).Distinct().ToList();
            var byPair = pairs.ToDictionary(p => (p.Target, p.Source));
            foreach (var (target, source, count, declaredCount) in _db.ReadBaseCoverageCounts(targets, sources, _typeIds))
                if (byPair.TryGetValue((target, source), out var x))
                    x.Count = x.DeclaredOnly ? declaredCount : count;
        }

        /// <summary>Whether links from <paramref name="sourceBookId"/> into
        /// <paramref name="targetBookId"/> count as base-text links WITHOUT a declared flag -
        /// GetReverseLineData's per-row test, which is constant for a book pair.</summary>
        public bool PairAllowedUndeclared(int sourceBookId, int targetBookId)
        {
            LoadFacts(new[] { sourceBookId, targetBookId });
            return _facts.TryGetValue(sourceBookId, out var s) && _facts.TryGetValue(targetBookId, out var t)
                   && s.Corpus != null && t.Corpus != null && s.Corpus == t.Corpus && t.IsBaseBook == 0;
        }

        private void LoadFacts(IEnumerable<int> ids)
        {
            var missing = ids.Where(id => !_facts.ContainsKey(id)).Distinct().ToList();
            if (missing.Count == 0) return;
            foreach (var (id, isBaseBook, orderIndex, corpus) in _db.ReadBaseTextBookFacts(missing))
                _facts[id] = new BookFacts { IsBaseBook = isBaseBook, OrderIndex = orderIndex, Corpus = corpus };
        }
    }
}
