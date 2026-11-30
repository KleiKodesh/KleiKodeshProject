using System.Collections.Generic;
using System.Linq;
using FtsLib;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The full-text search filter (book selection rules) as an index scope, so FTS5 itself looks
    /// only in the selected books. Every indexed line carries its book's key and the key of each
    /// category above the book (<see cref="SeforimDbFtsCorpus.BlockScopeKeys"/>); a footnotes book
    /// carries its book's keys.
    ///
    /// The rules mean what <see cref="SeforimDbQueries.FilterBooksBySelection"/> means: the deepest
    /// rule over a book wins, none = checked. So each CHECKED rule becomes one clause - its key,
    /// minus every unchecked rule below it - and a book a deeper checked rule takes back is taken
    /// by that rule's own clause. The hidden shelf is dropped by the searcher as before.
    ///
    /// The search bar's '@' book filter (the books its tokens name) narrows on top: a line must
    /// also carry one of those books' keys.
    /// </summary>
    public static class SeforimDbFtsSelectionScope
    {
        public static string BookKey(long bookId) => "b" + bookId;

        /// <summary>A category's key. Ids may be negative (the orphan folder); the index's tokenizer
        /// keeps only letters and digits, so the sign is a letter.</summary>
        public static string CategoryKey(long categoryId) => categoryId < 0 ? "cn" + (-categoryId) : "c" + categoryId;

        private sealed class Rule
        {
            public string? Key;             // null = the whole library
            public int? CategoryId;
            public bool Checked;
            public HashSet<int> Above = new();   // the categories above it (a book: all of its own)
        }

        /// <summary>The scope the rules select, narrowed to <paramref name="atBookIds"/> (the '@'
        /// filter's books; null = no '@' filter, empty = no book). Null = the whole index.</summary>
        public static FtsScope? FromSelection(SeforimDbQueries db, IReadOnlyList<BookSelectionRule>? rules, IReadOnlyCollection<int>? atBookIds)
        {
            var scope = FromRules(db, rules);
            if (atBookIds is null) return scope;
            scope ??= new FtsScope { AnyOf = { new FtsScopeClause() } };
            scope.RequireAny = atBookIds.Select(id => BookKey(id)).ToList();
            return scope;
        }

        /// <summary>The scope the rules select; null = no rules (the whole index).</summary>
        public static FtsScope? FromRules(SeforimDbQueries db, IReadOnlyList<BookSelectionRule>? rules)
        {
            if (rules is null || rules.Count == 0) return null;
            var list = new List<Rule>();
            var categoryIds = new List<int>();
            var bookIds = new List<int>();
            foreach (var rule in rules)
            {
                if (rule.BookId is int b) { list.Add(new Rule { Key = BookKey(b), Checked = rule.Checked }); bookIds.Add(b); }
                else if (rule.CategoryId == SeforimDbQueries.SelectionRootId) list.Add(new Rule { Checked = rule.Checked });
                else if (rule.CategoryId is int c) { list.Add(new Rule { Key = CategoryKey(c), CategoryId = c, Checked = rule.Checked }); categoryIds.Add(c); }
            }
            if (list.Count == 0) return null;
            if (!list.Any(r => r.Key == null)) list.Add(new Rule { Checked = true });   // no library rule = checked

            var categoryChains = db.GetCategoryChains(categoryIds);
            var chainOf = new Dictionary<int, List<CategoryChainStep>>();
            for (int i = 0; i < categoryIds.Count; i++) chainOf[categoryIds[i]] = categoryChains[i];
            var bookChains = db.GetBookCategoryChains(bookIds).ToDictionary(c => c.BookId, c => c.CategoryIds);
            foreach (var rule in list)
            {
                if (rule.CategoryId is int c)
                {
                    if (chainOf.TryGetValue(c, out var chain))
                        foreach (var step in chain) if (step.Id != c) rule.Above.Add(step.Id);
                }
                else if (rule.Key != null && bookChains.TryGetValue(int.Parse(rule.Key.Substring(1)), out var cats))
                    rule.Above.UnionWith(cats);
            }

            var scope = new FtsScope();
            foreach (var rule in list.Where(r => r.Checked))
            {
                var clause = new FtsScopeClause { Key = rule.Key };
                foreach (var below in list)
                {
                    if (below == rule || below.Checked || below.Key == null) continue;
                    bool under = rule.Key == null || (rule.CategoryId is int c && below.Above.Contains(c));
                    if (under) clause.Except.Add(below.Key);
                }
                scope.AnyOf.Add(clause);
            }
            return scope;
        }
    }
}
