using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The book view's related-books list: every book that stands in a fixed relationship to
    /// the open one (its base texts, targumim, commentaries), plus the commentaries of each of
    /// its base texts. Built on demand when the list is opened; nothing is kept.
    ///
    /// The groups are the commentary panel's static filter groups (the frontend's
    /// buildStaticCommentaryFilterGroups) and the sections are the dropdown's own rules, so a
    /// book sits in the same section, in the same order, as it always did.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        // -- Connection types ------------------------------------------------------

        /// <summary>The link types that make a book DEPEND on another (comment on, translate,
        /// expound it) - the frontend's BASE_TEXT_REVERSE_DB_NAMES. Both directions of the list
        /// use them: forward finds what depends on a book, reverse finds what it depends on.</summary>
        internal static readonly string[] DependantConnectionTypeNames =
            { "COMMENTARY", "SUPER_COMMENTARY", "TARGUM", "MIDRASH", "PARSHANUT", "DIBUR_HAMATCHIL" };

        private static readonly string[] ConnectionTypePriority =
            { "SOURCE", "TARGUM", "COMMENTARY", "EIN_MISHPAT", "MESORAH_HASHAS", "OTHER", "REFERENCE" };

        /// <summary>normalizeConnectionTypeName: DB name -> the canonical type the lists group by.</summary>
        private static string CanonicalConnectionType(string dbName) => dbName switch
        {
            "SOURCE" => "SOURCE",
            "TARGUM" => "TARGUM",
            // Every text that depends on its base text (comments on, expounds, annotates it).
            "COMMENTARY" or "SUPER_COMMENTARY" or "PARSHANUT" or "MIDRASH"
                or "DIBUR_HAMATCHIL" or "ELUCIDATION" or "EXPLICATION" or "FOOTNOTES" => "COMMENTARY",
            "REFERENCE" or "MISHNAH_IN_TALMUD" => "REFERENCE",
            "EIN_MISHPAT" => "EIN_MISHPAT",
            // Older DBs spell it MESORAH_HASHAS, newer ones MESORAT_HASHAS.
            "MESORAH_HASHAS" or "MESORAT_HASHAS" => "MESORAH_HASHAS",
            _ => "OTHER",
        };

        private static string PrimaryConnectionType(IReadOnlyList<string> types)
        {
            foreach (var type in ConnectionTypePriority)
                if (types.Contains(type)) return type;
            return types.Count > 0 ? types[0] : "OTHER";
        }

        /// <summary>CONNECTION_TYPE_SECTION_LABELS (escaped Hebrew).</summary>
        private static string SectionLabelFor(string canonicalType) => canonicalType switch
        {
            "SOURCE" => "\u05DE\u05E7\u05D5\u05E9\u05E8\u05D9\u05DD",
            "TARGUM" => "\u05EA\u05E8\u05D2\u05D5\u05DE\u05D9\u05DD",
            "COMMENTARY" => "\u05DE\u05E4\u05E8\u05E9\u05D9\u05DD",
            "EIN_MISHPAT" => "\u05E2\u05D9\u05DF \u05DE\u05E9\u05E4\u05D8",
            "MESORAH_HASHAS" => "\u05DE\u05E1\u05D5\u05E8\u05EA \u05D4\u05E9\u05F4\u05E1",
            "OTHER" => "\u05E7\u05E9\u05E8\u05D9\u05DD",
            _ => "\u05E6\u05D9\u05D5\u05E0\u05D9\u05DD",
        };

        internal static List<int> DependantTypeIds(Dictionary<int, string> typeNames) =>
            DependantConnectionTypeNames
                .Select(name => typeNames.FirstOrDefault(kv => kv.Value == name))
                .Where(kv => kv.Value != null)
                .Select(kv => kv.Key)
                .ToList();

        // -- The list --------------------------------------------------------------

        public RelatedBooksList GetRelatedBooks(int bookId)
        {
            // A book of an extra library: the same list, read from that library's own file (its own
            // link / connection_type / category tables) and lifted into the global id space.
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return GetRelatedBooksOfAdditionalLibrary(bookId);
            bool withTreeOrders = EnsureBookTreeOrder();   // before the read: it may write the companion file
            bool storedPairs = RelatedBookPairsReady();     // never waits: starts the build, reads live meanwhile
            using var db = OpenReadSession();
            if (storedPairs && RelatedBookPairsEmbedded) db.StoredRelatedPairsSchema = "main";
            db.UseStoredRelatedPairs = storedPairs;
            var typeNames = db.ReadConnectionTypeNames();
            var dependantTypeIds = DependantTypeIds(typeNames);
            var facts = new CommentaryBookFacts(ids => db.ReadBookFactsData(ids, withTreeOrders));

            var bases = new BaseTextLookup(db, dependantTypeIds);

            // The open book's own groups: what depends on it (by its links, plus every book the
            // library lists as based on it that has no such link), and what it depends on.
            int commentaryTypeId = typeNames.FirstOrDefault(kv => kv.Value == "COMMENTARY").Key;
            var ownForward = db.ReadStaticForward(bookId, dependantTypeIds);
            var ownLinked = new HashSet<int>(ownForward.Select(f => f.Item1));
            foreach (int extra in bases.BooksBasedOn(new[] { bookId }))
                if (extra != bookId && ownLinked.Add(extra)) ownForward.Add((extra, commentaryTypeId));
            var ownGroups = BuildStaticGroups(ownForward, bases.BasesOfOpenBook(bookId), typeNames, facts);

            // Its base texts, once each, in list order.
            var sourceIds = new List<int>();
            foreach (var g in ownGroups)
                if (g.PrimaryType == "SOURCE" && !sourceIds.Contains(g.BookId)) sourceIds.Add(g.BookId);

            // Each base text's own groups. Their base texts are in ONE query for all of them.
            var sourceBases = bases.BasesOf(sourceIds);
            var sourceGroups = sourceIds.ToDictionary(id => id, id =>
            {
                // What depends on the base text by its links, plus every book the library lists
                // as based on it or on one of those (a commentary on its commentary).
                var forward = db.ReadStaticForward(id, dependantTypeIds);
                var direct = bases.BooksBasedOn(new[] { id });
                var listed = direct.Concat(bases.BooksBasedOn(direct)).Distinct();
                var linked = new HashSet<int>(forward.Select(f => f.Item1));
                foreach (int extra in listed)
                    if (extra != id && !linked.Contains(extra)) forward.Add((extra, commentaryTypeId));
                return BuildStaticGroups(forward, sourceBases[id], typeNames, facts);
            });

            // The primary base of every book in those groups - again ONE query - so a book
            // that merely cites the base text (Rif Shabbat in Berachot's list) is dropped.
            var memberIds = sourceGroups.Values.SelectMany(gs => gs.Select(g => g.BookId)).Distinct().ToList();
            var memberBases = bases.BasesOf(memberIds, primaryOnly: true);

            // Parallel works (Tur <-> Shulchan Aruch): enough RELATED links, same top category.
            var parallel = db.ReadParallelWorkBooks(bookId)
                .Where(p => p.LinkCount >= ParallelWorkMinLinks)
                .Select(p => p.BookId)
                .ToList();
            facts.Load(parallel);
            var parallelBooks = parallel
                .Select(id => (id, Title: facts.Get(id)?.Title))
                .Where(p => !string.IsNullOrEmpty(p.Title))
                .Select(p => (p.id, p.Title!))
                .ToList();

            return BuildSections(bookId, ownGroups, parallelBooks, sourceIds, sourceGroups, memberBases);
        }

        /// <summary>Fewer RELATED links than this between two books is a passing citation, not a
        /// parallel work (Shulchan Aruch OC has 16 with Ben Ish Chai, 698 with the Tur).</summary>
        private const int ParallelWorkMinLinks = 20;

        /// <summary>The parallel-works section's label (escaped Hebrew: "חיבורים מקבילים").
        /// The frontend matches it to show its own caption.</summary>
        internal const string ParallelWorksLabel =
            "\u05D7\u05D9\u05D1\u05D5\u05E8\u05D9\u05DD \u05DE\u05E7\u05D1\u05D9\u05DC\u05D9\u05DD";

        /// <summary>The dropdown's sections: the open book's base texts, its parallel works, its other
        /// groups by category, then one section per base text with that text's commentaries.</summary>
        private static RelatedBooksList BuildSections(
            int bookId, List<StaticGroup> ownGroups, List<(int BookId, string Title)> parallelBooks, List<int> sourceIds,
            Dictionary<int, List<StaticGroup>> sourceGroups, Dictionary<int, List<int>> memberBases)
        {
            var sections = new List<RelatedBooksSection>();
            var byLabel = new Dictionary<string, RelatedBooksSection>();
            var seen = new HashSet<int>();

            foreach (var group in ownGroups)
            {
                string label = !string.IsNullOrEmpty(group.SubSectionLabel) ? group.SubSectionLabel! : group.SectionLabel;
                if (!byLabel.TryGetValue(label, out var section))
                {
                    section = new RelatedBooksSection { Label = label };
                    byLabel[label] = section;
                    sections.Add(section);
                }
                if (!seen.Add(group.BookId)) continue;
                section.Books.Add(new RelatedBook
                {
                    BookId = group.BookId,
                    Title = group.Title,
                    IsBaseText = group.PrimaryType == "SOURCE",
                });
            }

            // Parallel works go right after the base texts (first when there are none). Filled last:
            // a book already in one of the open book's own groups stays there.
            var parallelSection = new RelatedBooksSection { Label = ParallelWorksLabel };
            foreach (var (id, title) in parallelBooks)
                if (seen.Add(id))
                    parallelSection.Books.Add(new RelatedBook { BookId = id, Title = CommentaryDisplayTitle(title) });
            bool hasBaseTexts = ownGroups.Count > 0 && ownGroups[0].PrimaryType == "SOURCE";
            sections.Insert(hasBaseTexts ? 1 : 0, parallelSection);

            // The base texts' commentaries come after the open book's own groups: only the
            // open book's own commentaries lead the list.
            foreach (int sourceId in sourceIds)
            {
                var groups = sourceGroups[sourceId];
                int? PrimaryBase(int id) => memberBases.TryGetValue(id, out var list) && list.Count > 0 ? list[0] : null;
                // loadOwnCommentaryGroups: a book whose own primary base is another book is a
                // citation, not a commentary - unless that base is itself on this source.
                var onSource = new HashSet<int>(groups.Where(g => PrimaryBase(g.BookId) == sourceId).Select(g => g.BookId));

                var section = new RelatedBooksSection
                {
                    CommentariesOfBookId = sourceId,
                    CommentariesOfTitle = OwnGroupTitle(ownGroups, sourceId),
                };
                foreach (var group in groups)
                {
                    int? baseBookId = PrimaryBase(group.BookId);
                    if (!(baseBookId == null || baseBookId == sourceId || onSource.Contains(baseBookId.Value))) continue;
                    if (group.BookId == bookId || seen.Contains(group.BookId)) continue;
                    if (group.PrimaryType == "SOURCE") continue;
                    seen.Add(group.BookId);
                    section.Books.Add(new RelatedBook
                    {
                        BookId = group.BookId,
                        Title = group.Title,
                        ViaSourceBookId = sourceId,
                        ChainBaseBookId = baseBookId != null && baseBookId != sourceId ? baseBookId : null,
                    });
                }
                sections.Add(section);
            }

            return new RelatedBooksList { Sections = sections.Where(s => s.Books.Count > 0).ToList() };
        }

        private static string OwnGroupTitle(List<StaticGroup> groups, int bookId)
        {
            foreach (var g in groups)
                if (g.BookId == bookId && g.PrimaryType == "SOURCE") return g.Title;
            return bookId.ToString();
        }

        // -- Static groups (buildStaticCommentaryFilterGroups) ---------------------

        private sealed class StaticGroup
        {
            public int BookId;
            public string Title = "";
            public string SectionLabel = "";
            public string? SubSectionLabel;
            public string PrimaryType = "";
            public string Category = "";
            public List<string> ConnectionTypes = new();
        }

        private sealed class GroupEntry
        {
            public int BookId;
            public string Title = "";
            public string Category = "";
            public int TreeOrder;
            public string PrimaryType = "";
            public List<string> ConnectionTypes = new();
        }

        private static List<StaticGroup> BuildStaticGroups(
            List<(int TargetBookId, int TypeId)> forwardRows, List<int> reverseBookIds,
            Dictionary<int, string> typeNames, CommentaryBookFacts facts)
        {
            if (forwardRows.Count == 0 && reverseBookIds.Count == 0) return new List<StaticGroup>();

            // Every book of this list, in a few queries.
            facts.Load(reverseBookIds.Concat(forwardRows.Select(f => f.TargetBookId)));

            GroupEntry Entry(int id, List<string> types)
            {
                var book = facts.Get(id);
                return new GroupEntry
                {
                    BookId = id,
                    Title = !string.IsNullOrEmpty(book?.Title) ? CommentaryDisplayTitle(book!.Title) : id.ToString(),
                    Category = book?.Category ?? SeforimDbBookCommentaryCategory.OtherCategory,
                    TreeOrder = book?.TreeOrder ?? 999999,
                    PrimaryType = PrimaryConnectionType(types),
                    ConnectionTypes = types,
                };
            }

            var entries = new List<GroupEntry>();
            foreach (int id in reverseBookIds) entries.Add(Entry(id, new List<string> { "SOURCE" }));

            var typesByBook = new Dictionary<int, List<string>>();
            var bookOrder = new List<int>();
            foreach (var (target, typeId) in forwardRows)
            {
                if (!typesByBook.TryGetValue(target, out var types))
                {
                    typesByBook[target] = types = new List<string>();
                    bookOrder.Add(target);
                }
                string canonical = CanonicalConnectionType(typeNames.TryGetValue(typeId, out var n) ? n : typeId.ToString());
                if (!types.Contains(canonical)) types.Add(canonical);
            }
            foreach (int id in bookOrder) entries.Add(Entry(id, typesByBook[id]));

            // buildCommentaryGroupsFromEntries
            var result = new List<StaticGroup>();
            void AddFlat(string type)
            {
                string label = SectionLabelFor(type);
                foreach (var e in entries.Where(e => e.PrimaryType == type).OrderBy(e => e.TreeOrder))
                    result.Add(new StaticGroup
                    {
                        BookId = e.BookId, Title = e.Title, SectionLabel = label, PrimaryType = type,
                        Category = e.Category, ConnectionTypes = e.ConnectionTypes,
                    });
            }
            void AddMergedByCategory(string type)
            {
                string label = SectionLabelFor(type);
                var byCategory = new List<(string Category, List<GroupEntry> Items)>();
                foreach (var e in entries.Where(e => e.PrimaryType == type))
                {
                    int at = byCategory.FindIndex(c => c.Category == e.Category);
                    if (at < 0) byCategory.Add((e.Category, new List<GroupEntry> { e }));
                    else byCategory[at].Items.Add(e);
                }
                foreach (var (category, items) in byCategory.OrderBy(c => SeforimDbBookCommentaryCategory.Rank(c.Category)))
                    foreach (var e in items.OrderBy(e => e.TreeOrder))
                        result.Add(new StaticGroup
                        {
                            BookId = e.BookId, Title = e.Title, SectionLabel = label,
                            SubSectionLabel = category, PrimaryType = type,
                            Category = category, ConnectionTypes = e.ConnectionTypes,
                        });
            }
            AddFlat("SOURCE");
            AddFlat("TARGUM");
            AddMergedByCategory("COMMENTARY");
            AddFlat("EIN_MISHPAT");
            AddMergedByCategory("OTHER");
            AddFlat("REFERENCE");
            return result;
        }

        private static readonly Regex AlWord = new("\\s+\u05E2\u05DC\\s+", RegexOptions.CultureInvariant);

        /// <summary>commentaryDisplayTitle: "X al Y" shown as "X Y" (first occurrence only).</summary>
        internal static string CommentaryDisplayTitle(string title)
        {
            string shown = AlWord.Replace(title, " ", 1).Trim();
            return shown.Length > 0 ? shown : title;
        }
    }
}
