using System;
using System.Collections.Generic;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The order the full-text index stores its books in. Results stream in index order, so the
    /// order the index is built in is the search page's free order: the user picks a sort and
    /// makes it the default, and the index is rebuilt in it.
    ///
    /// Catalog = the library's tree order (the built-in default). The others are the search
    /// page's book sorts (<see cref="SeforimDbQueries.OrderBooks"/>), so a default-order index
    /// streams exactly what that sort would show. Relevance depends on the query and can never
    /// be an index order.
    /// </summary>
    public static class SeforimDbFtsBookOrder
    {
        public const string Catalog = SeforimDbQueries.BookOrderCatalog;

        public static readonly IReadOnlyList<string> All = new[]
        {
            Catalog,
            SeforimDbQueries.BookOrderTitle,
            SeforimDbQueries.BookOrderAuthor,
            SeforimDbQueries.BookOrderChronological,
        };

        /// <summary>A known order, else <see cref="Catalog"/> (null, empty or an unknown name).</summary>
        public static string Normalize(string? order)
        {
            foreach (string known in All)
                if (string.Equals(known, order, StringComparison.Ordinal)) return known;
            return Catalog;
        }

        /// <summary>What the index stamp adds for this order: nothing for catalog order, so an
        /// index built before orders existed stays valid; otherwise a change of order is a
        /// change of index format and forces a rebuild.</summary>
        public static string StampPrefix(string formatVersion, string? order)
        {
            string normalized = Normalize(order);
            return normalized == Catalog ? formatVersion : formatVersion + "|order=" + normalized;
        }

        /// <summary>
        /// <paramref name="treeOrdered"/> (every indexed book, in catalog order) in
        /// <paramref name="order"/>. Ties keep catalog order. Books the sort leaves out (the
        /// hidden shelf is never listed) follow at the end in catalog order, so the index still
        /// holds every book exactly once.
        /// </summary>
        internal static List<long> Apply(SeforimDbQueries queries, List<long> treeOrdered, string order)
        {
            var ids = new List<int>(treeOrdered.Count);
            foreach (long id in treeOrdered) ids.Add(checked((int)id));

            var ordered = queries.OrderBooks(ids, order);
            var result = new List<long>(treeOrdered.Count);
            var placed = new HashSet<long>();
            foreach (int id in ordered)
                if (placed.Add(id)) result.Add(id);
            foreach (long id in treeOrdered)
                if (placed.Add(id)) result.Add(id);
            return result;
        }
    }
}
