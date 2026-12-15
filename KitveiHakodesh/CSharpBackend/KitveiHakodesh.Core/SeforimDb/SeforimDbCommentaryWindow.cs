using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The commentary panel, windowed all the way down to the database read.
    ///
    /// A line change is ONE command (<see cref="GetCommentaryWindow"/>): the panel's groups as bare
    /// metadata (book, type, line count - what the scroller sizes its list by), the row it opens
    /// at (the saved row of the same list, else the panel's commentator, else the top), and the
    /// window there: the details of the groups it reaches (title, labels, TOC path, protection)
    /// and its rows. As the scroller moves, <see cref="GetCommentaryRows"/> reads more of the list
    /// the page holds. <see cref="GetCommentaryGroupDetails"/> answers every group's details for
    /// the filter tree, only when it is opened. <see cref="SearchCommentaryList"/> searches the
    /// list's lines here and answers the matching rows.
    ///
    /// The read, main library: line counts per group are aggregated by SQLite
    /// (GetCommentaryGroupCounts: no link row leaves it); a window reads only its groups' books'
    /// links, numbered in SQL, and returns only the window's positions (GetCommentaryGroupRows).
    /// Extra library (external_link, targets named by title): counts per (target, title, type) are
    /// aggregated in SQL (ExternalLinkGroupCounts), only those distinct titles are resolved to
    /// books, and a window reads its positions by LIMIT/OFFSET over the group's ordered target
    /// lines (ExternalLinkGroupWindow). A main book's lines also get the extra libraries' books that
    /// link to them, read the same way from each library's back-link index (SeforimDbLibraryBackLinks.cs).
    /// Facts (title, folder, tree order) are read for the books
    /// of the list - small metadata the order and the filter need.
    ///
    /// THINKING (Core/CLAUDE.md 5): no SQL; every read goes through the calls layer
    /// (SeforimDbQueries.cs: its read methods and its ReadSession).
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>The commentaries printed on the Talmud's scanned daf.</summary>
        private static readonly string[] PrintedOnTheDaf =
        {
            "רש\"י",
            "תוספות",
            "הגהות הב\"ח",
        };

        /// <summary>One group of a panel's list, in its place.</summary>
        private sealed class PanelGroup
        {
            public int BookId;
            public string Type = "";
            public int LineCount;
            public bool Placeholder;
            public string Title = "";
            /// <summary>The book's own title, before CommentaryDisplayTitle drops its "al" (the commentator picker shows it).</summary>
            public string FullTitle = "";
            public string Path = "";
            public string SectionLabel = "";
            public string? SubSectionLabel;
            public string Category = "";
            public string[] ConnectionTypes = Array.Empty<string>();
            /// <summary>An extra library's group: the (target, title, type) triples it is made of.</summary>
            public List<ExternalLinkGroupKey> Triples = new();
        }

        /// <summary>The lines of an extra library's book a selection names (that library's own ids).</summary>
        private sealed class LibrarySelection
        {
            public int Slot;
            public SeforimDbQueries Reader = null!;
            public int LocalBookId;
            /// <summary>Null: the range [From, To).</summary>
            public List<int>? LineIndexes;
            public int From, To;
        }

        /// <summary>What reading a selection's groups needs, worked out once per command.</summary>
        private sealed class CommentaryReadContext
        {
            public List<int> LineIds = new();
            public int BookId, FromIndex, ToIndex;
            public bool SectionMode;
            public (int TypeId, string Canon)[] TypeMap = Array.Empty<(int, string)>();
            public int[] Catalog = Array.Empty<int>();
            public List<int> DependantTypeIds = new();
            /// <summary>Non-null: the selection is of an extra library's book.</summary>
            public LibrarySelection? Library;
            /// <summary>The selection names an extra library that is not there (or has no external links).</summary>
            public bool Nothing;
            /// <summary>Main-library selection: its lines, for the extra libraries' links to them (SeforimDbLibraryBackLinks.cs).</summary>
            public BackLinkTarget? BackTarget;
            /// <summary>The extra libraries whose back-link index is ready: (slot, index file).</summary>
            public List<(int Slot, string Path)> BackIndexes = new();
        }

        /// <summary>A line change: the panel's list as metadata, its start row, and the window there.</summary>
        public CommentaryWindow GetCommentaryWindow(CommentaryWindowRequest request)
        {
            var context = ReadContextOf(request);
            var groups = PanelGroupsOf(context, request);
            var answer = new CommentaryWindow
            {
                Groups = groups.Select(g => new CommentaryGroupHead { BookId = g.BookId, Type = g.Type, LineCount = g.LineCount, Placeholder = g.Placeholder, ConnectionTypes = g.ConnectionTypes }).ToList(),
            };
            if (groups.Count == 0) return answer;

            var headerRows = HeaderRowsOf(groups, out int rowCount);
            int? pinnedAt = request.Pinned is { BookId: > 0 } pinned ? PinnedGroupIndex(groups, pinned) : null;
            int start = 0;
            if (request.SavedRow is int saved && saved >= 0)
            {
                start = Math.Min(saved, rowCount - 1);
                answer.StartReason = "saved";
            }
            else if (pinnedAt is int at)
            {
                start = headerRows[at];
                answer.StartReason = "pinned";
            }
            answer.StartRow = start;

            int windowStart = Math.Max(0, start - Math.Max(0, request.RowsBefore));
            int windowEnd = Math.Min(rowCount, start + Math.Max(1, request.RowsAfter));
            var ranges = new List<CommentaryGroupRange>();
            for (int i = 0; i < groups.Count; i++)
            {
                int header = headerRows[i];
                int end = header + 1 + groups[i].LineCount;
                // The commentator's group always comes with its details: the panel's pin takes its labels from it.
                if ((end <= windowStart || header >= windowEnd) && i != pinnedAt) continue;
                ranges.Add(new CommentaryGroupRange
                {
                    GroupIndex = i,
                    BookId = groups[i].BookId,
                    Type = groups[i].Type,
                    Placeholder = groups[i].Placeholder,
                    FromPos = Math.Max(0, windowStart - header - 1),
                    ToPos = Math.Max(0, Math.Min(groups[i].LineCount, windowEnd - header - 1)),
                    WithDetails = true,
                });
            }
            answer.Window = RowsOf(context, ranges, groups, request.Pinned);
            return answer;
        }

        /// <summary>More of a list the page holds: the rows of the asked group ranges, and the
        /// details of the groups asked WithDetails.</summary>
        public CommentaryRowsWindow GetCommentaryRows(CommentaryRowsRequest request)
        {
            var context = ReadContextOf(request);
            return RowsOf(context, request.Ranges ?? new(), null, request.Pinned);
        }

        /// <summary>Every group's details, no rows: the filter tree (no commentator, no filter: every
        /// group of the lines).</summary>
        public CommentaryGroupDetailsList GetCommentaryGroupDetails(CommentaryPanelListRequest request)
        {
            var context = ReadContextOf(request);
            var groups = PanelGroupsOf(context, request);
            var answer = new CommentaryGroupDetailsList();
            for (int i = 0; i < groups.Count; i++) answer.Groups.Add(DetailsOf(i, groups[i]));
            return answer;
        }

        /// <summary>
        /// The panel's search, over the list's lines here: the list's runs of consecutive lines
        /// (computed in SQL) are what the line search takes, and its hits come back as the panel's
        /// rows. The page never holds the list's line ids for it.
        /// </summary>
        public CommentarySearchResult SearchCommentaryList(SeforimDbFtsIndexCoordinator index, CommentarySearchRequest request, CancellationToken ct)
        {
            var context = ReadContextOf(request);
            var groups = PanelGroupsOf(context, request);
            var result = new CommentarySearchResult();
            if (groups.Count == 0 || string.IsNullOrWhiteSpace(request.Query)) return result;
            var headerRows = HeaderRowsOf(groups, out _);

            // (group, first line index, last line index, position of the first), by book.
            var runs = RunsOf(context, groups);
            if (request.WithinRows is { } within)
                runs = RunsOfRows(runs, groups, headerRows, within);
            var ranges = runs.Select(r => (groups[r.Group].BookId, r.First, r.Last)).Distinct().ToList();
            if (ranges.Count == 0) return result;

            List<(int BookId, int LineIndex, int Count)> hits;
            if (request.Language
                && SeforimDbLineLanguageSearch.Search(this, request.Query, ranges, 0, request.MaxWordDistance ?? int.MaxValue, request.RequireOrdered) is { } language)
            {
                result.Language = true;
                result.Words = language.Words.ToArray();
                hits = new List<(int, int, int)>(language.BookIds.Length);
                for (int i = 0; i < language.BookIds.Length; i++) hits.Add((language.BookIds[i], language.LineIndexes[i], language.Counts[i]));
            }
            else
            {
                var lineRanges = ranges.Select(r => new FtsLineRange { BookId = r.BookId, FirstLineIndex = r.First, LastLineIndex = r.Last }).ToList();
                hits = SeforimDbLineSubstringSearch.Search(index, this, request.Query, lineRanges, 0, ct)
                    .Select(h => (h.BookId, h.LineIndex, h.Count)).ToList();
            }

            // Each hit is on every row its line has in the list (a book can sit in several groups).
            var runsOfBook = runs.GroupBy(r => groups[r.Group].BookId).ToDictionary(g => g.Key, g => g.ToList());
            var found = new SortedDictionary<int, int>();
            foreach (var (bookId, lineIndex, count) in hits)
            {
                if (!runsOfBook.TryGetValue(bookId, out var bookRuns)) continue;
                foreach (var run in bookRuns)
                    if (lineIndex >= run.First && lineIndex <= run.Last)
                        found[headerRows[run.Group] + 1 + run.Position + (lineIndex - run.First)] = count;
            }
            result.Rows = found.Keys.ToArray();
            result.Counts = found.Values.ToArray();
            return result;
        }

        private static int[] HeaderRowsOf(List<PanelGroup> groups, out int rowCount)
        {
            var headerRows = new int[groups.Count];
            rowCount = 0;
            for (int i = 0; i < groups.Count; i++)
            {
                headerRows[i] = rowCount;
                rowCount += 1 + groups[i].LineCount;
            }
            return headerRows;
        }

        private readonly record struct GroupRun(int Group, int First, int Last, int Position);

        /// <summary>Every group's runs of consecutive lines, read in SQL.</summary>
        private List<GroupRun> RunsOf(CommentaryReadContext context, List<PanelGroup> groups)
        {
            var runs = new List<GroupRun>();
            if (context.Library is { } library)
            {
                for (int i = 0; i < groups.Count; i++)
                {
                    if (groups[i].Placeholder || groups[i].Triples.Count == 0) continue;
                    foreach (var (first, last, position) in library.Reader.ReadExternalLinkGroupRuns(
                                 library.LocalBookId, library.LineIndexes, library.From, library.To, groups[i].Triples))
                        runs.Add(new GroupRun(i, first, last, position));
                }
                return runs;
            }
            var groupOf = new Dictionary<(int, string), int>();
            for (int i = 0; i < groups.Count; i++) if (!groups[i].Placeholder) groupOf.TryAdd((groups[i].BookId, groups[i].Type), i);
            foreach (var row in ReadCommentaryGroupRuns(context.LineIds, context.BookId, context.FromIndex, context.ToIndex,
                         context.TypeMap, context.Catalog, context.DependantTypeIds))
                if (groupOf.TryGetValue((row.BookId, row.Canon), out int g))
                    runs.Add(new GroupRun(g, row.FirstLineIndex, row.LastLineIndex, row.Position));
            for (int i = 0; i < groups.Count; i++)
            {
                if (groups[i].Placeholder || groups[i].BookId < SeforimDbLibraryId.SmallIdBand) continue;
                foreach (var (first, last, position) in BackLinkGroupRuns(context, groups[i].BookId, groups[i].Type))
                    runs.Add(new GroupRun(i, first, last, position));
            }
            return runs;
        }

        /// <summary>The runs cut down to the given rows (a narrowing search).</summary>
        private static List<GroupRun> RunsOfRows(List<GroupRun> runs, List<PanelGroup> groups, int[] headerRows, List<int> rows)
        {
            var wanted = new HashSet<int>(rows);
            var cut = new List<GroupRun>();
            foreach (var run in runs)
            {
                int firstRow = headerRows[run.Group] + 1 + run.Position;
                for (int k = 0; k <= run.Last - run.First; k++)
                    if (wanted.Contains(firstRow + k))
                        cut.Add(new GroupRun(run.Group, run.First + k, run.First + k, run.Position + k));
            }
            return cut;
        }

        // ── The list ─────────────────────────────────────────────────────────────────

        private CommentaryReadContext ReadContextOf(CommentarySelection selection)
        {
            const long firstLibraryLine = 1L << SeforimDbLibraryId.LargeIdShift;
            var lineIds = selection.LineIds ?? new List<long>();
            var context = new CommentaryReadContext { BookId = selection.BookId, FromIndex = selection.FromIndex, ToIndex = selection.ToIndex };
            EnsureBookTreeOrder();   // before the reads: it may write the companion file
            long libraryLine = lineIds.Find(id => id >= firstLibraryLine && !SeforimDbNoteIds.IsVirtual(id));
            if (selection.BookId >= SeforimDbLibraryId.SmallIdBand || libraryLine > 0)
            {
                context.Library = LibrarySelectionOf(lineIds, selection, libraryLine);
                context.Nothing = context.Library == null;
                return context;
            }
            context.LineIds = lineIds.FindAll(id => id < firstLibraryLine).ConvertAll(id => (int)id);
            context.SectionMode = context.LineIds.Count > 1 || (context.LineIds.Count == 0 && selection.BookId > 0 && selection.ToIndex > selection.FromIndex);
            Dictionary<int, string> typeNames;
            using (var db = OpenReadSession()) typeNames = db.ReadConnectionTypeNames();
            context.TypeMap = typeNames.Select(t => (t.Key, CanonicalConnectionType(t.Value))).ToArray();
            context.DependantTypeIds = DependantTypeIds(typeNames);
            if (selection.BookId > 0)
            {
                var catalog = CachedCatalogCommentaryBookIds(selection.BookId);
                if (catalog == null)
                {
                    catalog = ReadCatalogCommentaryBookIds(selection.BookId);
                    RememberCatalogCommentaryBookIds(selection.BookId, catalog);
                }
                context.Catalog = catalog;
            }
            if (SeforimDbAdditionalLibraries.GetAll().Count > 0)
            {
                context.BackIndexes = ReadyBackLinkIndexes();
                if (context.BackIndexes.Count > 0)
                    context.BackTarget = BackLinkTargetOf(context.LineIds, selection.BookId, selection.FromIndex, selection.ToIndex);
            }
            return context;
        }

        /// <summary>The extra library's book and lines a selection names; null when that library is
        /// not there or has no external links.</summary>
        private LibrarySelection? LibrarySelectionOf(List<long> lineIds, CommentarySelection selection, long libraryLine)
        {
            int slot = selection.BookId >= SeforimDbLibraryId.SmallIdBand
                ? SeforimDbLibraryId.ResolveSmall(selection.BookId).Slot
                : SeforimDbLibraryId.ResolveLarge(libraryLine).Slot;
            var reader = ReaderOfLibrary(slot);
            if (reader == null || !reader.CurrentSchema().HasExternalLinkTable) return null;
            var locals = new List<long>();
            foreach (long id in lineIds)
            {
                if (SeforimDbNoteIds.IsVirtual(id) || id < 1L << SeforimDbLibraryId.LargeIdShift) continue;
                var (lineSlot, local) = SeforimDbLibraryId.ResolveLarge(id);
                if (lineSlot == slot) locals.Add(local);
            }
            if (locals.Count > 0)
            {
                // The selection's lines are of one book (the panel's book): the first line names it.
                var positions = reader.ReadLinePositions(locals);
                if (positions.Count == 0) return null;
                int book = positions[0].BookId;
                return new LibrarySelection
                {
                    Slot = slot, Reader = reader, LocalBookId = book,
                    LineIndexes = positions.Where(p => p.BookId == book).Select(p => p.LineIndex).Distinct().ToList(),
                };
            }
            if (selection.BookId >= SeforimDbLibraryId.SmallIdBand && selection.ToIndex > selection.FromIndex)
                return new LibrarySelection
                {
                    Slot = slot, Reader = reader, LocalBookId = SeforimDbLibraryId.ResolveSmall(selection.BookId).LocalId,
                    From = selection.FromIndex, To = selection.ToIndex,
                };
            return null;
        }

        /// <summary>The panel's groups in display order: the lines' groups, the commentator's
        /// "no text" group when it has none here, then the panel's filter.</summary>
        private List<PanelGroup> PanelGroupsOf(CommentaryReadContext context, CommentaryPanelListRequest request)
        {
            if (context.Nothing) return new List<PanelGroup>();
            var groups = CountedPanelGroups(context, request.Pinned);
            return groups.Where(g => IsShown(g, request)).ToList();
        }

        /// <summary>The list's groups with their line counts (aggregated in SQL) and facts.</summary>
        private List<PanelGroup> CountedPanelGroups(CommentaryReadContext context, CommentaryPinnedRef? pinned)
        {
            var counted = context.Library != null ? LibraryGroupCounts(context.Library) : MainGroupCounts(context);
            if (counted.Count == 0) return new List<PanelGroup>();
            var bookIds = counted.Select(c => c.BookId).Distinct().ToList();
            // The commentator with no line here gets a one-row "no text" group in its section (the
            // section its labels name), placed by the same order; at the top when its section is unknown.
            bool withPlaceholder = pinned is { BookId: > 0 } && !bookIds.Contains(pinned.BookId);
            var factIds = withPlaceholder ? bookIds.Append(pinned!.BookId).ToList() : bookIds;
            var facts = new CommentaryBookFacts(BookFactsAcrossLibraries(factIds));

            // A book's linked types (every group of it not from the reverse lookup), as the full list had them.
            var linkedTypes = counted.Where(c => c.Canon != "SOURCE" || c.FirstDir < 2)
                .OrderBy(c => c.FirstDir).ThenBy(c => c.BookId)
                .GroupBy(c => c.BookId)
                .ToDictionary(g => g.Key, g => g.Select(c => c.Canon).Distinct().ToList());
            // Ties in the order keep the order the full list met the books in: forward links, then
            // links pointing back, then base texts, each by book id.
            var entries = counted.OrderBy(c => c.FirstDir).ThenBy(c => c.BookId).Select(c =>
            {
                var book = facts.Get(c.BookId);
                return new ListEntry
                {
                    BookId = c.BookId,
                    Title = TitleOf(book, c.BookId),
                    FullTitle = FullTitleOf(book, c.BookId),
                    ConnectionTypes = c.Canon == "SOURCE" && c.FirstDir == 2 ? new List<string> { "SOURCE" } : linkedTypes.GetValueOrDefault(c.BookId) ?? new List<string> { c.Canon },
                    Category = book?.Category ?? SeforimDbBookCommentaryCategory.OtherCategory,
                    TreeOrder = book?.TreeOrder ?? 999999,
                    PrimaryType = c.Canon,
                    LineCount = c.LineCount,
                    Triples = c.Triples,
                };
            }).ToList();
            ListEntry? placeholder = null;
            if (withPlaceholder)
            {
                placeholder = PlaceholderEntry(pinned!, facts.Get(pinned!.BookId));
                entries.Add(placeholder);
            }
            var groups = OrderCommentaryEntries(entries).Select(ToPanelGroup).ToList();
            if (placeholder != null && placeholder.PrimaryType == "")
                groups.Insert(0, new PanelGroup { BookId = placeholder.BookId, LineCount = 1, Placeholder = true, Title = placeholder.Title, FullTitle = placeholder.FullTitle, Path = placeholder.Title });
            return groups;
        }

        private static string TitleOf(CommentaryBookFacts.Facts? book, int bookId) =>
            !string.IsNullOrEmpty(book?.Title) ? CommentaryDisplayTitle(book!.Title) : bookId.ToString();

        /// <summary>The book's title as it is ("X al Y"), for where there is room for it.</summary>
        private static string FullTitleOf(CommentaryBookFacts.Facts? book, int bookId) =>
            !string.IsNullOrEmpty(book?.Title) ? book!.Title : bookId.ToString();

        private static ListEntry PlaceholderEntry(CommentaryPinnedRef pinned, CommentaryBookFacts.Facts? book)
        {
            string? type = TypeOfSectionLabel(pinned.SectionLabel);
            return new ListEntry
            {
                BookId = pinned.BookId,
                Title = TitleOf(book, pinned.BookId),
                FullTitle = FullTitleOf(book, pinned.BookId),
                ConnectionTypes = type != null ? new List<string> { type } : new List<string>(),
                Category = !string.IsNullOrEmpty(pinned.SubSectionLabel) ? pinned.SubSectionLabel : book?.Category ?? SeforimDbBookCommentaryCategory.OtherCategory,
                TreeOrder = book?.TreeOrder ?? 999999,
                PrimaryType = type ?? "",
                LineCount = 1,
                Placeholder = true,
            };
        }

        /// <summary>A group as counted: its book, canonical type, line count, the lowest direction
        /// it was met in (main library), and (extra library) the triples it is made of.</summary>
        private sealed record CountedGroup(int BookId, string Canon, int LineCount, int FirstDir, List<ExternalLinkGroupKey> Triples);

        private List<CountedGroup> MainGroupCounts(CommentaryReadContext context) =>
            ReadCommentaryGroupCounts(context.LineIds, context.BookId, context.FromIndex, context.ToIndex,
                    context.TypeMap, context.Catalog, context.DependantTypeIds)
                .Select(c => new CountedGroup(c.BookId, c.Canon, c.LineCount, c.FirstDir, new List<ExternalLinkGroupKey>()))
                .Concat(BackLinkGroupCounts(context))
                .ToList();

        /// <summary>
        /// An extra library's groups: its counts per (target source, title, type) aggregated in SQL,
        /// only those distinct titles resolved to books, then (book, canonical type) groups. A group
        /// made of several triples (two titles naming one book, FOOTNOTES and COMMENTARY) is counted
        /// again in SQL as one, so its count has no line twice.
        /// </summary>
        private List<CountedGroup> LibraryGroupCounts(LibrarySelection library)
        {
            var counts = library.Reader.ReadExternalLinkGroupCounts(library.LocalBookId, library.LineIndexes, library.From, library.To);
            var byGroup = new Dictionary<(int, string), (List<ExternalLinkGroupKey> Triples, int Count)>();
            var order = new List<(int, string)>();
            foreach (var (key, count) in counts)
            {
                string? canon = CanonicalExternalConnectionType(key.ConnectionType);
                if (canon == null) continue;
                int book = ResolveExternalTargetBook(library.Slot, key.TargetSource, key.TargetTitle).BookId;
                if (book == 0) continue;
                if (!byGroup.TryGetValue((book, canon), out var group)) { group = (new List<ExternalLinkGroupKey>(), 0); order.Add((book, canon)); }
                group.Triples.Add(key);
                byGroup[(book, canon)] = (group.Triples, group.Count + count);
            }
            return order.Select(k =>
            {
                var (triples, count) = byGroup[k];
                if (triples.Count > 1)
                    count = library.Reader.ReadExternalLinkGroupCount(library.LocalBookId, library.LineIndexes, library.From, library.To, triples);
                return new CountedGroup(k.Item1, k.Item2, count, 0, triples);
            }).ToList();
        }

        private static PanelGroup ToPanelGroup(OrderedEntry o) => new()
        {
            BookId = o.Entry.BookId,
            Type = o.Entry.PrimaryType,
            LineCount = o.Entry.LineCount,
            Placeholder = o.Entry.Placeholder,
            Title = o.Entry.Title,
            FullTitle = o.Entry.FullTitle,
            Path = o.Path,
            SectionLabel = o.SectionLabel,
            SubSectionLabel = o.SubSectionLabel,
            Category = o.Category,
            ConnectionTypes = o.Entry.ConnectionTypes.ToArray(),
            Triples = o.Entry.Triples,
        };

        /// <summary>The canonical type a section label names; null for none.</summary>
        private static string? TypeOfSectionLabel(string? label) =>
            string.IsNullOrEmpty(label) ? null : PanelSectionTypes.FirstOrDefault(t => string.Equals(SectionLabelFor(t), label, StringComparison.Ordinal));

        /// <summary>The panel's filter: its check tree, and the commentaries printed on the scanned daf.</summary>
        private static bool IsShown(PanelGroup group, CommentaryPanelListRequest request)
        {
            if (request.Filter is { } filter && IsUnchecked(filter, group.SectionLabel, group.SubSectionLabel ?? "", group.BookId)) return false;
            if (!string.IsNullOrEmpty(request.ScannedDafBookTitle) && IsPrintedOnScannedDaf(group.Title, request.ScannedDafBookTitle!)) return false;
            return true;
        }

        /// <summary>The page's isCommentaryBookUnchecked.</summary>
        private static bool IsUnchecked(CommentaryCheckFilter filter, string section, string subSection, int bookId)
        {
            foreach (var book in filter.Books)
                if (book.BookId == bookId) return !book.Checked;
            string subKey = section + "::" + subSection;
            bool? Find(List<CommentaryCheckEntry> entries, string key)
            {
                foreach (var e in entries) if (string.Equals(e.Key, key, StringComparison.Ordinal)) return e.Checked;
                return null;
            }
            bool isChecked = Find(filter.Subsections, subKey) ?? Find(filter.Sections, section) ?? filter.Root ?? true;
            return !isChecked;
        }

        /// <summary>"&lt;commentary&gt; &lt;tractate&gt;" of a commentary the scanned daf prints.</summary>
        private static bool IsPrintedOnScannedDaf(string commentaryTitle, string bookTitle)
        {
            if (string.IsNullOrEmpty(bookTitle) || !commentaryTitle.EndsWith(" " + bookTitle, StringComparison.Ordinal)) return false;
            string name = commentaryTitle.Substring(0, commentaryTitle.Length - bookTitle.Length - 1);
            if (name.EndsWith(' ')) name = name[..^1];
            return PrintedOnTheDaf.Any(p => name == p || name.StartsWith(p + " ", StringComparison.Ordinal));
        }

        /// <summary>The commentator's group: its book in its section, else its book in any.</summary>
        private static int? PinnedGroupIndex(List<PanelGroup> groups, CommentaryPinnedRef pinned)
        {
            int exact = groups.FindIndex(g => g.BookId == pinned.BookId
                && string.Equals(g.SectionLabel, pinned.SectionLabel ?? "", StringComparison.Ordinal)
                && string.Equals(g.SubSectionLabel ?? "", pinned.SubSectionLabel ?? "", StringComparison.Ordinal));
            if (exact >= 0) return exact;
            int byBook = groups.FindIndex(g => g.BookId == pinned.BookId);
            return byBook >= 0 ? byBook : null;
        }

        // ── A window's rows and details ─────────────────────────────────────────────

        /// <summary>The rows of the ranges (ids, no text) and the details of the groups asked for.
        /// <paramref name="known"/>: the list when this command built it.</summary>
        private CommentaryRowsWindow RowsOf(CommentaryReadContext context, List<CommentaryGroupRange> ranges, List<PanelGroup>? known, CommentaryPinnedRef? pinned)
        {
            var answer = new CommentaryRowsWindow();
            if (ranges.Count == 0 || context.Nothing) return answer;

            // Each detailed group's first line (its TOC path, its header's link) and id span.
            var spans = new Dictionary<int, (long First, int FirstIndex, long Min, long Max, int Count)>();
            if (context.Library is { } library)
            {
                var triplesOf = known == null ? LibraryTriples(library) : null;
                foreach (var range in ranges)
                {
                    if (range.Placeholder) { AddPlaceholderRow(answer, range); continue; }
                    var triples = known != null && range.GroupIndex >= 0 && range.GroupIndex < known.Count
                        ? known[range.GroupIndex].Triples
                        : triplesOf!.GetValueOrDefault((range.BookId, range.Type));
                    if (triples == null || triples.Count == 0) continue;
                    int from = Math.Max(0, range.FromPos);
                    var indexes = library.Reader.ReadExternalLinkGroupWindow(library.LocalBookId, library.LineIndexes, library.From, library.To,
                        triples, from, Math.Max(0, range.ToPos - from));
                    // The first line: the header's link and TOC path.
                    int firstIndex = from == 0 && indexes.Count > 0 ? indexes[0]
                        : library.Reader.ReadExternalLinkGroupWindow(library.LocalBookId, library.LineIndexes, library.From, library.To, triples, 0, 1).FirstOrDefault(-1);
                    var ids = LineIdsByIndexesAcrossLibraries(range.BookId, firstIndex >= 0 ? indexes.Append(firstIndex).ToList() : indexes);
                    for (int k = 0; k < indexes.Count; k++)
                        answer.Rows.Add(new CommentaryWindowRow
                        {
                            GroupIndex = range.GroupIndex, Position = from + k,
                            LineId = ids.TryGetValue(indexes[k], out long id) ? id : 0, LineIndex = indexes[k],
                        });
                    if (firstIndex >= 0)
                    {
                        long firstId = ids.TryGetValue(firstIndex, out long f) ? f : 0;
                        spans[range.GroupIndex] = (firstId, firstIndex, firstId, firstId, 1);
                    }
                }
            }
            else
            {
                // An extra library's book linking to these lines: its rows from that library's back-link index.
                foreach (var range in ranges.Where(r => !r.Placeholder && r.BookId >= SeforimDbLibraryId.SmallIdBand))
                {
                    int from = Math.Max(0, range.FromPos);
                    var indexes = BackLinkGroupWindow(context, range.BookId, range.Type, from, Math.Max(0, range.ToPos - from));
                    int firstIndex = from == 0 && indexes.Count > 0 ? indexes[0]
                        : BackLinkGroupWindow(context, range.BookId, range.Type, 0, 1).FirstOrDefault(-1);
                    var ids = LineIdsByIndexesAcrossLibraries(range.BookId, firstIndex >= 0 ? indexes.Append(firstIndex).ToList() : indexes);
                    for (int k = 0; k < indexes.Count; k++)
                        answer.Rows.Add(new CommentaryWindowRow
                        {
                            GroupIndex = range.GroupIndex, Position = from + k,
                            LineId = ids.TryGetValue(indexes[k], out long id) ? id : 0, LineIndex = indexes[k],
                        });
                    if (firstIndex >= 0)
                    {
                        long firstId = ids.TryGetValue(firstIndex, out long f) ? f : 0;
                        spans[range.GroupIndex] = (firstId, firstIndex, firstId, firstId, 1);
                    }
                }
                var wants = ranges.Where(r => !r.Placeholder && !string.IsNullOrEmpty(r.Type) && r.BookId < SeforimDbLibraryId.SmallIdBand)
                    .Select(r => new CommentaryGroupWant(r.BookId, r.Type, Math.Max(0, r.FromPos), Math.Max(0, r.ToPos))).ToList();
                var rows = ReadCommentaryGroupRows(context.LineIds, context.BookId, context.FromIndex, context.ToIndex,
                    context.TypeMap, context.Catalog, context.DependantTypeIds, wants);
                var rangesOf = ranges.Where(r => !r.Placeholder).GroupBy(r => (r.BookId, r.Type)).ToDictionary(g => g.Key, g => g.ToList());
                foreach (var row in rows)
                {
                    if (!rangesOf.TryGetValue((row.BookId, row.Canon), out var asked)) continue;
                    foreach (var range in asked)
                    {
                        if (row.Pos == 0) spans[range.GroupIndex] = (row.LineId, row.LineIndex, row.MinLineId, row.MaxLineId, row.LineCount);
                        if (row.Pos >= range.FromPos && row.Pos < range.ToPos)
                            answer.Rows.Add(new CommentaryWindowRow { GroupIndex = range.GroupIndex, Position = row.Pos, LineId = row.LineId, LineIndex = row.LineIndex });
                    }
                }
                foreach (var range in ranges.Where(r => r.Placeholder)) AddPlaceholderRow(answer, range);
            }

            var withDetails = ranges.Where(r => r.WithDetails).ToList();
            if (withDetails.Count == 0) return answer;
            var groups = known != null
                ? withDetails.Select(r => r.GroupIndex >= 0 && r.GroupIndex < known.Count ? known[r.GroupIndex] : null).ToList()
                : GroupsOfRanges(withDetails, pinned);
            var tocPaths = TocPathsOfSpans(spans.ToDictionary(s => s.Key, s => (s.Value.First, s.Value.Min, s.Value.Max, s.Value.Count)),
                context.SectionMode && context.Library == null);
            var protection = ProtectionOf(groups.Where(g => g != null).Select(g => g!.BookId).ToList());
            for (int i = 0; i < withDetails.Count; i++)
            {
                var range = withDetails[i];
                var group = groups[i];
                if (group == null) continue;
                var details = DetailsOf(range.GroupIndex, group);
                details.TocPath = tocPaths.TryGetValue(range.GroupIndex, out var path) ? path : "";
                details.Protection = protection.TryGetValue(group.BookId, out var p) ? p : null;
                if (spans.TryGetValue(range.GroupIndex, out var span)) details.FirstLineIndex = span.FirstIndex;
                answer.Details.Add(details);
            }
            return answer;
        }

        /// <summary>(book, canonical type) -> its triples, for a list the page holds (counts aggregated in SQL).</summary>
        private Dictionary<(int, string), List<ExternalLinkGroupKey>> LibraryTriples(LibrarySelection library)
        {
            var result = new Dictionary<(int, string), List<ExternalLinkGroupKey>>();
            foreach (var (key, _) in library.Reader.ReadExternalLinkGroupCounts(library.LocalBookId, library.LineIndexes, library.From, library.To))
            {
                string? canon = CanonicalExternalConnectionType(key.ConnectionType);
                if (canon == null) continue;
                int book = ResolveExternalTargetBook(library.Slot, key.TargetSource, key.TargetTitle).BookId;
                if (book == 0) continue;
                if (!result.TryGetValue((book, canon), out var list)) result[(book, canon)] = list = new List<ExternalLinkGroupKey>();
                list.Add(key);
            }
            return result;
        }

        private static void AddPlaceholderRow(CommentaryRowsWindow answer, CommentaryGroupRange range)
        {
            if (range.FromPos <= 0 && range.ToPos > 0)
                answer.Rows.Add(new CommentaryWindowRow { GroupIndex = range.GroupIndex, Position = 0, LineId = -1, LineIndex = -1 });
        }

        private static CommentaryGroupDetails DetailsOf(int index, PanelGroup group) => new()
        {
            GroupIndex = index,
            BookId = group.BookId,
            Type = group.Type,
            BookTitle = group.Title,
            FullTitle = group.FullTitle.Length > 0 ? group.FullTitle : group.Title,
            Path = group.Path,
            ConnectionTypes = group.ConnectionTypes,
            Category = group.Category,
            SectionLabel = group.SectionLabel,
            SubSectionLabel = group.SubSectionLabel,
            LineCount = group.LineCount,
            Placeholder = group.Placeholder,
        };

        /// <summary>The groups of a list the page holds, rebuilt for their details from their books'
        /// facts (ONE batched read), their type, the book's types in the list (the range's
        /// BookTypes) and - for the commentator's "no text" group - the pin it was made for.</summary>
        private List<PanelGroup?> GroupsOfRanges(List<CommentaryGroupRange> ranges, CommentaryPinnedRef? pinned)
        {
            var facts = new CommentaryBookFacts(BookFactsAcrossLibraries(ranges.Select(r => r.BookId).Distinct().ToList()));
            var result = new List<PanelGroup?>(ranges.Count);
            foreach (var range in ranges)
            {
                var book = facts.Get(range.BookId);
                var entry = range.Placeholder && pinned is { } pin && pin.BookId == range.BookId
                    ? PlaceholderEntry(pin, book)
                    : new ListEntry
                    {
                        BookId = range.BookId,
                        Title = TitleOf(book, range.BookId),
                        FullTitle = FullTitleOf(book, range.BookId),
                        ConnectionTypes = range.BookTypes is { Count: > 0 } types ? types : new List<string> { range.Type },
                        Category = book?.Category ?? SeforimDbBookCommentaryCategory.OtherCategory,
                        PrimaryType = range.Type,
                        Placeholder = range.Placeholder,
                    };
                var ordered = OrderCommentaryEntries(new List<ListEntry> { entry });
                result.Add(ordered.Count > 0
                    ? ToPanelGroup(ordered[0])
                    : new PanelGroup { BookId = entry.BookId, Type = range.Type, Title = entry.Title, FullTitle = entry.FullTitle, Path = entry.Title, Placeholder = range.Placeholder, LineCount = 1 });
                result[^1]!.LineCount = range.Placeholder ? 1 : result[^1]!.LineCount;
            }
            return result;
        }

        private Dictionary<int, BookProtection> ProtectionOf(List<int> bookIds)
        {
            var result = new Dictionary<int, BookProtection>();
            var main = bookIds.Where(id => id > 0 && id < SeforimDbLibraryId.SmallIdBand).Distinct().ToList();
            if (main.Count == 0 || !CurrentSchema().HasBookProtectionLevels) return result;
            foreach (var (id, level) in ReadBookProtectionLevels(main))
                if (level > 0) result[id] = BookProtection.ForLevel(level);
            return result;
        }

        /// <summary>
        /// The chapter path of each group: single-line mode (or an extra library's group), the path
        /// of its first line; section mode, the deepest TOC entry covering its lowest and highest
        /// line id, or a lone line's own path.
        /// </summary>
        private Dictionary<int, string> TocPathsOfSpans(Dictionary<int, (long First, long Min, long Max, int Count)> spans, bool sectionMode)
        {
            var lineOfGroup = new Dictionary<int, long>();
            var ranges = new List<SeforimDbLineRangeGroup>();
            foreach (var (key, span) in spans)
            {
                if (!sectionMode || span.Count == 1) { if (span.First > 0) lineOfGroup[key] = span.First; }
                else ranges.Add(new SeforimDbLineRangeGroup(GroupKey: key, FirstLineId: (int)span.Min, LastLineId: (int)span.Max));
            }
            var result = new Dictionary<int, string>();
            if (lineOfGroup.Count > 0)
            {
                var pathOfLine = TocPathOfLines(GetTocPathsForLinesAcrossLibraries(lineOfGroup.Values.Distinct().ToList()));
                foreach (var (key, lineId) in lineOfGroup)
                    if (pathOfLine.TryGetValue(lineId, out var path)) result[key] = path;
            }
            if (ranges.Count > 0)
                foreach (var row in GetEnclosingTocPathForLineRanges(ranges))
                    result.TryAdd(row.GroupKey, row.TocPath);
            return result;
        }
    }
}
