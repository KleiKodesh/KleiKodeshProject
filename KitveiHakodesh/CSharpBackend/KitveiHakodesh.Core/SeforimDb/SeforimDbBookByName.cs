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
    /// ONE call looks up all its names at once in the stored folded titles (companion, SeforimDbBookFoldedTitleTable.cs).
    /// Without the companion it reads only CANDIDATE books instead: those whose raw title
    /// contains every character of some name's folded title (SeforimDbSqlStrings.
    /// GetBooksWithTitleCharacterSets: an OR of one instr-AND block per distinct folded title). That
    /// is a superset of every possible match: folding only DELETES characters (niqqud, geresh,
    /// punctuation, inner vav/yod) or turns them into spaces, so each non-space character of a
    /// folded title is a character of the raw title; a book whose folded title equals a name's
    /// therefore satisfies that name's block. The fold itself is then checked here, exactly. The
    /// category paths of the candidates are read once per call, row by row up to the root, and the
    /// tie order is the stored tree order of the few matches - nothing of the whole catalog is
    /// loaded or kept.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly record struct NamedBookMatch(int Id, int Rank);

        /// <summary>Most bound characters per candidate read (under SQLite's old 999 limit); more
        /// names than that are read in several statements, each name whole in one of them.</summary>
        private const int MaxTitleCharactersPerRead = 900;

        /// <summary>For each group of names (tried in order), the first book found; 0 = none in the library.</summary>
        public List<int> FindBooksByName(List<List<BookNameQuery>> groups)
        {
            var hidden = GetHiddenBookIds();   // the hidden shelf is never a match

            // Folded title -> its books (same fold, not hidden), in book order: ONE read for all names.
            var keys = new List<string>();
            foreach (var names in groups)
                foreach (var name in names)
                {
                    string key = FoldTitle(name.Title);
                    if (!keys.Contains(key)) keys.Add(key);
                }
            var booksByKey = ReadBooksByFoldedTitle(keys, hidden);

            var paths = new Dictionary<int, string[]>();   // category id -> folded path; this call only
            var categoryIds = new List<int>();
            foreach (var books in booksByKey.Values) foreach (var book in books) categoryIds.Add(book.CategoryId);
            LoadCategoryPaths(categoryIds, paths);

            // Every name's matches, then the tree order of every book that has to break a tie.
            var matchesByName = new Dictionary<BookNameQuery, List<NamedBookMatch>>(ReferenceEqualityComparer.Instance);
            var tieIds = new HashSet<int>();
            foreach (var names in groups)
                foreach (var name in names)
                {
                    if (matchesByName.ContainsKey(name)) continue;
                    var matches = MatchesOf(name, booksByKey, paths);
                    matchesByName[name] = matches;
                    if (matches.Count > 1) foreach (var m in matches) tieIds.Add(m.Id);
                }
            var treeOrders = tieIds.Count == 0 ? new Dictionary<int, int>() : GetBookTreeOrders(new List<int>(tieIds));

            var result = new List<int>(groups.Count);
            foreach (var names in groups)
            {
                int found = 0;
                foreach (var name in names)
                    if ((found = Best(matchesByName[name], treeOrders)) != 0) break;
                result.Add(found);
            }
            return result;
        }

        /// <summary>The candidate read: for each folded title, the books whose own folded title is
        /// exactly it (hidden ones left out), in book order. Each name's block is whole in one
        /// statement, so its books come out of that statement in book order.</summary>
        private Dictionary<string, List<(int Id, string Title, int CategoryId)>> ReadBooksByFoldedTitle(List<string> keys, IReadOnlySet<int> hidden)
        {
            var booksByKey = new Dictionary<string, List<(int Id, string Title, int CategoryId)>>(System.StringComparer.Ordinal);
            // The stored folded titles (companion): an index lookup, in book order.
            if (EnsureBookFoldedTitles())
            {
                // Each key's books come out of one statement, in book order (at most 900 bound keys each).
                for (int start = 0; start < keys.Count; start += MaxTitleCharactersPerRead)
                    foreach (var (fold, id, title, categoryId) in ReadBooksByFoldedTitles(keys.GetRange(start, System.Math.Min(MaxTitleCharactersPerRead, keys.Count - start))))
                    {
                        if (hidden.Contains(id)) continue;
                        if (!booksByKey.TryGetValue(fold, out var list)) booksByKey[fold] = list = [];
                        list.Add((id, title, categoryId));
                    }
                return booksByKey;
            }
            // No companion (the app folder is read-only): the candidate scan.
            var chunkKeys = new HashSet<string>(System.StringComparer.Ordinal);
            var chunkSets = new List<List<string>>();
            int chunkCharacters = 0;
            void ReadChunk()
            {
                if (chunkSets.Count == 0) return;
                foreach (var book in ReadBooksWithTitleCharacterSets(chunkSets))   // book order
                {
                    string fold = FoldTitle(book.Title);
                    if (!chunkKeys.Contains(fold) || hidden.Contains(book.Id)) continue;
                    if (!booksByKey.TryGetValue(fold, out var list)) booksByKey[fold] = list = [];
                    list.Add(book);
                }
                chunkKeys.Clear();
                chunkSets = new List<List<string>>();
                chunkCharacters = 0;
            }
            foreach (string key in keys)
            {
                var characters = new List<string>();
                foreach (char c in key)
                    if (c != ' ' && !characters.Contains(c.ToString())) characters.Add(c.ToString());
                if (chunkCharacters + characters.Count > MaxTitleCharactersPerRead) ReadChunk();
                chunkKeys.Add(key);
                chunkSets.Add(characters);
                chunkCharacters += characters.Count;
            }
            ReadChunk();
            return booksByKey;
        }

        /// <summary>The books of one name inside its section, each with its rank (lower is better),
        /// in book order.</summary>
        private static List<NamedBookMatch> MatchesOf(BookNameQuery name, Dictionary<string, List<(int Id, string Title, int CategoryId)>> booksByKey, Dictionary<int, string[]> paths)
        {
            var matches = new List<NamedBookMatch>();
            if (!booksByKey.TryGetValue(FoldTitle(name.Title), out var sameFold)) return matches;
            string[] section = string.IsNullOrEmpty(name.Section) ? [] : FoldPath(name.Section);
            string exact = NormalizeHeading(name.Title);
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
            return matches;
        }

        /// <summary>Lowest rank wins; among equal ranks the first in library (tree) order, then book order. 0 = none.</summary>
        private static int Best(List<NamedBookMatch> matches, Dictionary<int, int> treeOrders)
        {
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
        /// reading only those categories' chains (category_closure).</summary>
        private void LoadCategoryPaths(List<int> categoryIds, Dictionary<int, string[]> paths)
        {
            var wanted = new List<int>();
            foreach (int id in categoryIds) if (!paths.ContainsKey(id) && !wanted.Contains(id)) wanted.Add(id);
            if (wanted.Count == 0) return;

            // One batched category_closure read: every chain, root first.
            var chains = ReadCategoryChains(wanted);
            for (int i = 0; i < wanted.Count; i++)
                paths[wanted[i]] = chains[i].Select(step => FoldTitle(step.Title)).ToArray();
        }

        private static readonly Regex Niqqud = new("[֑-ֽֿ-ׇ]", RegexOptions.CultureInvariant);
        private static readonly Regex Geresh = new("[׳״'\"]", RegexOptions.CultureInvariant);
        private static readonly Regex Spaces = new(@"\s+", RegexOptions.CultureInvariant);

        /// <summary>No niqqud or geresh, maqaf as a space, single spaces.</summary>
        internal static string NormalizeHeading(string text) =>
            Spaces.Replace(Geresh.Replace(Niqqud.Replace(text.Replace('־', ' '), ""), ""), " ").Trim();

        /// <summary>
        /// The title fold, in one pass (7x faster than the regex chain it replaced, identical output on
        /// every book, category and TOC title of a full library - 265k strings): niqqud and geresh
        /// dropped, every run of other non-letters/digits (maqaf, spaces, punctuation) one space, and
        /// vav/yod dropped after each word's first letter.
        /// </summary>
        internal static string FoldTitle(string text)
        {
            var sb = new StringBuilder(text.Length);
            bool inWord = false;
            foreach (char c in text)
            {
                if ((c >= '\u0591' && c <= '\u05BD') || (c >= '\u05BF' && c <= '\u05C7')
                    || c == '׳' || c == '״' || c == '\'' || c == '"')
                    continue;
                if ((c >= 'א' && c <= 'ת') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
                {
                    if (!inWord)
                    {
                        if (sb.Length > 0) sb.Append(' ');
                        sb.Append(c);
                        inWord = true;
                    }
                    else if (c != 'ו' && c != 'י') sb.Append(c);
                }
                else inWord = false;
            }
            return sb.ToString();
        }

        private static string[] FoldPath(string path) => System.Array.ConvertAll(path.Split(" / "), FoldTitle);
    }
}
