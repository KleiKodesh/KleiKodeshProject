namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Orders a set of books for a result list (full-text search sorts): by title, by
    /// author or chronologically. The caller sends the distinct books of its list in their current
    /// order and gets the same ids back in the new order; ties keep the order they came in.</summary>
    public sealed partial class SeforimDbQueries
    {
        public const string BookOrderTitle = "bookName";
        public const string BookOrderAuthor = "authorName";
        public const string BookOrderChronological = "chronological";
        /// <summary>The library's tree order - what results stream in unless the user made
        /// another order the index's default.</summary>
        public const string BookOrderCatalog = "catalogOrder";

        /// <summary>The given books this library holds that are NOT marked base books
        /// (book.isBaseBook): a relevance sort ranks a hit in a base book above the same hit in one
        /// of these. A book the library does not hold (extra library, user space) is not listed, so
        /// it is never ranked down.</summary>
        public List<int> GetNonBaseBookIds(List<int> bookIds) =>
            bookIds is null || bookIds.Count == 0 ? new List<int>() : ReadNonBaseBookIds(bookIds.Distinct().ToList());

        /// <summary>The given books (distinct, first occurrence kept) in <paramref name="order"/>.
        /// Unknown orders and ids the library does not have keep their place among the ties.
        /// Text compares ordinally: the service runs with invariant globalization, and for
        /// Hebrew letters that is alphabetical order.</summary>
        public List<int> OrderBooks(List<int> bookIds, string order)
        {
            var ids = WithoutHiddenBooks((bookIds ?? new List<int>()).Distinct());   // the hidden shelf is never listed
            if (ids.Count < 2) return ids;

            var summaries = new Dictionary<int, BookSummaryRow>();
            foreach (var row in GetBookSummaries(ids)) summaries[row.Id] = row;
            string TitleOf(int id) => summaries.TryGetValue(id, out var r) ? r.Title : "";
            string AuthorsOf(int id) => summaries.TryGetValue(id, out var r) ? r.Authors : "";

            var inputIndex = new Dictionary<int, int>(ids.Count);
            for (int i = 0; i < ids.Count; i++) inputIndex[ids[i]] = i;

            Comparison<int> compare;
            switch (order)
            {
                case BookOrderCatalog:
                {
                    var treeOrders = GetBookTreeOrders(ids);
                    int TreeOrderOf(int id) => treeOrders.TryGetValue(id, out int t) ? t : int.MaxValue;
                    compare = (a, b) => TreeOrderOf(a).CompareTo(TreeOrderOf(b));
                    break;
                }

                case BookOrderTitle:
                    compare = (a, b) => string.CompareOrdinal(TitleOf(a), TitleOf(b));
                    break;

                case BookOrderAuthor:
                    // Books with authors first, by the joined author string, then by title.
                    compare = (a, b) =>
                    {
                        string aa = AuthorsOf(a), ab = AuthorsOf(b);
                        if ((aa.Length == 0) != (ab.Length == 0)) return aa.Length > 0 ? -1 : 1;
                        int c = string.CompareOrdinal(aa, ab);
                        return c != 0 ? c : string.CompareOrdinal(TitleOf(a), TitleOf(b));
                    };
                    break;

                case BookOrderChronological:
                {
                    // Year (author, work, canonical title or era folder) -> precision -> library
                    // tree order -> title. Unknown years sort last (SeforimDbChronology.YearUnknown).
                    var treeOrders = GetBookTreeOrders(ids);
                    var keys = new Dictionary<int, (int Year, int Precision, int TreeOrder)>(ids.Count);
                    foreach (int id in ids)
                    {
                        summaries.TryGetValue(id, out var row);
                        var path = row?.CategoryPath ?? new List<string>();
                        var chainLeafFirst = Enumerable.Reverse(path).ToList();
                        var (year, precision) = SeforimDbChronology.Key(
                            row?.Title, row?.Authors, string.Join(" / ", path),
                            SeforimDbBookCommentaryCategory.Period(chainLeafFirst));
                        keys[id] = (year, precision, treeOrders.TryGetValue(id, out int t) ? t : int.MaxValue);
                    }
                    compare = (a, b) =>
                    {
                        var ka = keys[a];
                        var kb = keys[b];
                        int c = ka.Year.CompareTo(kb.Year);
                        if (c == 0) c = ka.Precision.CompareTo(kb.Precision);
                        if (c == 0) c = ka.TreeOrder.CompareTo(kb.TreeOrder);
                        return c != 0 ? c : string.CompareOrdinal(TitleOf(a), TitleOf(b));
                    };
                    break;
                }

                default:
                    return ids;
            }

            // List.Sort is not stable: ties fall back to the order the books came in.
            ids.Sort((a, b) =>
            {
                int c = compare(a, b);
                return c != 0 ? c : inputIndex[a].CompareTo(inputIndex[b]);
            });
            return ids;
        }
    }
}
