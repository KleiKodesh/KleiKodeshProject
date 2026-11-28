namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Book selections given as rules (the full-text-search filter): a book's verdict and
    /// its category chain, for the books asked about only - never the whole catalog.</summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>The category id a rule uses for the whole library.</summary>
        public const int SelectionRootId = -1;

        /// <summary>Each given book's category ids, root first; a book without a category row gets
        /// the orphan folder's id. Books the library lacks are absent.</summary>
        public List<BookCategoryChain> GetBookCategoryChains(List<int> bookIds)
        {
            var list = new List<BookCategoryChain>();
            foreach (var (bookId, chain) in ReadBookCategoryChains(bookIds))
                list.Add(new BookCategoryChain
                {
                    BookId = bookId,
                    CategoryIds = chain.Count > 0 ? chain : new List<int> { OrphanCategoryId },
                });
            return list;
        }

        /// <summary>The given books the rules keep, in the given order. A book's own rule wins, then
        /// the rule of its deepest category, then the library rule; no rule = kept. A book the
        /// library lacks is kept only when no rule exists.</summary>
        public List<int> FilterBooksBySelection(List<int> bookIds, List<BookSelectionRule> rules)
        {
            if (bookIds is null || bookIds.Count == 0) return new List<int>();
            bookIds = WithoutHiddenBooks(bookIds);   // the hidden shelf is never selected
            if (rules is null || rules.Count == 0) return bookIds;
            var chains = GetBookCategoryChains(bookIds).ToDictionary(c => c.BookId, c => c.CategoryIds);
            var bookRules = new Dictionary<int, bool>();
            var categoryRules = new Dictionary<int, bool>();
            foreach (var rule in rules)
            {
                if (rule.BookId is int b) bookRules[b] = rule.Checked;
                else if (rule.CategoryId is int c) categoryRules[c] = rule.Checked;
            }
            return bookIds.Where(id => chains.TryGetValue(id, out var chain) && IsSelected(id, chain, bookRules, categoryRules)).ToList();
        }

        /// <summary>Deepest rule wins: book, then categories leaf to root, then the library.</summary>
        private static bool IsSelected(int bookId, List<int> categoryChain, Dictionary<int, bool> bookRules, Dictionary<int, bool> categoryRules)
        {
            if (bookRules.TryGetValue(bookId, out var own)) return own;
            for (int i = categoryChain.Count - 1; i >= 0; i--)
                if (categoryRules.TryGetValue(categoryChain[i], out var cat)) return cat;
            return !categoryRules.TryGetValue(SelectionRootId, out var root) || root;
        }
    }
}
