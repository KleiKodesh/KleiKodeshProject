using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>A book named by title, optionally inside a category path ("A / B", root first).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookNameQuery
    {
        public string Title { get; set; } = "";
        public string? Section { get; set; }
    }

    /// <summary>
    /// Finds library books BY NAME the way the daily-learning cycles name them: titles folded
    /// (no niqqud/geresh/punctuation; vav/yod dropped after each word's first letter, so plene and
    /// defective spellings meet), optionally inside a category path. The exact spelling beats a
    /// folded-only match, then the book nearest the section root, then library (tree) order.
    ///
    /// Per name, only CANDIDATE books are read: those whose raw title contains every character of
    /// the name's folded title (SeforimDbSqlStrings.GetBooksWithTitleCharacters). That is a superset
    /// of every possible match: folding only DELETES characters (niqqud, geresh, punctuation, inner
    /// vav/yod) or turns them into spaces, so each non-space character of a folded title is a
    /// character of the raw title; a book whose folded title equals the name's therefore holds
    /// all of those characters. The fold itself is then checked here, exactly. The category paths
    /// of the matches are read row by row up to the root, and the tie order is the stored tree
    /// order of the few matches - nothing of the whole catalog is loaded or kept.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly record struct NamedBookMatch(int Id, int Rank);

        /// <summary>For each group of names (tried in order), the first book found; 0 = none in the library.</summary>
        public List<int> FindBooksByName(List<List<BookNameQuery>> groups)
        {
            var hidden = GetHiddenBookIds();   // the hidden shelf is never a match
            var paths = new Dictionary<int, string[]>();   // category id -> folded path; this call only
            var result = new List<int>(groups.Count);
            foreach (var names in groups)
            {
                int found = 0;
                foreach (var name in names)
                    if ((found = PickBook(name, hidden, paths)) != 0) break;
                result.Add(found);
            }
            return result;
        }

        private int PickBook(BookNameQuery name, IReadOnlySet<int> hidden, Dictionary<int, string[]> paths)
        {
            string key = FoldTitle(name.Title);
            var characters = new List<string>();
            foreach (char c in key)
                if (c != ' ' && !characters.Contains(c.ToString())) characters.Add(c.ToString());

            var sameFold = new List<(int Id, string Title, int CategoryId)>();
            foreach (var book in ReadBooksWithTitleCharacters(characters))   // book order
                if (!hidden.Contains(book.Id) && string.Equals(FoldTitle(book.Title), key, System.StringComparison.Ordinal))
                    sameFold.Add(book);
            if (sameFold.Count == 0) return 0;

            LoadCategoryPaths(sameFold.ConvertAll(b => b.CategoryId), paths);
            string[] section = string.IsNullOrEmpty(name.Section) ? [] : FoldPath(name.Section);
            string exact = NormalizeHeading(name.Title);
            var matches = new List<NamedBookMatch>();
            foreach (var book in sameFold)
            {
                string[] path = paths[book.CategoryId];
                bool inSection = true;
                for (int i = 0; i < section.Length && inSection; i++)
                    inSection = i < path.Length && path[i] == section[i];
                if (!inSection) continue;
                int rank = (string.Equals(NormalizeHeading(book.Title), exact, System.StringComparison.Ordinal) ? 0 : 1000) + path.Length;
                matches.Add(new NamedBookMatch(book.Id, rank));
            }
            if (matches.Count == 0) return 0;

            // Lowest rank wins; among equal ranks the first in library (tree) order, then book order.
            var treeOrders = matches.Count == 1 ? new Dictionary<int, int>() : GetBookTreeOrders(matches.ConvertAll(m => m.Id));
            int bestId = 0, bestRank = int.MaxValue, bestOrder = int.MaxValue;
            foreach (var match in matches)
            {
                int order = treeOrders.TryGetValue(match.Id, out int o) ? o : int.MaxValue;
                if (match.Rank < bestRank || (match.Rank == bestRank && order < bestOrder))
                {
                    bestId = match.Id; bestRank = match.Rank; bestOrder = order;
                }
            }
            return bestId;
        }

        /// <summary>Adds the folded path (root first) of each category not in <paramref name="paths"/>,
        /// reading only those categories and their ancestors. A missing row ends the path, a loop is
        /// cut where it repeats.</summary>
        private void LoadCategoryPaths(List<int> categoryIds, Dictionary<int, string[]> paths)
        {
            var wanted = new List<int>();
            foreach (int id in categoryIds) if (!paths.ContainsKey(id) && !wanted.Contains(id)) wanted.Add(id);
            if (wanted.Count == 0) return;

            var rows = new Dictionary<int, (int? ParentId, string Title)>();
            var asked = new HashSet<int>();
            var next = new List<int>(wanted);
            while (next.Count > 0)
            {
                foreach (int id in next) asked.Add(id);
                var parents = new List<int>();
                foreach (var row in ReadCategoryRowsByIds(next))
                {
                    rows[row.Id] = (row.ParentId, row.Title);
                    if (row.ParentId is int parent && !asked.Contains(parent) && !parents.Contains(parent)) parents.Add(parent);
                }
                next = parents;
            }

            foreach (int categoryId in wanted)
            {
                var segments = new List<string>();
                var seen = new HashSet<int>();
                for (int? id = categoryId; id is int cid && seen.Add(cid) && rows.TryGetValue(cid, out var row); id = row.ParentId)
                    segments.Insert(0, FoldTitle(row.Title));
                paths[categoryId] = segments.ToArray();
            }
        }

        private static readonly Regex Niqqud = new("[֑-ֽֿ-ׇ]", RegexOptions.CultureInvariant);
        private static readonly Regex Geresh = new("[׳״'\"]", RegexOptions.CultureInvariant);
        private static readonly Regex Spaces = new(@"\s+", RegexOptions.CultureInvariant);
        private static readonly Regex NonWord = new("[^א-תa-zA-Z0-9]+", RegexOptions.CultureInvariant);

        /// <summary>No niqqud or geresh, maqaf as a space, single spaces.</summary>
        private static string NormalizeHeading(string text) =>
            Spaces.Replace(Geresh.Replace(Niqqud.Replace(text.Replace('־', ' '), ""), ""), " ").Trim();

        private static string FoldTitle(string text)
        {
            var words = NonWord.Replace(NormalizeHeading(text), " ").Trim().Split(' ');
            var sb = new StringBuilder(text.Length);
            foreach (var word in words)
            {
                if (sb.Length > 0) sb.Append(' ');
                if (word.Length == 0) continue;
                sb.Append(word[0]);
                for (int i = 1; i < word.Length; i++)
                    if (word[i] != 'ו' && word[i] != 'י') sb.Append(word[i]);
            }
            return sb.ToString();
        }

        private static string[] FoldPath(string path) => System.Array.ConvertAll(path.Split(" / "), FoldTitle);
    }
}
