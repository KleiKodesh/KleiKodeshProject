using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>One TOC level of a daily-learning place: SQL-LIKE patterns (only <c>%</c>) tried
    /// in order. <see cref="AnySpelling"/>: the heading words compare with spelling folded (for
    /// names like parshiyot; never numbered headings, where "פרק כו" would equal "פרק כ").</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DailyLearningTocStep
    {
        public List<string> Patterns { get; set; } = new();
        public bool AnySpelling { get; set; }
    }

    /// <summary>What to look up for one daily-learning card.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DailyLearningTarget
    {
        /// <summary>Book names tried in order; the first one in the library is opened.</summary>
        public List<BookNameQuery> Books { get; set; } = new();
        /// <summary>One step per TOC level, each looked for under the previous step's entry.</summary>
        public List<DailyLearningTocStep> TocPath { get; set; } = new();
        /// <summary>Alt-TOC structure key to look in when the main TOC has no match; any when null.</summary>
        public string? AltTocKey { get; set; }
        /// <summary>Main-TOC path tried when neither TOC has <see cref="TocPath"/>.</summary>
        public List<DailyLearningTocStep>? FallbackTocPath { get; set; }
        /// <summary>Last resort: a page marker in the text (overlay + accepted values) ...</summary>
        public string? PageMarkerOverlay { get; set; }
        public List<string>? PageMarkerValues { get; set; }
        /// <summary>... or the end of a line's heRef.</summary>
        public string? HeRefSuffix { get; set; }
    }

    /// <summary>Where a card opens. BookId 0 = the book is not in the library.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DailyLearningPlace
    {
        public int BookId { get; set; }
        public string BookTitle { get; set; } = "";
        /// <summary>The main-TOC entry; 0 when none (an alt-TOC or line-anchor place has only a line).</summary>
        public int TocEntryId { get; set; }
        /// <summary>-1 = the book start.</summary>
        public int LineIndex { get; set; } = -1;
    }

    /// <summary>
    /// Resolves daily-learning cards against the library in one call: each card's book by name
    /// (<see cref="SeforimDbQueries.FindBooksByName"/>), then its place - the main TOC path,
    /// else an alt TOC, else the fallback path, else a line anchor, else the book start.
    /// </summary>
    public static class SeforimDbDailyLearningTargets
    {
        public static List<DailyLearningPlace> Resolve(SeforimDbQueries queries, List<DailyLearningTarget> targets)
        {
            var bookIds = queries.FindBooksByName(targets.Select(t => t.Books).ToList());
            var places = new List<DailyLearningPlace>(targets.Count);
            for (int i = 0; i < targets.Count; i++)
            {
                int bookId = bookIds[i];
                places.Add(bookId == 0 ? new DailyLearningPlace() : Place(queries, targets[i], bookId));
            }
            return places;
        }

        private static DailyLearningPlace Place(SeforimDbQueries queries, DailyLearningTarget target, int bookId)
        {
            var place = new DailyLearningPlace { BookId = bookId, BookTitle = queries.GetBookById(bookId)?.Title ?? "" };
            if (target.TocPath.Count == 0) return WithLineAnchor(queries, target, place);

            var main = queries.GetAllTocEntries(bookId);
            if (FindTocPathEntry(main, target.TocPath) is { } entry)
                return At(place, entry);

            // Headings only in an alt TOC (Torah parshiyot, Yerushalmi dapim): alt entry ids are
            // not main-TOC ids, so only the line is returned.
            foreach (var structure in queries.GetAltTocStructures(bookId))
            {
                if (target.AltTocKey != null && structure.Key != target.AltTocKey) continue;
                if (FindTocPathEntry(queries.GetAllAltTocEntries(structure.Id), target.TocPath) is { LineIndex: int line })
                {
                    place.LineIndex = line;
                    return place;
                }
            }
            if (target.FallbackTocPath is { Count: > 0 } fallback && FindTocPathEntry(main, fallback) is { } fallbackEntry)
                return At(place, fallbackEntry);
            return WithLineAnchor(queries, target, place);
        }

        private static DailyLearningPlace At(DailyLearningPlace place, TocEntryRow entry)
        {
            place.TocEntryId = checked((int)entry.Id);   // daily learning reads the primary library only
            place.LineIndex = entry.LineIndex ?? -1;
            return place;
        }

        private static DailyLearningPlace WithLineAnchor(SeforimDbQueries queries, DailyLearningTarget target, DailyLearningPlace place)
        {
            if (!string.IsNullOrEmpty(target.PageMarkerOverlay) && target.PageMarkerValues is { Count: > 0 } values)
            {
                int line = queries.FindLineByPageMarker(place.BookId, target.PageMarkerOverlay, values, 0, int.MaxValue);
                if (line >= 0) { place.LineIndex = line; return place; }
            }
            if (!string.IsNullOrEmpty(target.HeRefSuffix))
            {
                int line = queries.FindLineByHeRefSuffix(place.BookId, target.HeRefSuffix);
                if (line >= 0) place.LineIndex = line;
            }
            return place;
        }

        /// <summary>
        /// Walks <paramref name="tocPath"/> down the TOC: each step's patterns (in order) are
        /// tried against the entries under the previous step's match, in document order. The
        /// deepest entry found; null when even the first step has no match.
        /// </summary>
        public static TocEntryRow? FindTocPathEntry(IReadOnlyList<TocEntryRow> entries, IReadOnlyList<DailyLearningTocStep> tocPath)
        {
            var childrenOf = new Dictionary<long, List<TocEntryRow>>();
            var roots = new List<TocEntryRow>();
            var knownIds = new HashSet<long>(entries.Select(e => e.Id));
            foreach (var entry in entries)
            {
                if (entry.ParentId is long parent && knownIds.Contains(parent))
                {
                    if (!childrenOf.TryGetValue(parent, out var siblings)) childrenOf[parent] = siblings = new List<TocEntryRow>();
                    siblings.Add(entry);
                }
                else roots.Add(entry);   // roots: no parent, or a parent not listed
            }

            List<TocEntryRow> Descendants(TocEntryRow? under)
            {
                var output = new List<TocEntryRow>();
                void Visit(long id)
                {
                    if (!childrenOf.TryGetValue(id, out var children)) return;
                    foreach (var child in children) { output.Add(child); Visit(child.Id); }
                }
                if (under != null) Visit(under.Id);
                else foreach (var root in roots) { output.Add(root); Visit(root.Id); }
                return output;
            }

            TocEntryRow? found = null;
            foreach (var step in tocPath)
            {
                var scope = Descendants(found);
                TocEntryRow? stepMatch = null;
                foreach (string pattern in step.Patterns)
                {
                    var regex = LikePatternToRegex(step.AnySpelling ? FoldLikePattern(pattern) : pattern);
                    stepMatch = scope.FirstOrDefault(e => regex.IsMatch(step.AnySpelling
                        ? SeforimDbQueries.FoldTitle(e.Text) : SeforimDbQueries.NormalizeHeading(e.Text)));
                    if (stepMatch != null) break;
                }
                if (stepMatch == null) break;
                found = stepMatch;
            }
            return found;
        }

        /// <summary>A LIKE pattern folded like a title, around its <c>%</c> wildcards (keeping the
        /// space next to a wildcard that folding trims away).</summary>
        private static string FoldLikePattern(string pattern) => string.Join("%", pattern.Split('%').Select(part =>
        {
            string folded = SeforimDbQueries.FoldTitle(part);
            return (part.StartsWith(' ') && folded.Length > 0 ? " " : "") + folded + (part.EndsWith(' ') && folded.Length > 0 ? " " : "");
        }));

        private static Regex LikePatternToRegex(string pattern) =>
            new("^" + string.Join(".*", pattern.Split('%').Select(Regex.Escape)) + "$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Singleline);
    }
}
