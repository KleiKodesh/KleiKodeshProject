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
            // A book of an additional library (global id at or above the first library band) takes
            // its chain from the merged catalog tree; the primary library's books read theirs as always.
            List<int>? ofLibraries = null;
            if (bookIds is not null && bookIds.Exists(id => id >= SeforimDbLibraryId.SmallIdBand))
            {
                ofLibraries = bookIds.Where(id => id >= SeforimDbLibraryId.SmallIdBand).ToList();
                bookIds = bookIds.Where(id => id < SeforimDbLibraryId.SmallIdBand).ToList();
            }
            foreach (var (bookId, chain) in ReadBookCategoryChains(bookIds!))
                list.Add(new BookCategoryChain
                {
                    BookId = bookId,
                    CategoryIds = chain.Count > 0 ? chain : new List<int> { OrphanCategoryId },
                });
            if (ofLibraries is { Count: > 0 })
                foreach (var (bookId, chain) in ReadBookCategoryChainsOfAdditionalLibraries(ofLibraries))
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

        /// <summary>True when every book <paramref name="rules"/> select is also selected by
        /// <paramref name="outer"/> - a filter change that only narrows (the full-text search then
        /// keeps its results and hides the rest instead of searching again).</summary>
        public bool IsSelectionWithin(List<BookSelectionRule>? rules, List<BookSelectionRule>? outer) =>
            IsSelectionWithin(rules, null, new List<(List<BookSelectionRule>?, List<int>?)> { (outer, null) });

        /// <summary>
        /// True when every book of the selection (<paramref name="rules"/>, narrowed to
        /// <paramref name="atBookIds"/> when given) lies inside at least one of
        /// <paramref name="outers"/> (each: rules plus optional '@' books) - the scopes a full-text
        /// search already ran in. Then a filter change only narrows: the held results are filtered,
        /// nothing is searched.
        /// </summary>
        public bool IsSelectionWithin(List<BookSelectionRule>? rules, List<int>? atBookIds,
                                      List<(List<BookSelectionRule>? Rules, List<int>? AtBookIds)> outers)
        {
            if (outers.Count == 0) return false;
            var inner = SplitRules(rules ?? new List<BookSelectionRule>());
            var innerAt = atBookIds is null ? null : new HashSet<int>(atBookIds);
            var outerSets = outers.Select(o => (Rules: SplitRules(o.Rules ?? new List<BookSelectionRule>()),
                                                At: o.AtBookIds is null ? null : new HashSet<int>(o.AtBookIds))).ToList();
            // An outer scope with no rules and no '@' books is everything.
            if (outerSets.Any(o => o.Rules.Books.Count == 0 && o.Rules.Categories.Count == 0 && o.At is null)) return true;
            var all = WithoutHiddenBooks(innerAt is null ? ReadAllBookIds() : innerAt.ToList());
            foreach (var chain in GetBookCategoryChains(all))
            {
                if (innerAt != null && !innerAt.Contains(chain.BookId)) continue;
                if (!IsSelected(chain.BookId, chain.CategoryIds, inner.Books, inner.Categories)) continue;
                bool held = outerSets.Any(o => (o.At is null || o.At.Contains(chain.BookId))
                                               && IsSelected(chain.BookId, chain.CategoryIds, o.Rules.Books, o.Rules.Categories));
                if (!held) return false;
            }
            return true;
        }

        private static (Dictionary<int, bool> Books, Dictionary<int, bool> Categories) SplitRules(List<BookSelectionRule> rules)
        {
            var books = new Dictionary<int, bool>();
            var categories = new Dictionary<int, bool>();
            foreach (var rule in rules)
            {
                if (rule.BookId is int b) books[b] = rule.Checked;
                else if (rule.CategoryId is int c) categories[c] = rule.Checked;
            }
            return (books, categories);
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
