using System;
using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The commentary panel's ordering rules, used by the windowed panel
    /// (SeforimDbCommentaryWindow.cs): the row groups in panel order - SOURCE, TARGUM, COMMENTARY
    /// by section, EIN_MISHPAT, OTHER by section, REFERENCE - and each group's TOC path lookup.
    /// The page only shows the result; it holds no catalog and none of these rules.
    ///
    /// A book is one group PER connection type it is linked with (so a book linked as both a
    /// commentary and a reference sits in both sections); the related-books list and the filter
    /// tree (BuildStaticGroups) shelve a book ONCE, by its primary type - a different question.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>line id -> its path: each line's TOC entry looked up in the paths, the first one found
        /// per line (a line can sit under several entries).</summary>
        internal static Dictionary<long, string> TocPathOfLines(TocPathsForLinesResult result)
        {
            var pathOfEntry = new Dictionary<long, string>();
            foreach (var path in result.Paths) pathOfEntry.TryAdd(path.TocEntryId, path.Path);
            var pathOfLine = new Dictionary<long, string>();
            foreach (var line in result.Lines)
                if (pathOfEntry.TryGetValue(line.TocEntryId, out var path)) pathOfLine.TryAdd(line.LineId, path);
            return pathOfLine;
        }

        private sealed class ListEntry
        {
            public int BookId;
            public string Title = "";
            /// <summary>The book's own title (Title drops its "al"; see FullTitleOf).</summary>
            public string FullTitle = "";
            public List<string> ConnectionTypes = new();
            public string Category = "";
            public int TreeOrder;
            public string PrimaryType = "";
            /// <summary>The group's line count (aggregated in SQL).</summary>
            public int LineCount;
            public bool Placeholder;
            /// <summary>An extra library's group: the (target, title, type) triples it is made of.</summary>
            public List<ExternalLinkGroupKey> Triples = new();
        }

        /// <summary>A list entry in its place: the section labels and path its header shows.</summary>
        private sealed record OrderedEntry(ListEntry Entry, string Path, string SectionLabel, string? SubSectionLabel, string Category);

        /// <summary>The panel's order: SOURCE, TARGUM, COMMENTARY by section, EIN_MISHPAT, OTHER by
        /// section, REFERENCE; by tree order inside each (stable: ties keep the entries' order).
        /// Entries of any other type are not shown.</summary>
        private static List<OrderedEntry> OrderCommentaryEntries(List<ListEntry> entries)
        {
            var result = new List<OrderedEntry>();

            void AddFlat(string type)
            {
                string label = SectionLabelFor(type);
                foreach (var e in entries.Where(e => e.PrimaryType == type).OrderBy(e => e.TreeOrder))
                    result.Add(new OrderedEntry(e, $"{e.Title} · {label}", label, null, e.Category));
            }

            void AddMergedByCategory(string type)
            {
                string label = SectionLabelFor(type);
                var byCategory = new List<(string Category, List<ListEntry> Items)>();
                foreach (var e in entries.Where(e => e.PrimaryType == type))
                {
                    int at = byCategory.FindIndex(c => c.Category == e.Category);
                    if (at < 0) byCategory.Add((e.Category, new List<ListEntry> { e }));
                    else byCategory[at].Items.Add(e);
                }
                foreach (var (category, items) in byCategory.OrderBy(c => SeforimDbBookCommentaryCategory.Rank(c.Category)))
                    foreach (var e in items.OrderBy(e => e.TreeOrder))
                        result.Add(new OrderedEntry(e, $"{e.Title} · {label} · {category}", label, category, category));
            }

            foreach (var type in PanelSectionTypes)
            {
                if (type is "COMMENTARY" or "OTHER") AddMergedByCategory(type);
                else AddFlat(type);
            }
            return result;
        }

        /// <summary>The panel's sections, in order.</summary>
        private static readonly string[] PanelSectionTypes = { "SOURCE", "TARGUM", "COMMENTARY", "EIN_MISHPAT", "OTHER", "REFERENCE" };
    }
}
