namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// SQL for the seforim (Torah library) database, and nothing else.
    ///
    /// This is the ONE database in Core with its SQL in a file of its own. Everywhere else the
    /// statements sit as consts at the top of the queries file, where they read beside their
    /// caller; here there are nearly four hundred lines of them, and inlining that would bury
    /// the code around it. The frontend splits the same way (queries.sql.ts / seforimDb.ts).
    ///
    /// The SQL belongs to the DATABASE, not to a feature — so the catalog indexer's statements
    /// live here too, rather than beside the catalog code that runs them.
    ///
    /// Add new SQL here; add the method that runs it to SeforimDbQueries.
    /// </summary>
    internal static class SeforimDbSqlStrings
    {
        // ── Categories ──────────────────────────────────────────────────────────────

        /// <summary>Sibling order within a level: orderIndex, except that a NEGATIVE orderIndex
        /// sorts AFTER every non-negative one. The library marks its "mefarshim" subfolders with
        /// -5 — a commentaries folder belongs below the text it comments on, not above it (the
        /// Otzaria app reads the sign the same way). Shared by the browse query and the
        /// tree-order query so the catalog view and every ranking agree.</summary>
        private const string CategorySiblingOrder = "CASE WHEN orderIndex < 0 THEN 1 ELSE 0 END, orderIndex";

        // ── Books ────────────────────────────────────────────────────────────────────

        /// <summary>Single book by id — totalLines for virtual-scroll init + has* flags for the toolbar,
        /// and whether it is a commentary (clean text's heading rule). Older libraries lack
        /// <c>dependenceType</c>.</summary>
        /// <summary>The column when the library has it, else a constant 0 (capability gating).</summary>
        private static string BookColumnOrZero(SeforimDbSchema schema, string column) =>
            schema.BookHas(column) ? column : "0";

        internal static string GetBookById(SeforimDbSchema schema) => $@"
            SELECT {BookColumnOrZero(schema, "totalLines")}, {BookColumnOrZero(schema, "hasTeamim")},
                   {BookColumnOrZero(schema, "hasTargumConnection")}, {BookColumnOrZero(schema, "hasReferenceConnection")}, {BookColumnOrZero(schema, "hasSourceConnection")},
                   {BookColumnOrZero(schema, "hasCommentaryConnection")}, {BookColumnOrZero(schema, "hasOtherConnection")},
                   {(schema.BookHasDependenceType ? "dependenceType = 'commentary'" : "0")} AS isCommentary,
                   title, categoryId
            FROM book
            WHERE id = @id";

        /// <summary>The file of a book the library holds no text of. A 'link'/'url' book is a web address,
        /// not a file (Otzaria's Book.isFileBacked). One row by key and one probe of the line index.</summary>
        internal const string GetBookSourceFile = @"
            SELECT filePath
            FROM book
            WHERE id = @bookId AND trim(COALESCE(filePath, '')) <> ''
              AND lower(COALESCE(fileType, 'txt')) NOT IN ('link', 'url')
              AND NOT EXISTS (SELECT 1 FROM line WHERE bookId = @bookId)";

        // ── Lines ─────────────────────────────────────────────────────────────────

        /// <summary>The summed character count of a book's lines [@fromIndex, @toIndex): one stretch's
        /// weight for the reader's flow layout. An indexed range read (idx_line_book_index), at most
        /// @maxRows rows; never the whole book.</summary>
        public const string GetLineCharSum = @"
            SELECT COALESCE(SUM(charCount), 0)
            FROM (SELECT charCount FROM line
                  WHERE bookId = @bookId AND lineIndex >= @fromIndex AND lineIndex < @toIndex
                  ORDER BY lineIndex LIMIT @maxRows)";

        /// <summary>A book's first line whose heRef ends with @suffix (exact compare).</summary>
        public const string FindLineByHeRefSuffix = @"
            SELECT lineIndex
            FROM line
            WHERE bookId = @bookId AND heRef IS NOT NULL
              AND substr(heRef, -length(@suffix)) = @suffix
            ORDER BY lineIndex
            LIMIT 1";

        /// <summary>The ids of a book's lines in [from, to) by lineIndex — no text.</summary>
        public const string GetLineIds = @"
            SELECT lineIndex, id
            FROM line
            WHERE bookId = @bookId AND lineIndex >= @fromIndex AND lineIndex < @toIndex
            ORDER BY lineIndex";

        /// <summary>Up to @limit lines from lineIndex @fromIndex on. A lineIndex range, not
        /// OFFSET: OFFSET walks every skipped row (72 ms deep in a big book, 1.7 ms this way).</summary>
        public static string GetLinesPaged(SeforimDbSchema schema) => $@"
            SELECT l.id, l.lineIndex, {ContentColumn(schema, "l")}
            FROM line l{ContentJoin(schema, "l")}
            WHERE l.bookId = @bookId AND l.lineIndex >= @fromIndex
            ORDER BY l.lineIndex
            LIMIT @limit";

        /// <summary>The lines of a book with lineIndex in [@from, @to] — a search scan reads them.</summary>
        public static string GetLinesInIndexRange(SeforimDbSchema schema) => $@"
            SELECT l.id, l.lineIndex, {ContentColumn(schema, "l")}
            FROM line l{ContentJoin(schema, "l")}
            WHERE l.bookId = @bookId AND l.lineIndex BETWEEN @from AND @to
            ORDER BY l.lineIndex";

        /// <summary>The lines of a book whose lineIndex is in the list — a sparse scan reads them.</summary>
        public static string GetLinesByIndexList(SeforimDbSchema schema, string indexList) => $@"
            SELECT l.id, l.lineIndex, {ContentColumn(schema, "l")}
            FROM line l{ContentJoin(schema, "l")}
            WHERE l.bookId = @bookId AND l.lineIndex IN ({indexList})
            ORDER BY l.lineIndex";

        /// <summary>Lines by id, any books: (id, bookId, lineIndex, content). One statement for a
        /// whole candidate list - the in-book and commentary search's confirm step.</summary>
        public static string GetLinesByIdList(SeforimDbSchema schema, string idList) => $@"
            SELECT l.id, l.bookId, l.lineIndex, {ContentColumn(schema, "l")}
            FROM line l{ContentJoin(schema, "l")}
            WHERE l.id IN ({idList})";

        /// <summary>The book and position of lines by id: (id, bookId, lineIndex). No text is read.</summary>
        public static string GetLineAnchorsByIdList(string idList) =>
            $"SELECT id, bookId, lineIndex FROM line WHERE id IN ({idList})";

        /// <summary>The id of the line at each (bookId, lineIndex): (id, bookId, lineIndex). No text is read.</summary>
        public static string GetLineIdsByBookIndexPairs(string pairList) => $@"
            WITH wanted(b, i) AS (VALUES {pairList})
            SELECT l.id, l.bookId, l.lineIndex FROM wanted w JOIN line l ON l.bookId = w.b AND l.lineIndex = w.i";

        /// <summary>Lines by (bookId, lineIndex) pairs, any books: (id, bookId, lineIndex, content).
        /// Each pair is one seek on idx_line_book_index.</summary>
        public static string GetLinesByBookIndexPairs(SeforimDbSchema schema, string pairList) => $@"
            WITH wanted(b, i) AS (VALUES {pairList})
            SELECT l.id, l.bookId, l.lineIndex, {ContentColumn(schema, "l")}
            FROM wanted w JOIN line l ON l.bookId = w.b AND l.lineIndex = w.i{ContentJoin(schema, "l")}";

        /// <summary>Like <see cref="GetVersionLinesPaged"/>, for lineIndex in a list.</summary>
        public static string GetVersionLinesByIndexList(SeforimDbSchema schema, string indexList) => $@"
            SELECT l.id, l.lineIndex,
                   {C_RawContentExpression(schema, "l")} AS baseContent,
                   vl.content AS versionContent,
                   CASE WHEN l.heRef IS NULL  THEN 0
                        WHEN vl.lineId IS NULL THEN 1
                        WHEN vl.content IS NULL THEN 0
                        ELSE 2 END AS contentSource
            FROM line l{C_ContentJoin(schema, "l")}
            LEFT JOIN version_line vl ON vl.versionId = @versionId AND vl.lineId = l.id
            WHERE l.bookId = @bookId AND l.lineIndex IN ({indexList})
            ORDER BY l.lineIndex";

        /// <summary>Like <see cref="GetVersionLinesPaged"/>, for lineIndex in [@from, @to].</summary>
        public static string GetVersionLinesInIndexRange(SeforimDbSchema schema) => $@"
            SELECT l.id, l.lineIndex,
                   {C_RawContentExpression(schema, "l")} AS baseContent,
                   vl.content AS versionContent,
                   CASE WHEN l.heRef IS NULL  THEN 0
                        WHEN vl.lineId IS NULL THEN 1
                        WHEN vl.content IS NULL THEN 0
                        ELSE 2 END AS contentSource
            FROM line l{C_ContentJoin(schema, "l")}
            LEFT JOIN version_line vl ON vl.versionId = @versionId AND vl.lineId = l.id
            WHERE l.bookId = @bookId AND l.lineIndex BETWEEN @from AND @to
            ORDER BY l.lineIndex";

        // ── TOC ───────────────────────────────────────────────────────────────────

        /// <summary>All TOC entries for a book, flat — the frontend builds the tree in memory.</summary>
        public const string GetAllTocEntries = @"
            SELECT te.id, te.parentId, te.level, te.lineId, te.hasChildren,
                   tt.text, l.lineIndex
            FROM tocEntry te
            JOIN tocText tt ON tt.id = te.textId
            LEFT JOIN line l ON l.id = te.lineId
            WHERE te.bookId = @bookId
            ORDER BY te.id";

        /// <summary>A book's TOC entries titled exactly @title (id, line): idx_toc_text, then the entries of that title.</summary>
        public const string FindTocEntriesByExactTitle = @"
            SELECT te.id, l.lineIndex
            FROM tocText tt
            JOIN tocEntry te ON te.textId = tt.id AND te.bookId = @bookId
            JOIN line l ON l.id = te.lineId
            WHERE tt.text = @title
            ORDER BY l.lineIndex
            LIMIT 50";

        /// <summary>The title of the book's TOC entry just before @id in TOC order (idx_toc_book seek), or no row.</summary>
        public const string GetPreviousTocTitle = @"
            SELECT tt.text FROM tocEntry te JOIN tocText tt ON tt.id = te.textId
            WHERE te.bookId = @bookId AND te.id < @id
            ORDER BY te.id DESC LIMIT 1";

        /// <summary>The title of the book's TOC entry just after @id in TOC order (idx_toc_book seek), or no row.</summary>
        public const string GetNextTocTitle = @"
            SELECT tt.text FROM tocEntry te JOIN tocText tt ON tt.id = te.textId
            WHERE te.bookId = @bookId AND te.id > @id
            ORDER BY te.id LIMIT 1";

        /// <summary>All alt_toc structures for a book.</summary>
        public const string GetAltTocStructures = @"
            SELECT id, key, title, heTitle
            FROM alt_toc_structure
            WHERE bookId = @bookId
            ORDER BY id";

        /// <summary>
        /// The book's "Seifim" alt structure when it can be merged into the main TOC as one more
        /// level (see SeforimDbQueries.GetAllTocEntries) - no row otherwise. Merged only when EVERY
        /// parent in it (a siman) passes: a main-TOC entry on the same line with the same text and
        /// no children of its own, and every child (a seif) is a leaf on a line from that entry
        /// up to the next main-TOC entry. One failing parent keeps the whole structure as an alt
        /// TOC, so a merge is all or nothing.
        /// </summary>
        public const string GetSeifimStructureId = @"
            SELECT id FROM alt_toc_structure WHERE bookId = @bookId AND key = 'Seifim' LIMIT 1";

        /// <summary>1 when a siman's main-TOC twin (same line, same text) already has children -
        /// a main TOC that goes deeper than simanim, so no merge. ~1 ms; runs before the full check,
        /// which would first sort the whole main TOC (~250 ms on a 30k-entry book) to say the same.</summary>
        public const string SeifimTwinHasChildren = @"
            SELECT EXISTS (
              SELECT 1 FROM alt_toc_entry a
              JOIN tocEntry e ON e.lineId = a.lineId AND e.textId = a.textId
              WHERE a.structureId = @structureId AND a.hasChildren = 1
                AND e.bookId = @bookId AND e.hasChildren = 1)";

        /// <summary>1 when the Seifim structure @structureId of book @bookId passes the merge rule
        /// above, else 0. The structure id is a bound parameter, not looked up in the query: as a
        /// CTE value SQLite scanned all of alt_toc_entry (~250 ms) instead of its structureId index.</summary>
        public const string IsSeifimStructureMergeable = @"
            WITH main AS (
              SELECT e.lineId, e.textId, e.hasChildren, l.lineIndex,
                     LEAD(l.lineIndex) OVER (ORDER BY l.lineIndex, e.id) AS nextLineIndex
              FROM tocEntry e LEFT JOIN line l ON l.id = e.lineId
              WHERE e.bookId = @bookId),
            parents AS (
              SELECT a.id, a.lineId, a.textId FROM alt_toc_entry a
              WHERE a.structureId = @structureId AND a.hasChildren = 1)
            SELECT EXISTS (SELECT 1 FROM parents)
              AND NOT EXISTS (
                SELECT 1 FROM parents p WHERE NOT EXISTS (
                  SELECT 1 FROM main m
                  WHERE m.lineId = p.lineId AND m.textId = p.textId AND m.hasChildren = 0
                    AND NOT EXISTS (
                      SELECT 1 FROM alt_toc_entry k LEFT JOIN line kl ON kl.id = k.lineId
                      WHERE k.parentId = p.id
                        AND (k.hasChildren = 1 OR kl.lineIndex IS NULL OR kl.lineIndex < m.lineIndex
                             OR (m.nextLineIndex IS NOT NULL AND kl.lineIndex >= m.nextLineIndex)))))";

        /// <summary>All alt_toc entries for a structure, flat.</summary>
        public const string GetAllAltTocEntries = @"
            SELECT ae.id, ae.parentId, ae.level, ae.lineId, ae.hasChildren,
                   tt.text, l.lineIndex
            FROM alt_toc_entry ae
            JOIN tocText tt ON tt.id = ae.textId
            LEFT JOIN line l ON l.id = ae.lineId
            WHERE ae.structureId = @structureId
            ORDER BY ae.id";

        /// <summary>GetAllAltTocEntries for several structures at once; column 7 = structureId.
        /// Per structure the rows come in the same ae.id order.</summary>
        public static string GetAllAltTocEntriesForStructures(int count) => $@"
            SELECT ae.id, ae.parentId, ae.level, ae.lineId, ae.hasChildren,
                   tt.text, l.lineIndex, ae.structureId
            FROM alt_toc_entry ae
            JOIN tocText tt ON tt.id = ae.textId
            LEFT JOIN line l ON l.id = ae.lineId
            WHERE ae.structureId IN ({InPlaceholders("p", count)})
            ORDER BY ae.id";

        // ── Commentary / links ─────────────────────────────────────────────────────

        /// <summary>A bound list of line ids, @prefix0..@prefixN-1, for "x IN {lineSet}".</summary>
        public static string LineIdList(string prefix, int count) => $"({InPlaceholders(prefix, count)})";

        /// <summary>The lines of book @rangeBookId with lineIndex in [@rangeFrom, @rangeTo), for
        /// "x IN {lineSet}". A section can be 18k lines: binding each id cost SQLite ~1.5 s on
        /// its own, while this selects them from idx_line_book_index; the plans of the queries
        /// using it measured the same or faster than with the bound list on both databases.</summary>
        public const string BookLineRangeIds =
            "(SELECT id FROM line WHERE bookId = @rangeBookId AND lineIndex >= @rangeFrom AND lineIndex < @rangeTo)";

        /// <summary>The end of a link a query shows it from — the numbering of link_suppressed_side.side.</summary>
        public enum LinkSide { Source = 0, Target = 1 }

        /// <summary>Drops links the data says not to show from <paramref name="shownSide"/> (see
        /// SeforimDbSchema.HasLinkSuppressedSide). Empty on databases without the table, so every
        /// link query can append it unconditionally. Expects the link table aliased as `l`.</summary>
        private static string HiddenSideFilter(SeforimDbSchema schema, LinkSide shownSide) => schema.HasLinkSuppressedSide
            ? $@"
              AND NOT EXISTS (SELECT 1 FROM link_suppressed_side ss
                               WHERE ss.linkId = l.id AND ss.side = {(int)shownSide})"
            : "";

        // ── The commentary panel's window (counts per group, then only the rows shown) ──

        /// <summary>
        /// The commentary panel's links of the lines <paramref name="lineSet"/> names (LineIdList with
        /// prefix "p", or BookLineRangeIds), each tagged with the panel group it lands in, as CTEs:
        /// <c>shown(bookId, canon, lineId, lineIndex, dir)</c>. dir 0 = a forward link (the other
        /// book's line is the target), 1 = a link pointing AT the lines (minus the dependant
        /// types; a link is stored once, in Sefaria's alphabetical order, so its direction carries no
        /// meaning), 2 = a base-text line the reverse lookup finds (ReverseLineFilter's rules), always
        /// group SOURCE. canon = the group's canonical connection type: the raw type's canonical name
        /// from the bound map tm(@tm{i} type id, @tc{i} canonical name), or COMMENTARY for a book the
        /// catalogue files as a commentary on this one (@cb{i}). A forward or incoming link whose
        /// canonical type is SOURCE is not shown (SOURCE comes from the reverse lookup only).
        ///
        /// <paramref name="wantCount"/> &gt; 0 adds want(bookId, canon, fromPos, toPos) from
        /// @wb{i}/@wc{i}/@wf{i}/@wt{i} and keeps only those groups' books in every branch, so a
        /// window's rows read no other book's link rows. The dependant types of the reverse lookup
        /// are bound as @c{i} (ReverseLineFilter).
        /// </summary>
        private static string CommentaryShownLinks(SeforimDbSchema schema, string lineSet, int typeMapCount, int catalogCount,
            int dependantCount, int wantCount)
        {
            var sb = new System.Text.StringBuilder("WITH ");
            if (wantCount > 0)
            {
                sb.Append("want(bookId, canon, fromPos, toPos) AS (VALUES ");
                for (int i = 0; i < wantCount; i++)
                    sb.Append(i == 0 ? "" : ", ").Append($"(@wb{i}, @wc{i}, @wf{i}, @wt{i})");
                sb.Append("),\n");
            }
            sb.Append("tm(typeId, canon) AS (VALUES ");
            for (int i = 0; i < typeMapCount; i++)
                sb.Append(i == 0 ? "" : ", ").Append($"(@tm{i}, @tc{i})");
            sb.Append(')');
            string OnlyWanted(string bookColumn) => wantCount > 0 ? $" AND {bookColumn} IN (SELECT bookId FROM want)" : "";
            string Catalog(string bookColumn) => catalogCount > 0 ? $"{bookColumn} IN ({InPlaceholders("cb", catalogCount)})" : "0";
            string forwardIndex = schema.LinkHasTargetLineIndex ? "l.targetLineIndex" : "ln.lineIndex";
            string forwardJoin = schema.LinkHasTargetLineIndex ? "" : " JOIN line ln ON ln.id = l.targetLineId";
            sb.Append($@",
            inc AS MATERIALIZED (
                SELECT DISTINCT l.sourceBookId AS bookId, l.connectionTypeId AS typeId, l.sourceLineId AS lineId
                FROM link l
                WHERE l.id IN (SELECT id FROM link WHERE targetLineId IN {lineSet})
                  AND l.sourceBookId != l.targetBookId{OnlyWanted("l.sourceBookId")}
                  AND l.connectionTypeId NOT IN (SELECT ct.id FROM connection_type ct
                                                  WHERE ct.name IN ({DependantConnectionTypeNamesSql})){HiddenSideFilter(schema, LinkSide.Target)}),
            tagged AS (
                SELECT l.targetBookId AS bookId, CASE WHEN {Catalog("l.targetBookId")} THEN 'COMMENTARY' ELSE tm.canon END AS canon,
                       l.targetLineId AS lineId, {forwardIndex} AS lineIndex, 0 AS dir
                FROM link l JOIN tm ON tm.typeId = l.connectionTypeId{forwardJoin}
                WHERE l.sourceLineId IN {lineSet}{OnlyWanted("l.targetBookId")}{HiddenSideFilter(schema, LinkSide.Source)}
                UNION ALL
                SELECT k.bookId, CASE WHEN {Catalog("k.bookId")} THEN 'COMMENTARY' ELSE tm.canon END, k.lineId, ln.lineIndex, 1
                FROM inc k JOIN tm ON tm.typeId = k.typeId JOIN line ln ON ln.id = k.lineId
                UNION ALL
                SELECT DISTINCT l.sourceBookId, 'SOURCE', l.sourceLineId, ln.lineIndex, 2
                FROM link l
                JOIN line ln ON ln.id = l.sourceLineId{ReverseLineFilter(schema, lineSet, dependantCount)}{OnlyWanted("l.sourceBookId")}),
            shown AS (SELECT bookId, canon, lineId, lineIndex, dir FROM tagged WHERE (dir = 2 OR canon != 'SOURCE') AND lineIndex IS NOT NULL)");
            return sb.ToString();
        }

        /// <summary>One row per panel group of the lines: (bookId, canon, line count, the lowest dir
        /// it was seen in, lowest line id, highest line id). Aggregated in SQLite: the link rows
        /// themselves never leave it. See CommentaryShownLinks for the bound parameters.</summary>
        public static string GetCommentaryGroupCounts(SeforimDbSchema schema, string lineSet, int typeMapCount, int catalogCount, int dependantCount) =>
            CommentaryShownLinks(schema, lineSet, typeMapCount, catalogCount, dependantCount, 0) + @"
            SELECT bookId, canon, COUNT(DISTINCT lineId), MIN(dir), MIN(lineId), MAX(lineId)
            FROM shown
            GROUP BY bookId, canon";

        /// <summary>The rows of the wanted groups at positions [fromPos, toPos) - a group's lines are
        /// numbered from 0 by (lineIndex, lineId) - plus each wanted group's position-0 row (its
        /// first line names its TOC path). Each row: (bookId, canon, pos, lineId, lineIndex, the
        /// group's line count, lowest and highest line id). See CommentaryShownLinks.</summary>
        public static string GetCommentaryGroupRows(SeforimDbSchema schema, string lineSet, int typeMapCount, int catalogCount, int dependantCount, int wantCount) =>
            CommentaryShownLinks(schema, lineSet, typeMapCount, catalogCount, dependantCount, wantCount) + @",
            g AS (SELECT s.bookId, s.canon, s.lineId, MIN(s.lineIndex) AS lineIndex FROM shown s
                  WHERE EXISTS (SELECT 1 FROM want w WHERE w.bookId = s.bookId AND w.canon = s.canon)
                  GROUP BY s.bookId, s.canon, s.lineId),
            r AS (SELECT bookId, canon, lineId, lineIndex,
                         ROW_NUMBER() OVER (PARTITION BY bookId, canon ORDER BY lineIndex, lineId) - 1 AS pos,
                         COUNT(*) OVER (PARTITION BY bookId, canon) AS lineCount,
                         MIN(lineId) OVER (PARTITION BY bookId, canon) AS minLineId,
                         MAX(lineId) OVER (PARTITION BY bookId, canon) AS maxLineId
                  FROM g)
            SELECT DISTINCT r.bookId, r.canon, r.pos, r.lineId, r.lineIndex, r.lineCount, r.minLineId, r.maxLineId
            FROM r JOIN want w ON w.bookId = r.bookId AND w.canon = r.canon
            WHERE (r.pos >= w.fromPos AND r.pos < w.toPos) OR r.pos = 0
            ORDER BY r.bookId, r.canon, r.pos";

        /// <summary>Every panel group's runs of consecutive lines: (bookId, canon, first line index,
        /// last line index, position of the first) - a run's lines are consecutive in the book AND in
        /// the group, so a line's position is the run's plus its distance from the run's first line.
        /// What a search over the panel's lines takes, computed in SQLite. See CommentaryShownLinks.</summary>
        public static string GetCommentaryGroupRuns(SeforimDbSchema schema, string lineSet, int typeMapCount, int catalogCount, int dependantCount) =>
            CommentaryShownLinks(schema, lineSet, typeMapCount, catalogCount, dependantCount, 0) + @",
            g AS (SELECT bookId, canon, lineId, MIN(lineIndex) AS lineIndex FROM shown GROUP BY bookId, canon, lineId),
            r AS (SELECT bookId, canon, lineIndex,
                         ROW_NUMBER() OVER (PARTITION BY bookId, canon ORDER BY lineIndex, lineId) - 1 AS pos
                  FROM g)
            SELECT bookId, canon, MIN(lineIndex), MAX(lineIndex), MIN(pos)
            FROM r
            GROUP BY bookId, canon, lineIndex - pos";

        /// <summary>Connection types that make a book DEPEND on another (comment on, translate,
        /// expound a base text). Same list as the frontend's base-text reverse lookup.</summary>
        public static readonly string[] DependantConnectionTypeNames =
            { "COMMENTARY", "SUPER_COMMENTARY", "TARGUM", "MIDRASH", "PARSHANUT", "DIBUR_HAMATCHIL" };

        private static readonly string DependantConnectionTypeNamesSql =
            string.Join(", ", System.Array.ConvertAll(DependantConnectionTypeNames, n => "'" + n + "'"));

        /// <summary>Books the catalogue itself files as commentaries on @bookId: every book shelved
        /// at least TWO folders below the parent of the book's own folder, when that parent is a
        /// work's folder (level >= 2 - "Talmud Bavli / Rishonim / Rosh"). Piskei HaRosh on Bava
        /// Batra sits in "Rosh / Seder Nezikin" (one below "Rosh"), as do the other Rosh volumes;
        /// Pilpula Charifta and Korban Netanel sit in "Rosh / Mefarshim / Pilpula Charifta /
        /// Seder ..." (three below), so they qualify while the work's own volumes do not.
        ///
        /// This is the only place the data says "X comments on the Rosh": the links between them
        /// are type OTHER (see CommentaryShownLinks, dir 1), there is no base-text
        /// row, and no title contains the other. Level 1 is deliberately NOT enough - at that
        /// level the parent is a corpus (Shulchan Aruch, Midrash Rabbah) and every volume in it
        /// would count as a commentary on every other. Depth, not the collective title, tells a
        /// work's volumes from its commentaries because the Zayit database has no
        /// collectiveTitleHe column; on the otzaria database both rules agree for the Rosh.</summary>
        public const string GetCatalogCommentaryBooks = @"
            SELECT sb.id
            FROM book tb
            JOIN category tc ON tc.id = tb.categoryId
            JOIN category pc ON pc.id = tc.parentId
            JOIN category_closure cc ON cc.ancestorId = pc.id
            JOIN category sc ON sc.id = cc.descendantId
            JOIN book sb ON sb.categoryId = sc.id
            WHERE tb.id = @bookId
              AND sb.id != tb.id
              AND pc.level >= 2
              AND sc.level >= pc.level + 2";

        /// <summary>The books GetCatalogCommentaryBooks names that actually link to @bookId (either
        /// direction) - the related-books list adds these as commentaries, since their links are
        /// not of a commentary type and the forward/reverse type-filtered lookups miss them.
        /// The book's linked books are collected ONCE and intersected: a per-candidate EXISTS
        /// cost 0.5-1.6 s on Zayit, whose catalogue yields up to ~570 candidates for one book.
        /// No candidates (the common case: parent folder above level 2) = no link scan at all.</summary>
        public const string GetLinkedCatalogCommentaryBooks = @"
            SELECT cb.id
            FROM (" + GetCatalogCommentaryBooks + @") cb
            WHERE cb.id IN (SELECT l.sourceBookId FROM link l WHERE l.targetBookId = @bookId
                            UNION
                            SELECT l.targetBookId FROM link l WHERE l.sourceBookId = @bookId)";

        /// <summary>Content backfill for a batch of line ids.</summary>
        public static string GetLineContents(SeforimDbSchema schema, int count) =>
            $"SELECT l.id, {ContentColumn(schema, "l")}" +
            $" FROM line l{ContentJoin(schema, "l")}" +
            $" WHERE l.id IN ({InPlaceholders("p", count)})";

        /// <summary>Word-level link anchors (link_anchor, SeforimLibrary schema v2+) for a batch of
        /// source lines. side 0 = the anchor sits in the source line's text. Offsets are visible-char
        /// (HTML tags = 0 chars, each entity = 1 char, everything else — including nikud/te'amim — = 1;
        /// upstream's countVisibleChars convention, verified against real v17 data 2026-07-27).
        /// Guard the call behind a TableExists("link_anchor") probe. Same targetLineIndex variant
        /// split as GetCommentaryLinksForSourceLineRange — schema v2 always has the column, but the
        /// probe, not the schema doc, decides.</summary>
        /// <summary>Inline notes (Otzaria `line_note`, schema 7+) for a batch of lines, in note
        /// order. Guard the call behind a TableExists("line_note") probe.</summary>
        public static string GetLineNotesForLines(int count) => $@"
            SELECT lineId, noteIndex, charPos, hasMarker, body
            FROM line_note
            WHERE lineId IN ({InPlaceholders("p", count)})
            ORDER BY lineId, noteIndex";

        public static string GetWordLinkAnchorsForLines(int count, bool hasTargetLineIndex) => hasTargetLineIndex
            ? $@"
            SELECT l.sourceLineId AS lineId, la.charStart, la.charEnd, la.label,
                   l.targetBookId, l.targetLineId, l.targetLineIndex, l.sourceBookId, b.title
            FROM link l
            JOIN link_anchor la ON la.linkId = l.id AND la.side = 0
            LEFT JOIN book b ON b.id = l.targetBookId
            WHERE l.sourceLineId IN ({InPlaceholders("p", count)})
            ORDER BY l.sourceLineId, la.charStart"
            : $@"
            SELECT l.sourceLineId AS lineId, la.charStart, la.charEnd, la.label,
                   l.targetBookId, l.targetLineId, ln.lineIndex AS targetLineIndex, l.sourceBookId, b.title
            FROM link l
            JOIN link_anchor la ON la.linkId = l.id AND la.side = 0
            JOIN line ln ON ln.id = l.targetLineId
            LEFT JOIN book b ON b.id = l.targetBookId
            WHERE l.sourceLineId IN ({InPlaceholders("p", count)})
            ORDER BY l.sourceLineId, la.charStart";

        /// <summary>Distinct word-link targets (other book id + anchor label) of one book's POINT
        /// anchors: side 0 where it is the link's source, side 1 where it is the target (range citations never render markers), ascending by book
        /// id. Feeds the frontend's per-book fallback treatment ranking (smaller book id =
        /// simpler decoration), its marker visibility dropdown, and its sign-vocabulary guard
        /// (the labels reveal which glyphs the book's printed signs already use, so app-assigned
        /// wrappers never imitate them). Guard behind the link_anchor probe like the query above.
        /// The book's link ids come from the book index alone (covering), link_anchor is probed by
        /// them, and only links WITH an anchor are read from the link table: reading every link row
        /// first cost 677 ms cold / 135 ms warm on בראשית (114k links, no anchor), this 159 / 84 ms,
        /// same rows (issue #403, .github/scripts/seforim-db-probe.py).</summary>
        public static string GetWordLinkAnchorTargetsForBook(SeforimDbSchema schema) => $@"
            SELECT l.targetBookId AS otherBookId, la.label, b.title
            FROM link_anchor la
            JOIN link l ON l.id = la.linkId
            LEFT JOIN book b ON b.id = l.targetBookId
            WHERE la.side = 0 AND la.linkId IN (SELECT id FROM link WHERE sourceBookId = @bookId)
              AND (la.charEnd IS NULL OR la.charEnd <= la.charStart){HiddenSideFilter(schema, LinkSide.Source)}
            UNION
            SELECT l.sourceBookId, la.label, b.title
            FROM link_anchor la
            JOIN link l ON l.id = la.linkId
            LEFT JOIN book b ON b.id = l.sourceBookId
            WHERE la.side = 1 AND la.linkId IN (SELECT id FROM link WHERE targetBookId = @bookId)
              AND l.sourceBookId != l.targetBookId
              AND (la.charEnd IS NULL OR la.charEnd <= la.charStart){HiddenSideFilter(schema, LinkSide.Target)}
            ORDER BY otherBookId";

        /// <summary>The word anchors a link keeps on its TARGET line (link_anchor side 1) for a
        /// batch of lines - the printed signs inside a commentary that point back at its base
        /// text (Magen Avraham's letters -> Shulchan Aruch). Same row shape as
        /// GetWordLinkAnchorsForLines, from the other end: "target" columns hold the link's SOURCE
        /// line (what the hover shows), the book columns are swapped. Otzaria reads both ends
        /// (displayedSide 1 in its inverse query). Same-book links are left to the forward query.
        /// Driven from the link ids in the target-line index (covering) into link_anchor, so only
        /// links with an anchor are read from the link table: 200 lines of בראשית have 30k incoming
        /// links and none an anchor - 923 ms cold / 128 ms warm before, 109 / 20 ms this way, same
        /// rows (issue #403, .github/scripts/seforim-db-probe.py).</summary>
        public static string GetIncomingWordLinkAnchorsForLines(SeforimDbSchema schema, int count) => $@"
            SELECT l.targetLineId AS lineId, la.charStart, la.charEnd, la.label,
                   l.sourceBookId AS targetBookId, l.sourceLineId AS targetLineId,
                   sl.lineIndex AS targetLineIndex, l.targetBookId AS sourceBookId, b.title
            FROM link_anchor la
            JOIN link l ON l.id = la.linkId
            JOIN line sl ON sl.id = l.sourceLineId
            LEFT JOIN book b ON b.id = l.sourceBookId
            WHERE la.side = 1 AND la.linkId IN (SELECT id FROM link WHERE targetLineId IN ({InPlaceholders("p", count)}))
              AND l.sourceBookId != l.targetBookId{HiddenSideFilter(schema, LinkSide.Target)}
            ORDER BY l.targetLineId, la.charStart";

        /// <summary>All connection type ids and names.</summary>
        public const string GetAllConnectionTypes = "SELECT id, name FROM connection_type";

        /// <summary>Default commentator book ids for a book, by ascending position.</summary>
        public const string GetDefaultCommentators = @"
            SELECT commentatorBookId
            FROM default_commentator
            WHERE bookId = @bookId
            ORDER BY position ASC";

        // ── Reverse lookups (source & targum share identical SQL — only the type ids differ) ──

        /// <summary>Reverse lookup: source/targum lines that link TO the given target lines via the
        /// given connection types. A single-element IN handles both the single-line and range cases.</summary>
        public static string GetReverseLineData(SeforimDbSchema schema, int lineCount, int typeCount) => $@"
            SELECT l.sourceBookId, l.sourceLineId, ln.lineIndex, {C_ContentColumn(schema, "ln")}
            FROM link l
            JOIN line ln ON ln.id = l.sourceLineId{C_ContentJoin(schema, "ln")}" + ReverseLineFilter(schema, LineIdList("t", lineCount), typeCount);

        private static string ReverseLineFilter(SeforimDbSchema schema, string lineSet, int typeCount) => $@"
            WHERE l.targetLineId IN {lineSet}
              AND l.connectionTypeId IN ({InPlaceholders("c", typeCount)})
              AND l.sourceBookId != l.targetBookId
              -- Drop lateral citations: a book that merely QUOTES one line of this one is
              -- not its base text. Keep a link only when the data DECLARES the base
              -- relationship (the declared-base column > 0), or both books sit in the same
              -- top-level corpus AND the book being asked about is not itself a base text.
              --
              -- The corpus test alone only catches citations that cross corpora - a responsum
              -- quoting a targum. It says nothing about the commonest case, because a
              -- commentary on a tractate lives in the same corpus as the tractate: without the
              -- isBaseBook guard, every unprovenanced commentary linking into Berachot would
              -- be reported as Berachot's source. A book flagged as a base text has no base
              -- text, so the corpus fallback does not apply to one. The declared branch is
              -- deliberately left alone - if the data asserts the relationship, that outranks
              -- any inference made here.
              AND (
                {schema.DeclaredBaseExpr("l")} > 0
                OR ((SELECT cc.ancestorId FROM book src
                       JOIN category_closure cc ON cc.descendantId = src.categoryId
                       JOIN category c ON c.id = cc.ancestorId AND c.level = 0
                      WHERE src.id = l.sourceBookId)
                  = (SELECT cc.ancestorId FROM book tb
                       JOIN category_closure cc ON cc.descendantId = tb.categoryId
                       JOIN category c ON c.id = cc.ancestorId AND c.level = 0
                      WHERE tb.id = l.targetBookId)
                    AND (SELECT tb2.isBaseBook FROM book tb2 WHERE tb2.id = l.targetBookId) = 0)
              )";

        /// <summary>Reverse lookup: the base text(s) of the given book, best first. A declared base
        /// beats an inferred one, a book flagged as a base text beats one that is not, then catalogue
        /// order, then how much of this book the candidate covers.</summary>
        public static string GetReverseBooks(SeforimDbSchema schema, int typeCount) => $@"
            SELECT l.sourceBookId
            FROM link l
            JOIN book sb ON sb.id = l.sourceBookId
            WHERE l.targetBookId = @bookId
              AND l.connectionTypeId IN ({InPlaceholders("c", typeCount)})
              AND l.sourceBookId != l.targetBookId
              -- Drop lateral citations: a book that merely QUOTES one line of this one is
              -- not its base text. Keep a link only when the data DECLARES the base
              -- relationship (the declared-base column > 0), or both books sit in the same
              -- top-level corpus AND the book being asked about is not itself a base text.
              --
              -- The corpus test alone only catches citations that cross corpora - a responsum
              -- quoting a targum. It says nothing about the commonest case, because a
              -- commentary on a tractate lives in the same corpus as the tractate: without the
              -- isBaseBook guard, every unprovenanced commentary linking into Berachot would
              -- be reported as Berachot's source. A book flagged as a base text has no base
              -- text, so the corpus fallback does not apply to one. The declared branch is
              -- deliberately left alone - if the data asserts the relationship, that outranks
              -- any inference made here.
              AND (
                {schema.DeclaredBaseExpr("l")} > 0
                OR ((SELECT cc.ancestorId FROM book src
                       JOIN category_closure cc ON cc.descendantId = src.categoryId
                       JOIN category c ON c.id = cc.ancestorId AND c.level = 0
                      WHERE src.id = l.sourceBookId)
                  = (SELECT cc.ancestorId FROM book tb
                       JOIN category_closure cc ON cc.descendantId = tb.categoryId
                       JOIN category c ON c.id = cc.ancestorId AND c.level = 0
                      WHERE tb.id = l.targetBookId)
                    AND (SELECT tb2.isBaseBook FROM book tb2 WHERE tb2.id = l.targetBookId) = 0)
              )
            GROUP BY l.sourceBookId
            ORDER BY MAX({schema.DeclaredBaseExpr("l")}) DESC,
                     sb.isBaseBook DESC,
                     sb.orderIndex,
                     COUNT(DISTINCT l.targetLineId) DESC";

        /// <summary>Distinct forward static-filter books for a source book (COMMENTARY/EIN_MISHPAT etc.).</summary>
        public static string GetStaticFilterBooks(int typeCount) => $@"
            SELECT DISTINCT l.targetBookId, l.connectionTypeId
            FROM link l
            WHERE l.sourceBookId = @bookId
              AND l.connectionTypeId IN ({InPlaceholders("c", typeCount)})";

        // ── Commentary navigation ───────────────────────────────────────────────────

        /// <summary>Next (or prev) main-book line, by lineIndex, that links to a given commentary book.</summary>
        public static string GetSectionWithCommentary(bool next) => $@"
            SELECT ln.id, ln.lineIndex
            FROM line ln
            JOIN link lk ON lk.sourceLineId = ln.id
            WHERE ln.bookId = @mainBookId
              AND lk.targetBookId = @commentaryBookId
              AND ln.lineIndex {(next ? ">" : "<")} @lineIndex
            ORDER BY ln.lineIndex {(next ? "ASC" : "DESC")}
            LIMIT 1";

        /// <summary>Of a batch of TOC section ranges, the smallest (next) / largest (prev) sectionStart
        /// that contains a link to the commentary book. Bind: (s0,e0),(s1,e1)…, then main + commentary book.</summary>
        public static string GetTocSectionWithCommentary(int count, bool next)
        {
            var values = new System.Text.StringBuilder();
            for (int i = 0; i < count; i++)
            {
                if (i > 0) values.Append(", ");
                values.Append("(@s").Append(i).Append(", @e").Append(i).Append(')');
            }
            return $@"
            WITH ranges(sectionStart, sectionEnd) AS (VALUES {values})
            SELECT ranges.sectionStart
            FROM ranges
            JOIN line ln ON ln.bookId = @mainBookId AND ln.lineIndex >= ranges.sectionStart AND ln.lineIndex < ranges.sectionEnd
            JOIN link lk ON lk.sourceLineId = ln.id AND lk.targetBookId = @commentaryBookId
            ORDER BY ranges.sectionStart {(next ? "ASC" : "DESC")}
            LIMIT 1";
        }

        /// <summary>Target line id + lineIndex for the first link from a source line to a target book.
        /// A line can link to the same book both as its commentary and by a lateral REFERENCE/OTHER
        /// link to some other place (Berachot 45a links Rashi on 45a AND Rashi on 20b), so the
        /// commentary-shaped links win, then the earliest target line - never the raw row order.</summary>
        public const string GetLinkTargetForSourceLineAndBook = @"
            SELECT lk.targetLineId, ln.lineIndex
            FROM link lk
            JOIN line ln ON ln.id = lk.targetLineId
            LEFT JOIN connection_type ct ON ct.id = lk.connectionTypeId
            WHERE lk.sourceLineId = @sourceLineId
              AND lk.targetBookId = @targetBookId
            ORDER BY CASE WHEN ct.name IN ('COMMENTARY', 'SUPER_COMMENTARY', 'TARGUM') THEN 0 ELSE 1 END,
                     ln.lineIndex
            LIMIT 1";

        // ── TOC paths & line→book/index helpers (search + commentary labels) ─────────

        /// <summary>The TOC entry (and book) each line id sits under.</summary>
        public static string GetTocEntryForLines(int count) => $@"
            SELECT lt.lineId, te.bookId, lt.tocEntryId
            FROM line_toc lt
            JOIN tocEntry te ON te.id = lt.tocEntryId
            WHERE lt.lineId IN ({InPlaceholders("p", count)})
            ORDER BY lt.lineId, lt.tocEntryId";

        /// <summary>Per TOC entry id: the texts of its root and of the heading under the root, the rest of the
        /// path (' '-joined; both null where there is none) and the book's title, which SeforimDbTitleRoot makes the shown path of.</summary>
        public static string GetTocPathsForTocEntries(int count) => $@"
            WITH RECURSIVE ancestors(entryId, bookId, id, parentId, text, depth) AS (
              SELECT te.id, te.bookId, te.id, te.parentId, tt.text, 0
              FROM tocEntry te
              JOIN tocText tt ON tt.id = te.textId
              WHERE te.id IN ({InPlaceholders("e", count)})
              UNION ALL
              SELECT a.entryId, a.bookId, te.id, te.parentId, tt.text, a.depth + 1
              FROM ancestors a
              JOIN tocEntry te ON te.id = a.parentId
              JOIN tocText tt ON tt.id = te.textId
            ),
            ordered AS (
              SELECT a.entryId, a.text, a.depth,
                     MAX(a.depth) OVER (PARTITION BY a.entryId) AS maxDepth,
                     b.title AS bookTitle
              FROM ancestors a
              JOIN book b ON b.id = a.bookId
            )
            SELECT entryId,
                   group_concat(CASE WHEN depth < maxDepth - 1 THEN text END, ' ') AS rest,
                   MAX(CASE WHEN depth = maxDepth - 1 THEN text END) AS underRootText,
                   MAX(CASE WHEN depth = maxDepth THEN text END) AS rootText,
                   MAX(bookTitle) AS bookTitle
            FROM (
              SELECT entryId, text, depth, maxDepth, bookTitle
              FROM ordered
              ORDER BY entryId, depth DESC
            )
            GROUP BY entryId";

        /// <summary>Deepest common-ancestor TOC path covering both endpoints of each (groupKey, first, last)
        /// range, in the same parts as in GetTocPathsForTocEntries.
        /// Bind interleaved triples: (@g0,@f0,@l0),(@g1,@f1,@l1)…</summary>
        public static string GetEnclosingTocPathForLineRanges(int groupCount)
        {
            var values = new System.Text.StringBuilder();
            for (int i = 0; i < groupCount; i++)
            {
                if (i > 0) values.Append(", ");
                values.Append("(@g").Append(i).Append(", @f").Append(i).Append(", @l").Append(i).Append(')');
            }
            return $@"
            WITH
            groups(groupKey, firstLineId, lastLineId) AS (VALUES {values}),
            firstAncestors(groupKey, entryId, parentId, depth) AS (
              SELECT g.groupKey, te.id, te.parentId, 0
              FROM groups g JOIN line_toc lt ON lt.lineId = g.firstLineId JOIN tocEntry te ON te.id = lt.tocEntryId
              UNION ALL
              SELECT fa.groupKey, te.id, te.parentId, fa.depth + 1
              FROM firstAncestors fa JOIN tocEntry te ON te.id = fa.parentId
            ),
            lastAncestors(groupKey, entryId, parentId, depth) AS (
              SELECT g.groupKey, te.id, te.parentId, 0
              FROM groups g JOIN line_toc lt ON lt.lineId = g.lastLineId JOIN tocEntry te ON te.id = lt.tocEntryId
              UNION ALL
              SELECT la.groupKey, te.id, te.parentId, la.depth + 1
              FROM lastAncestors la JOIN tocEntry te ON te.id = la.parentId
            ),
            commonAncestors AS (
              SELECT fa.groupKey, fa.entryId, fa.depth AS firstDepth
              FROM firstAncestors fa JOIN lastAncestors la ON la.groupKey = fa.groupKey AND la.entryId = fa.entryId
            ),
            bestAncestor AS (
              SELECT groupKey, entryId FROM commonAncestors
              WHERE firstDepth = (SELECT MIN(firstDepth) FROM commonAncestors ca2 WHERE ca2.groupKey = commonAncestors.groupKey)
            ),
            pathAncestors(groupKey, entryId, parentId, text, depth, bookId) AS (
              SELECT ba.groupKey, te.id, te.parentId, tt.text, 0, te.bookId
              FROM bestAncestor ba JOIN tocEntry te ON te.id = ba.entryId JOIN tocText tt ON tt.id = te.textId
              UNION ALL
              SELECT pa.groupKey, te.id, te.parentId, tt.text, pa.depth + 1, pa.bookId
              FROM pathAncestors pa JOIN tocEntry te ON te.id = pa.parentId JOIN tocText tt ON tt.id = te.textId
            ),
            ordered AS (
              SELECT pa.groupKey, pa.text, pa.depth, pa.bookId,
                     MAX(pa.depth) OVER (PARTITION BY pa.groupKey) AS maxDepth,
                     b.title AS bookTitle
              FROM pathAncestors pa JOIN book b ON b.id = pa.bookId
            )
            SELECT groupKey, MAX(bookId) AS bookId,
                   group_concat(CASE WHEN depth < maxDepth - 1 THEN text END, ' ') AS rest,
                   MAX(CASE WHEN depth = maxDepth - 1 THEN text END) AS underRootText,
                   MAX(CASE WHEN depth = maxDepth THEN text END) AS rootText,
                   MAX(bookTitle) AS bookTitle
            FROM (
              SELECT groupKey, bookId, text, depth, maxDepth, bookTitle FROM ordered
              ORDER BY groupKey, depth DESC
            )
            GROUP BY groupKey";
        }

        // ── The companion database (a sidecar file of ours, attached as schema "companion") ──────
        // Derived data the library does not ship, kept in the app's own folder and attached to every
        // library connection so SQL can join it like part of the library (SeforimDbQueries.AttachCompanionIfPresent).

        public const string AttachCompanion = "ATTACH DATABASE $path AS companion";
        public const string IsCompanionAttached = "SELECT 1 FROM pragma_database_list WHERE name = 'companion'";

        // ── Additional libraries (extra seforim-shaped files, attached as schema "lib{slot}") ──────

        /// <summary>The path is bound; the alias is built from the integer slot, so it is never text a user typed.</summary>
        public static string AttachLibrary(string alias) => $"ATTACH DATABASE $path AS {alias}";

        public static string DetachLibrary(string alias) => $"DETACH DATABASE {alias}";

        /// <summary>Every key/value of a library file's own schema_meta (update source, version, id).</summary>
        public const string ReadSchemaMetaAll = "SELECT key, value FROM schema_meta";

        /// <summary>1 when the schema is attached on the connection.</summary>
        public const string IsSchemaAttached = "SELECT 1 FROM pragma_database_list WHERE name = @name";

        /// <summary>One row per table of the schema that a library must have to be browsed: book and line.</summary>
        public static string LibraryRequiredTables(string alias) =>
            $"SELECT name FROM {alias}.sqlite_master WHERE type = 'table' AND name IN ('book', 'line')";
        public const string CompanionHasTable = "SELECT 1 FROM companion.sqlite_master WHERE type = 'table' AND name = @t LIMIT 1";

        // ── Stored tree order (companion.book_tree_order, built by SeforimDbBookTreeOrderTable.cs) ──

        public const string BookTreeOrderTableName = "book_tree_order";
        public const string BookTreeOrderStateTableName = "book_tree_order_state";

        /// <summary>What the stored tree order was built from.</summary>
        public const string StoredBookTreeOrderSignature = "SELECT signature FROM companion.book_tree_order_state LIMIT 1";

        /// <summary>Totals over what the tree-order walk reads of the categories (weighted by id, so
        /// swapping two rows' positions changes them).</summary>
        public static string LibraryOrderTotalsOfCategories(bool hasOrderIndex) => $@"
            SELECT COUNT(*), COALESCE(SUM(id), 0), COALESCE(SUM(id * COALESCE(parentId, 0)), 0),
                   {(hasOrderIndex ? "COALESCE(SUM(id * COALESCE(orderIndex, 0)), 0)" : "0")}
            FROM category";

        /// <summary>The same for the books: their category, order and base-text flag.</summary>
        public static string LibraryOrderTotalsOfBooks(bool hasOrderIndex, bool hasIsBaseBook) => $@"
            SELECT COUNT(*), COALESCE(SUM(id), 0), COALESCE(SUM(id * COALESCE(categoryId, 0)), 0),
                   {(hasOrderIndex ? "COALESCE(SUM(id * COALESCE(orderIndex, 0)), 0)" : "0")},
                   {(hasIsBaseBook ? "COALESCE(SUM(id * COALESCE(isBaseBook, 0)), 0)" : "0")}
            FROM book";

        /// <summary>Every book's id, title and category, on the file's OWN connection (unqualified): the
        /// small metadata the added-library filter (SeforimDbLibraryBookFilter.cs) compares.</summary>
        public const string AllBookTitlesAndCategories = "SELECT id, title, categoryId FROM book";

        /// <summary>Run on the companion file's OWN connection (unqualified names): rebuilds its tables.</summary>
        public const string ReplaceBookTreeOrderTables = @"
            DROP TABLE IF EXISTS book_tree_order;
            DROP TABLE IF EXISTS book_tree_order_state;
            CREATE TABLE book_tree_order (bookId INTEGER PRIMARY KEY, treeOrder INTEGER NOT NULL) WITHOUT ROWID;
            CREATE TABLE book_tree_order_state (signature TEXT NOT NULL);";

        public const string InsertBookTreeOrder = "INSERT INTO book_tree_order (bookId, treeOrder) VALUES ($id, $order)";
        public const string InsertBookTreeOrderState = "INSERT INTO book_tree_order_state (signature) VALUES ($signature)";

        // ── Stored folded titles (companion.book_folded_title, built by SeforimDbBookFoldedTitleTable.cs) ──

        public const string BookFoldedTitleTableName = "book_folded_title";
        public const string BookFoldedTitleStateTableName = "book_folded_title_state";

        /// <summary>Which library file (path, size, write time) the stored folded titles were built from.</summary>
        public const string StoredBookFoldedTitleStamp =
            "SELECT libraryPath, libraryLength, libraryTicks FROM companion.book_folded_title_state LIMIT 1";

        /// <summary>Run on the companion file's OWN connection: rebuilds its folded-title tables.</summary>
        public const string ReplaceBookFoldedTitleTables = @"
            DROP TABLE IF EXISTS book_folded_title;
            DROP TABLE IF EXISTS book_folded_title_state;
            CREATE TABLE book_folded_title (foldedTitle TEXT NOT NULL, bookId INTEGER NOT NULL, PRIMARY KEY (foldedTitle, bookId)) WITHOUT ROWID;
            CREATE TABLE book_folded_title_state (libraryPath TEXT NOT NULL, libraryLength INTEGER NOT NULL, libraryTicks INTEGER NOT NULL);";

        public const string InsertBookFoldedTitle = "INSERT OR IGNORE INTO book_folded_title (foldedTitle, bookId) VALUES ($fold, $id)";
        public const string InsertBookFoldedTitleState =
            "INSERT INTO book_folded_title_state (libraryPath, libraryLength, libraryTicks) VALUES ($path, $length, $ticks)";

        /// <summary>The books whose folded title is one of @k0..@k{count-1} (index lookup), with that
        /// folded title, in book order.</summary>
        public static string GetBooksByFoldedTitles(int count)
        {
            var sb = new System.Text.StringBuilder(@"
            SELECT f.foldedTitle, b.id, b.title, b.categoryId
            FROM companion.book_folded_title f JOIN book b ON b.id = f.bookId
            WHERE f.foldedTitle IN (");
            for (int i = 0; i < count; i++) sb.Append(i == 0 ? "@k" : ", @k").Append(i);
            if (count == 0) sb.Append("NULL");
            return sb.Append(") ORDER BY b.orderIndex").ToString();
        }

        // ── Related-book pairs (companion.related_book_*, built by SeforimDbRelatedBookPairs.cs) ──
        // The book-level facts the related-books list reads from the 7M-row link table, stored once
        // per library version so the list never scans links.

        public const string RelatedBookPairTableName = "related_book_pair";
        public const string RelatedBookCoverageTableName = "related_book_coverage";
        public const string RelatedBookCatalogTableName = "related_book_catalog";
        public const string RelatedBookStateTableName = "related_book_state";

        public const string StoredRelatedBookState = "SELECT signature, libraryStamp FROM companion.related_book_state LIMIT 1";

        /// <summary>The related-book tables written INTO the library file itself (its exporter did the
        /// build): checked by name in the main schema, then their state row.</summary>
        internal const string MainHasTable = "SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = @t LIMIT 1";
        internal const string EmbeddedRelatedBookSignature = "SELECT signature FROM main.related_book_state LIMIT 1";

        /// <summary>Build read 1: every (source, target, type) book pair of the given types - its links,
        /// first link id and highest declared-base flag.</summary>
        internal static string RelatedBookPairScan(SeforimDbSchema schema, string typeIdList) => $@"
            SELECT l.sourceBookId, l.targetBookId, l.connectionTypeId, COUNT(*), MIN(l.id), MAX({schema.DeclaredBaseExpr("l")})
            FROM link l
            WHERE l.connectionTypeId IN ({typeIdList})
            GROUP BY l.sourceBookId, l.targetBookId, l.connectionTypeId";

        /// <summary>Build read 2: every book pair with any link at all, either way (for the catalog check).</summary>
        internal const string RelatedBookAnyLinkPairs = "SELECT DISTINCT sourceBookId, targetBookId FROM link";

        /// <summary>Build read 3: per (target, source) pair of the dependant types, the distinct target
        /// lines linked, and those by declared links (BaseCoverageCounts for every pair).</summary>
        internal static string RelatedBookCoverageScan(SeforimDbSchema schema, string typeIdList)
        {
            string bp = schema.DeclaredBaseExpr("l");
            return $@"
                SELECT l.targetBookId, l.sourceBookId, COUNT(DISTINCT l.targetLineId),
                       COUNT(DISTINCT CASE WHEN {bp} > 0 THEN l.targetLineId END)
                FROM link l
                WHERE l.connectionTypeId IN ({typeIdList})
                GROUP BY l.targetBookId, l.sourceBookId";
        }

        /// <summary>Build read 4: GetCatalogCommentaryBooks for every book at once (book, catalogue commentary).</summary>
        internal const string RelatedBookCatalogCandidates = @"
            SELECT tb.id, sb.id
            FROM book tb
            JOIN category tc ON tc.id = tb.categoryId
            JOIN category pc ON pc.id = tc.parentId
            JOIN category_closure cc ON cc.ancestorId = pc.id
            JOIN category sc ON sc.id = cc.descendantId
            JOIN book sb ON sb.categoryId = sc.id
            WHERE sb.id != tb.id
              AND pc.level >= 2
              AND sc.level >= pc.level + 2";

        /// <summary>Run on the companion file's OWN connection: rebuilds its related-book tables.</summary>
        public const string ReplaceRelatedBookTables = @"
            DROP TABLE IF EXISTS related_book_pair;
            DROP TABLE IF EXISTS related_book_coverage;
            DROP TABLE IF EXISTS related_book_catalog;
            DROP TABLE IF EXISTS related_book_state;
            CREATE TABLE related_book_pair (
                sourceBookId INTEGER NOT NULL, targetBookId INTEGER NOT NULL, typeId INTEGER NOT NULL,
                linkCount INTEGER NOT NULL, minLinkId INTEGER NOT NULL, maxDeclared INTEGER NOT NULL,
                PRIMARY KEY (sourceBookId, targetBookId, typeId)) WITHOUT ROWID;
            CREATE INDEX related_book_pair_target ON related_book_pair (targetBookId);
            CREATE TABLE related_book_coverage (
                targetBookId INTEGER NOT NULL, sourceBookId INTEGER NOT NULL,
                lineCount INTEGER NOT NULL, declaredLineCount INTEGER NOT NULL,
                PRIMARY KEY (targetBookId, sourceBookId)) WITHOUT ROWID;
            CREATE TABLE related_book_catalog (
                bookId INTEGER NOT NULL, commentaryBookId INTEGER NOT NULL,
                PRIMARY KEY (bookId, commentaryBookId)) WITHOUT ROWID;
            CREATE TABLE related_book_state (signature TEXT NOT NULL, libraryStamp TEXT NOT NULL);";

        public const string InsertRelatedBookPair =
            "INSERT INTO related_book_pair VALUES ($s, $t, $type, $n, $min, $decl)";
        public const string InsertRelatedBookCoverage =
            "INSERT INTO related_book_coverage VALUES ($t, $s, $lines, $decl)";
        public const string InsertRelatedBookCatalog =
            "INSERT INTO related_book_catalog VALUES ($b, $c)";
        public const string InsertRelatedBookState =
            "INSERT INTO related_book_state VALUES ($signature, $stamp)";

        // The list's reads, from the stored pairs: the same rows, in the same order, as the link-table
        // statements they stand for (StaticForwardBooks, GetLinkedCatalogCommentaryBooks,
        // DeclaredBaseLinkBooks, DependantLinkCountsInto, BaseCoverageCounts, ParallelWorkBooks).

        internal static string StoredStaticForwardBooks(int typeCount, string schema = "companion") => $@"
            SELECT targetBookId, typeId FROM {schema}.related_book_pair
            WHERE sourceBookId = @bookId AND typeId IN ({InPlaceholders("c", typeCount)})
            ORDER BY minLinkId";

        internal static string StoredLinkedCatalogCommentaryBooks(string schema = "companion") => @"
            SELECT cb.id
            FROM (" + GetCatalogCommentaryBooks + @") cb
            WHERE cb.id IN (SELECT commentaryBookId FROM " + schema + @".related_book_catalog WHERE bookId = @bookId)";

        internal static string StoredDeclaredBaseLinkBooks(string bookIdList, string typeIdList, string schema = "companion") => $@"
            SELECT targetBookId, sourceBookId, MAX(maxDeclared)
            FROM {schema}.related_book_pair
            WHERE targetBookId IN ({bookIdList}) AND typeId IN ({typeIdList})
              AND maxDeclared > 0 AND sourceBookId != targetBookId
            GROUP BY targetBookId, sourceBookId";

        internal static string StoredDependantLinkCountsInto(int typeCount, string schema = "companion") => $@"
            SELECT sourceBookId, SUM(linkCount)
            FROM {schema}.related_book_pair
            WHERE targetBookId = @bookId AND typeId IN ({InPlaceholders("c", typeCount)})
              AND sourceBookId != targetBookId
            GROUP BY sourceBookId";

        internal static string StoredBaseCoverageCounts(string targetIdList, string sourceIdList, string schema = "companion") => $@"
            SELECT targetBookId, sourceBookId, lineCount, declaredLineCount
            FROM {schema}.related_book_coverage
            WHERE targetBookId IN ({targetIdList}) AND sourceBookId IN ({sourceIdList})";

        internal static string StoredParallelWorkBooks(string schema = "companion") => $@"
            WITH rel AS (SELECT id FROM connection_type WHERE name = 'RELATED'),
            pairs AS (
                SELECT targetBookId AS b, linkCount AS n FROM {schema}.related_book_pair
                WHERE sourceBookId = @bookId AND typeId = (SELECT id FROM rel)
                UNION ALL
                SELECT sourceBookId, linkCount FROM {schema}.related_book_pair
                WHERE targetBookId = @bookId AND typeId = (SELECT id FROM rel)),
            roots AS (
                SELECT c.id FROM book bk
                JOIN category_closure cc ON cc.descendantId = bk.categoryId
                JOIN category c ON c.id = cc.ancestorId AND c.parentId IS NULL
                WHERE bk.id = @bookId)
            SELECT p.b, SUM(p.n) AS n FROM pairs p
            JOIN book bk ON bk.id = p.b
            JOIN category_closure cc ON cc.descendantId = bk.categoryId
            JOIN category c ON c.id = cc.ancestorId AND c.parentId IS NULL
            WHERE p.b <> @bookId AND c.id IN (SELECT id FROM roots)
            GROUP BY p.b
            ORDER BY n DESC, p.b";

        // ── Which lines have a word-link mark (companion.word_link_line_map, built by SeforimDbWordLinkLineMap.cs) ──

        public const string WordLinkLineMapTableName = "word_link_line_map";
        public const string WordLinkLineMapStateTableName = "word_link_line_map_state";

        /// <summary>Link side and line of every mark (the build's one walk over link_anchor).</summary>
        public const string AllWordLinkAnchorLines = @"
            SELECT la.side, CASE la.side WHEN 0 THEN l.sourceLineId ELSE l.targetLineId END AS lineId
            FROM link_anchor la JOIN link l ON l.id = la.linkId
            WHERE la.side IN (0, 1) AND CASE la.side WHEN 0 THEN l.sourceLineId ELSE l.targetLineId END >= 0";

        /// <summary>Run on the companion file's OWN connection: rebuilds the map's tables.</summary>
        public const string ReplaceWordLinkLineMapTables = @"
            DROP TABLE IF EXISTS word_link_line_map;
            DROP TABLE IF EXISTS word_link_line_map_state;
            CREATE TABLE word_link_line_map (chunk INTEGER NOT NULL, side INTEGER NOT NULL, lines BLOB NOT NULL, PRIMARY KEY (chunk, side)) WITHOUT ROWID;
            CREATE TABLE word_link_line_map_state (signature TEXT NOT NULL, libraryStamp TEXT NOT NULL);";

        public const string InsertWordLinkLineMap = "INSERT INTO word_link_line_map VALUES ($chunk, $side, $lines)";
        public const string InsertWordLinkLineMapState = "INSERT INTO word_link_line_map_state VALUES ($signature, $stamp)";

        /// <summary>The map's rows of the chunks @p0..; no row at all when the map is not of this library
        /// file, one row of nulls when it is and none of the chunks has a mark.</summary>
        public static string StoredWordLinkLineMap(int count) => $@"
            SELECT m.chunk, m.side, m.lines
            FROM companion.word_link_line_map_state s
            LEFT JOIN companion.word_link_line_map m ON m.chunk IN ({InPlaceholders("p", count)})
            WHERE s.signature = @signature AND s.libraryStamp = @stamp";

        // ── Headword index (companion.headword*, built by SeforimDbHeadwordIndex.cs) ─────────────
        // Compressed libraries only: their text cannot be searched with LIKE, so the reference
        // works' headwords are extracted once into the companion. Plain libraries are searched live.

        public const string HeadwordTableName = "headword";
        public const string HeadwordBookTableName = "headword_book";
        public const string HeadwordStateTableName = "headword_state";

        /// <summary>SELECT *: a table left by an older format may lack a column; the reader reads by name.</summary>
        public const string StoredHeadwordState = "SELECT * FROM companion.headword_state LIMIT 1";
        public const string StoredHeadwordBooks = "SELECT bookId, fingerprint FROM companion.headword_book";

        /// <summary>The books of one reference work, by title (LIKE pattern or exact).</summary>
        public static string HeadwordSourceBooks(bool titleIsPattern) =>
            "SELECT id, title FROM book WHERE title " + (titleIsPattern ? "LIKE" : "=") + " @title";

        /// <summary>Per book: line count and totals over the STORED line bytes (no unpacking;
        /// length() of a blob reads only its header), weighted by lineIndex so moved lines count.</summary>
        public static string HeadwordBookFingerprints(SeforimDbSchema schema, int count) =>
            "SELECT l.bookId, COUNT(*), TOTAL(length(" + C_RawContentExpression(schema, "l") + ")), " +
            "TOTAL((l.lineIndex + 1) * length(" + C_RawContentExpression(schema, "l") + "))" +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.bookId IN (" + InPlaceholders("p", count) + ") GROUP BY l.bookId";

        /// <summary>Every line of one book, in order (lineIndex, content).</summary>
        public static string HeadwordBookLines(SeforimDbSchema schema) =>
            "SELECT l.lineIndex, " + C_ContentColumn(schema, "l") +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.bookId = @bookId ORDER BY l.lineIndex";

        /// <summary>Run on the companion file's OWN connection: creates the tables when missing.</summary>
        public const string CreateHeadwordTables = @"
            CREATE TABLE IF NOT EXISTS headword (source TEXT NOT NULL, bookId INTEGER NOT NULL, lineIndex INTEGER NOT NULL, word TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS index_headword_source_word ON headword(source, word);
            CREATE INDEX IF NOT EXISTS index_headword_book ON headword(bookId);
            CREATE TABLE IF NOT EXISTS headword_book (bookId INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS headword_state (signature TEXT NOT NULL, libraryStamp TEXT NOT NULL);";

        /// <summary>Companion connection: drops the headword tables (another library, or a new format - whose
        /// tables may have another shape); <see cref="CreateHeadwordTables"/> then makes them anew.</summary>
        public const string DropHeadwordTables = "DROP TABLE IF EXISTS headword; DROP TABLE IF EXISTS headword_book; DROP TABLE IF EXISTS headword_state;";
        public const string DeleteHeadwordsOfBook = "DELETE FROM headword WHERE bookId = $bookId";
        public const string DeleteHeadwordBook = "DELETE FROM headword_book WHERE bookId = $bookId";
        public const string InsertHeadword = "INSERT INTO headword (source, bookId, lineIndex, word) VALUES ($source, $bookId, $lineIndex, $word)";
        public const string UpsertHeadwordBook = "INSERT OR REPLACE INTO headword_book (bookId, fingerprint) VALUES ($bookId, $fingerprint)";
        public const string ReplaceHeadwordState = "DELETE FROM headword_state; INSERT INTO headword_state (signature, libraryStamp) VALUES ($signature, $libraryStamp)";

        private const string HeadwordLineSelect =
            "SELECT h.word, b.title, l.id, l.bookId, l.lineIndex, ";

        /// <summary>Indexed headword lines of one source at one tier (exact / prefix range / contains).</summary>
        public static string HeadwordLines(SeforimDbSchema schema, string mode) =>
            HeadwordLineSelect + C_ContentColumn(schema, "l") +
            " FROM companion.headword h JOIN book b ON b.id = h.bookId" +
            " JOIN line l ON l.bookId = h.bookId AND l.lineIndex = h.lineIndex" + C_ContentJoin(schema, "l") +
            " WHERE h.source = @source AND " + mode switch
            {
                "prefix" => "h.word > @term AND h.word < @termEnd ORDER BY h.word, b.title, h.lineIndex",
                "contains" => "h.word LIKE @contains ESCAPE '\\' AND h.word NOT LIKE @prefix ESCAPE '\\' ORDER BY h.word, b.title, h.lineIndex",
                _ => "h.word = @term ORDER BY b.title, h.lineIndex",
            } + " LIMIT 50";

        /// <summary>Plain (uncompressed) library: lines of one source's books whose text holds the
        /// term and looks like a headword line. The caller keeps those whose headword matches.</summary>
        /// CROSS JOIN keeps the given books as the outer loop, so only their lines are read
        /// (a plain join let the planner scan the whole line table: ~50 s on a full library).
        public static string HeadwordLinesLive(SeforimDbSchema schema, int bookCount) =>
            "SELECT '', b.title, l.id, l.bookId, l.lineIndex, " + C_ContentColumn(schema, "l") +
            " FROM book b CROSS JOIN line l" + C_ContentJoin(schema, "l") +
            " WHERE b.id IN (" + InPlaceholders("p", bookCount) + ") AND l.bookId = b.id" +
            " AND " + C_RawContentExpression(schema, "l") + " LIKE @lineLike" +
            " AND " + C_RawContentExpression(schema, "l") + " LIKE @contains ESCAPE '\\'" +
            " ORDER BY b.title, l.lineIndex";

        // ── One book's own rows ──────────────────────────────────────────────────────────

        public const string GetBookTitle = "SELECT title FROM book WHERE id = @bookId";

        public const string GetAllBookIds = "SELECT id FROM book";

        public const string GetBookProtectionLevel = "SELECT level FROM book_protection WHERE bookId = @bookId";

        /// <summary>The stored protection level of each of the given books that has one.</summary>
        public static string GetBookProtectionLevels(int count) =>
            $"SELECT bookId, level FROM book_protection WHERE bookId IN ({InPlaceholders("p", count)})";

        /// <summary>The book's banner text and its own title (the text may hold a {title} placeholder).</summary>
        public const string GetBookBannerOf =
            "SELECT b.title, n.text FROM book_banner bb JOIN banner n ON n.id = bb.bannerId JOIN book b ON b.id = bb.bookId WHERE bb.bookId = @bookId";

        /// <summary>Title and category of the given books - just their own rows.</summary>
        public static string GetBookBasics(int count) =>
            $"SELECT id, title, categoryId FROM book WHERE id IN ({InPlaceholders("p", count)})";

        /// <summary>The author names of the given books, ', '-joined per book (books with none are absent).</summary>
        public static string GetBookAuthors(int count) => $@"
            SELECT ba.bookId, group_concat(a.name, ', ')
            FROM book_author ba JOIN author a ON a.id = ba.authorId
            WHERE ba.bookId IN ({InPlaceholders("p", count)})
            GROUP BY ba.bookId";

        /// <summary>For each given category: its folder titles from category_closure, the category
        /// itself first and its root last (category.level descending).</summary>
        public static string GetCategoryChainsLeafFirst(int count) => $@"
            SELECT cc.descendantId, c.title
            FROM category_closure cc JOIN category c ON c.id = cc.ancestorId
            WHERE cc.descendantId IN ({InPlaceholders("p", count)})
            ORDER BY cc.descendantId, c.level DESC";

        /// <summary>The stored tree order of the given books (companion.book_tree_order, see
        /// SeforimDbBookTreeOrderTable.cs).</summary>
        public static string GetBookTreeOrders(int count) =>
            $"SELECT bookId, treeOrder FROM companion.book_tree_order WHERE bookId IN ({InPlaceholders("p", count)})";

        /// <summary>Which of the given books this library holds and does not mark as base books
        /// (book.isBaseBook NULL or 0).</summary>
        public static string GetNonBaseBookIds(int count) =>
            $"SELECT id FROM book WHERE COALESCE(isBaseBook, 0) = 0 AND id IN ({InPlaceholders("p", count)})";

        /// <summary>The direct subcategories of a category (parent NULL = the top level), in sibling
        /// order, each with the number of books in its whole subtree (category_closure) and whether it has
        /// subcategories.</summary>
        public static string GetCategoryChildren(bool hasOrderIndex, bool isRoot) => $@"
            SELECT c.id, c.title,
                   (SELECT COUNT(*) FROM category_closure cc JOIN book b ON b.categoryId = cc.descendantId
                    WHERE cc.ancestorId = c.id) AS bookCount,
                   EXISTS (SELECT 1 FROM category s WHERE s.parentId = c.id) AS hasSubfolders
            FROM category c
            WHERE {(isRoot ? TopLevelCategory : "c.parentId = @categoryId")}
            ORDER BY {(hasOrderIndex ? CategorySiblingOrder + ", " : "")}c.id";

        // ── The category graph across the primary and the additional libraries ─────────────────────
        // Schema "main" is the primary library, "lib{slot}" an attached one. The alias comes from an
        // integer slot (never user text), so it is safe to put in the SQL.

        /// <summary>1 when the category table of the schema has an orderIndex column.</summary>
        public static string CategoryHasOrderIndexIn(string alias) =>
            $"SELECT 1 FROM pragma_table_info('category', '{alias}') WHERE name = 'orderIndex'";

        /// <summary>Every category of the schema (id, parentId, title) in sibling order.</summary>
        public static string GetAllCategoriesIn(string alias, bool hasOrderIndex) => $@"
            SELECT id, parentId, title FROM {alias}.category
            ORDER BY {(hasOrderIndex ? CategorySiblingOrder + ", " : "")}id";

        /// <summary>The number of books filed DIRECTLY in each category of the schema.</summary>
        public static string GetDirectBookCountsIn(string alias) =>
            $"SELECT categoryId, COUNT(*) FROM {alias}.book WHERE categoryId IS NOT NULL GROUP BY categoryId";

        /// <summary>The ids of the books filed directly in a category of the schema, in book order.</summary>
        public static string GetCategoryBookIdsIn(string alias) =>
            $"SELECT id FROM {alias}.book WHERE categoryId = @categoryId ORDER BY orderIndex, id";

        /// <summary>Every top-level category (id, title).</summary>
        public const string GetTopLevelCategories = @"
            SELECT c.id, c.title FROM category c WHERE " + TopLevelCategory;

        /// <summary>The ids of every book anywhere under the given categories (category_closure).</summary>
        public static string GetBookIdsUnderCategories(int count) => $@"
            SELECT DISTINCT b.id
            FROM category_closure cc JOIN book b ON b.categoryId = cc.descendantId
            WHERE cc.ancestorId IN ({InPlaceholders("p", count)})";

        /// <summary>Candidates of a by-name lookup (SeforimDbBookByName.cs): id, title, categoryId of
        /// every book whose title contains EACH character of at least one set, in book order. One
        /// block per set: (instr(title, @c0) > 0 AND instr(title, @c1) > 0 ...), the blocks OR-ed;
        /// characters are bound @c0, @c1, ... across all sets in order. An empty set is "1 = 1"
        /// (every book; only for a name with no letters at all).</summary>
        public static string GetBooksWithTitleCharacterSets(IReadOnlyList<int> setSizes)
        {
            var sb = new System.Text.StringBuilder("SELECT id, title, categoryId FROM book WHERE ");
            int p = 0;
            for (int s = 0; s < setSizes.Count; s++)
            {
                if (s > 0) sb.Append(" OR ");
                sb.Append('(');
                if (setSizes[s] == 0) sb.Append("1 = 1");
                for (int i = 0; i < setSizes[s]; i++)
                {
                    if (i > 0) sb.Append(" AND ");
                    sb.Append("instr(title, @c").Append(p++).Append(") > 0");
                }
                sb.Append(')');
            }
            if (setSizes.Count == 0) sb.Append("0");
            return sb.Append(" ORDER BY orderIndex").ToString();
        }

        /// <summary>The ids of the books filed directly in a category, in book order.</summary>
        public const string GetCategoryBookIds = @"
            SELECT id FROM book WHERE categoryId = @categoryId ORDER BY orderIndex, id";

        /// <summary>The ids of the books whose category row is missing, in book order.</summary>
        /// <summary>A top-level category: no parent, or a parent row that is missing (the old
        /// page tree put those at the top too). For a query aliasing category as c.</summary>
        private const string TopLevelCategory = "(c.parentId IS NULL OR c.parentId NOT IN (SELECT id FROM category))";

        /// <summary>1 when some book has no category row, else 0.</summary>
        public const string HasOrphanBooks = @"
            SELECT EXISTS (SELECT 1 FROM book WHERE categoryId IS NULL OR categoryId NOT IN (SELECT id FROM category))";

        /// <summary>The same, in the schema "main" or "lib{slot}".</summary>
        public static string GetOrphanBookIdsIn(string alias) => $@"
            SELECT id FROM {alias}.book WHERE categoryId IS NULL OR categoryId NOT IN (SELECT id FROM {alias}.category)
            ORDER BY id";

        public const string GetOrphanBookIds = @"
            SELECT id FROM book WHERE categoryId IS NULL OR categoryId NOT IN (SELECT id FROM category)
            ORDER BY orderIndex, id";

        /// <summary>The ids of a category's direct subcategories with exactly this title (parent NULL =
        /// the top level), in sibling order.</summary>
        public static string GetChildCategoryIdsByTitle(bool hasOrderIndex, bool isRoot) => $@"
            SELECT id FROM category
            WHERE {(isRoot ? "(parentId IS NULL OR parentId NOT IN (SELECT id FROM category))" : "parentId = @categoryId")} AND title = @title
            ORDER BY {(hasOrderIndex ? CategorySiblingOrder + ", " : "")}id";

        /// <summary>The first book filed directly in a category with exactly this title, in book order.</summary>
        public const string GetCategoryBookIdByTitle = @"
            SELECT id FROM book WHERE categoryId = @categoryId AND title = @title
            ORDER BY orderIndex, id LIMIT 1";

        /// <summary>The first book without a category row with exactly this title, in book order.</summary>
        public const string GetOrphanBookIdByTitle = @"
            SELECT id FROM book
            WHERE (categoryId IS NULL OR categoryId NOT IN (SELECT id FROM category)) AND title = @title
            ORDER BY orderIndex, id LIMIT 1";

        // ── Bibliography (SeforimDbBibliography.cs) ──

        /// <summary>
        /// Ids of the books whose title or an author's name contains @query (instr: exact; an empty
        /// @query matches every book), minus the hidden root categories (@h0..). Best first: title
        /// equal, title starts with, title contains, then an author only; ties by title.
        /// </summary>
        public static string SearchBibliographyBookIds(int excludedCount) => $@"
            SELECT b.id
            FROM book b
            WHERE (@query = '' OR instr(b.title, @query) > 0
                   OR EXISTS (SELECT 1 FROM book_author ba JOIN author a ON a.id = ba.authorId
                              WHERE ba.bookId = b.id AND instr(a.name, @query) > 0)){ExcludedCategorySubtrees(excludedCount)}
            ORDER BY CASE WHEN @query = '' OR b.title = @query THEN 0
                          WHEN substr(b.title, 1, length(@query)) = @query THEN 1
                          WHEN instr(b.title, @query) > 0 THEN 2 ELSE 3 END,
                     b.title, b.id";

        /// <summary>(bookId, place) of the given books (@p0..), in row order.</summary>
        public static string GetBooksPublicationPlaces(int count) => $@"
            SELECT bp.bookId, p.name FROM book_pub_place bp JOIN pub_place p ON p.id = bp.pubPlaceId
            WHERE bp.bookId IN ({InPlaceholders("p", count)}) ORDER BY bp.bookId, bp.rowid";

        /// <summary>(bookId, date) of the given books (@p0..). pub_date's value column is `date`.</summary>
        public static string GetBooksPublicationDates(int count) => $@"
            SELECT bd.bookId, d.date FROM book_pub_date bd JOIN pub_date d ON d.id = bd.pubDateId
            WHERE bd.bookId IN ({InPlaceholders("p", count)}) ORDER BY bd.bookId, bd.rowid";

        /// <summary>Every author row (id, name): about a thousand short names, read per link lookup.</summary>
        public const string GetAllAuthors = "SELECT id, name FROM author";

        /// <summary>Ids of the books by the given authors (@p0..), minus the hidden root categories (@h0..).</summary>
        public static string GetBookIdsByAuthors(int count, int excludedCount) => $@"
            SELECT DISTINCT b.id FROM book b JOIN book_author ba ON ba.bookId = b.id
            WHERE ba.authorId IN ({InPlaceholders("p", count)}){ExcludedCategorySubtrees(excludedCount)}
            ORDER BY b.title, b.id";

        /// <summary>(id, title) of the books titled exactly one of @t0.., or so with a " (...)" edition
        /// note after it, minus the hidden root categories (@h0..).</summary>
        public static string GetBooksByTitles(int count, int excludedCount)
        {
            var terms = new System.Text.StringBuilder();
            for (int i = 0; i < count; i++)
            {
                if (i > 0) terms.Append(" OR ");
                terms.Append($"b.title = @t{i} OR b.title LIKE @t{i} || ' (%'");
            }
            return $@"SELECT b.id, b.title FROM book b WHERE ({terms}){ExcludedCategorySubtrees(excludedCount)} ORDER BY b.title, b.id";
        }

        // ── Catalog books by title / the catalog tree (SeforimDbCatalogBookFind.cs, SeforimDbCatalogTree.cs) ──

        /// <summary>" AND ..." leaving out every book under the given (hidden) root categories, bound
        /// as @h0..; books with no category row stay in. "" for none.</summary>
        private static string ExcludedCategorySubtrees(int count) =>
            count == 0 ? "" : $@" AND (b.categoryId IS NULL OR b.categoryId NOT IN
                (SELECT descendantId FROM category_closure WHERE ancestorId IN ({InPlaceholders("h", count)})))";

        /// <summary>Books whose title contains @query (instr) - or, with <paramref name="prefix"/>,
        /// starts with it (substr: no LIKE wildcards to escape) - exact, case-sensitive; an empty @query
        /// matches every book; in stored tree order (companion.book_tree_order), at most @limit.</summary>
        public static string FindCatalogBooksByTitleText(int excludedCount, bool prefix) => $@"
            SELECT b.id, b.title
            FROM book b JOIN companion.book_tree_order t ON t.bookId = b.id
            WHERE (@query = '' OR {(prefix ? "substr(b.title, 1, length(@query)) = @query" : "instr(b.title, @query) > 0")}){ExcludedCategorySubtrees(excludedCount)}
            ORDER BY t.treeOrder
            LIMIT @limit";

        /// <summary>The distinct titles of the categories that start with @query (substr, as above) and hold
        /// a book somewhere below them, minus the hidden root categories (@h0..) and what is under them;
        /// the highest in the tree first, at most @limit.</summary>
        public static string FindCatalogCategoryTitles(int excludedCount) => $@"
            SELECT c.title
            FROM category c
            WHERE substr(c.title, 1, length(@query)) = @query
              AND EXISTS (SELECT 1 FROM category_closure cc JOIN book b ON b.categoryId = cc.descendantId
                          WHERE cc.ancestorId = c.id){(excludedCount == 0 ? "" : $@"
              AND c.id NOT IN (SELECT descendantId FROM category_closure WHERE ancestorId IN ({InPlaceholders("h", excludedCount)}))")}
            GROUP BY c.title
            ORDER BY MIN(c.level), MIN(c.id)
            LIMIT @limit";

        /// <summary>The first book in stored tree order whose title is exactly @title.</summary>
        public static string FindCatalogBookIdByExactTitle(int excludedCount) => $@"
            SELECT b.id
            FROM book b JOIN companion.book_tree_order t ON t.bookId = b.id
            WHERE b.title = @title{ExcludedCategorySubtrees(excludedCount)}
            ORDER BY t.treeOrder
            LIMIT 1";

        /// <summary>The books filed directly in the given categories with their ', '-joined authors,
        /// in book order (the order the old page tree listed a folder's books in).</summary>
        public static string GetCatalogTreeBooks(int categoryCount) => $@"
            SELECT b.id, b.categoryId, b.title,
                   (SELECT group_concat(a.name, ', ') FROM book_author ba JOIN author a ON a.id = ba.authorId
                    WHERE ba.bookId = b.id) AS authors
            FROM book b
            WHERE b.categoryId IN ({InPlaceholders("p", categoryCount)})
            ORDER BY b.orderIndex, b.id";

        /// <summary>The books whose category row is missing, with authors, in book order.</summary>
        public const string GetCatalogTreeOrphanBooks = @"
            SELECT b.id, b.categoryId, b.title,
                   (SELECT group_concat(a.name, ', ') FROM book_author ba JOIN author a ON a.id = ba.authorId
                    WHERE ba.bookId = b.id) AS authors
            FROM book b
            WHERE b.categoryId IS NULL OR b.categoryId NOT IN (SELECT id FROM category)
            ORDER BY b.orderIndex, b.id";

        /// <summary>A category's ancestors and itself, root first, with ids (category_closure).</summary>
        public const string GetCategoryChain = @"
            SELECT c.id, c.title
            FROM category_closure cc JOIN category c ON c.id = cc.ancestorId
            WHERE cc.descendantId = @categoryId
            ORDER BY c.level";

        /// <summary>For each given category: its ancestors and itself, root first, with ids (category_closure).</summary>
        public static string GetCategoryChainsRootFirst(int count) => $@"
            SELECT cc.descendantId, c.id, c.title
            FROM category_closure cc JOIN category c ON c.id = cc.ancestorId
            WHERE cc.descendantId IN ({InPlaceholders("p", count)})
            ORDER BY cc.descendantId, c.level";

        /// <summary>For each given book: the ids of its category chain from category_closure, root
        /// first (one row per category; one row with a NULL category for a book with none).</summary>
        public static string GetBookCategoryChains(int count) => $@"
            SELECT b.id, c.id
            FROM book b
            LEFT JOIN category_closure cc ON cc.descendantId = b.categoryId
            LEFT JOIN category c ON c.id = cc.ancestorId
            WHERE b.id IN ({InPlaceholders("p", count)})
            ORDER BY b.id, c.level";

        /// <summary>A category's chain, root first, from category_closure (one indexed join;
        /// category.level orders it, root = 0).</summary>
        public const string GetCategoryPath = @"
            WITH RECURSIVE chain(id, parentId, title, depth) AS (
                SELECT id, parentId, title, 0 FROM category WHERE id = @categoryId
                UNION ALL
                SELECT c.id, c.parentId, c.title, chain.depth + 1
                FROM category c JOIN chain ON c.id = chain.parentId
                WHERE chain.depth < 64)
            SELECT title FROM chain ORDER BY depth DESC";

        /// <summary>For each given book: its title and its category chain from category_closure
        /// (one row per category, root first; one row with a NULL category for a book with none).</summary>
        public static string GetBookSummaryPaths(int count) => $@"
            SELECT b.id, b.title, c.title
            FROM book b
            LEFT JOIN category_closure cc ON cc.descendantId = b.categoryId
            LEFT JOIN category c ON c.id = cc.ancestorId
            WHERE b.id IN ({InPlaceholders("p", count)})
            ORDER BY b.id, c.level";

        /// <summary>Title and category of each given book (an additional library's summaries; the path
        /// comes from the merged catalog tree, not from the library's own category table).</summary>
        public static string GetBookTitlesAndCategories(int count) => $@"
            SELECT id, title, categoryId FROM book WHERE id IN ({InPlaceholders("p", count)})";

        /// <summary>lineIndex + bookId for a single line id (open book at position after FTS).</summary>
        public const string GetLineIndexFromLineId =
            "SELECT lineIndex, bookId FROM line WHERE id = @id LIMIT 1";

        /// <summary>Book and lineIndex of each line id (GetLinePositions).</summary>
        public static string GetLinePositions(int count) =>
            $"SELECT id, bookId, lineIndex FROM line WHERE id IN ({InPlaceholders("p", count)})";

        // ── External links of an extra library (table external_link; see SeforimDbLibraryLinks.cs) ──

        /// <summary>The source lines of an external-link read: <paramref name="indexCount"/> bound line
        /// indexes (@p{i}) of @bookId, or (0) its range [@from, @to). Reads idx_external_link_source.</summary>
        private static string ExternalLinkLines(int indexCount) => indexCount > 0
            ? $"sourceBookId = @bookId AND sourceLineIndex IN ({InPlaceholders("p", indexCount)})"
            : "sourceBookId = @bookId AND sourceLineIndex >= @from AND sourceLineIndex < @to";

        /// <summary>The panel groups of the lines' external links, aggregated: one row per (target
        /// source, target title, connection type) with its number of distinct target lines. The
        /// link rows themselves never leave SQLite.</summary>
        public static string ExternalLinkGroupCounts(int indexCount) => $@"
            SELECT COALESCE(targetSource, ''), targetTitle, COALESCE(connectionType, ''), COUNT(DISTINCT targetLineIndex)
            FROM external_link
            WHERE {ExternalLinkLines(indexCount)} AND targetLineIndex >= 0
            GROUP BY 1, 2, 3";

        /// <summary>The (source, title, type) triples of one panel group, bound as @ks{i}/@kt{i}/@kc{i}.</summary>
        private static string ExternalLinkGroupFilter(int indexCount, int tripleCount)
        {
            var sb = new System.Text.StringBuilder();
            for (int i = 0; i < tripleCount; i++) sb.Append(i == 0 ? "" : ", ").Append($"(@ks{i}, @kt{i}, @kc{i})");
            return $@"{ExternalLinkLines(indexCount)} AND targetLineIndex >= 0
              AND (COALESCE(targetSource, ''), targetTitle, COALESCE(connectionType, '')) IN (VALUES {sb})";
        }

        /// <summary>The distinct target lines of one panel group made of several triples (two titles
        /// naming one book, or two types one section).</summary>
        public static string ExternalLinkGroupCount(int indexCount, int tripleCount) => $@"
            SELECT COUNT(DISTINCT targetLineIndex) FROM external_link
            WHERE {ExternalLinkGroupFilter(indexCount, tripleCount)}";

        /// <summary>Positions [@offset, @offset + @limit) of one panel group: its distinct target line
        /// indexes in order. Only the window leaves SQLite.</summary>
        public static string ExternalLinkGroupWindow(int indexCount, int tripleCount) => $@"
            SELECT DISTINCT targetLineIndex FROM external_link
            WHERE {ExternalLinkGroupFilter(indexCount, tripleCount)}
            ORDER BY targetLineIndex
            LIMIT @limit OFFSET @offset";

        /// <summary>One panel group's runs of consecutive target lines: (first index, last index, the
        /// position of the first) - what a search over the group's lines takes.</summary>
        public static string ExternalLinkGroupRuns(int indexCount, int tripleCount) => $@"
            WITH g AS (SELECT DISTINCT targetLineIndex AS li FROM external_link WHERE {ExternalLinkGroupFilter(indexCount, tripleCount)}),
            r AS (SELECT li, ROW_NUMBER() OVER (ORDER BY li) - 1 AS pos FROM g)
            SELECT MIN(li), MAX(li), MIN(pos) FROM r GROUP BY li - pos ORDER BY 3";

        /// <summary>Every external link whose target is in the main library (@source): the one whole-table
        /// read that builds the library's back-link index (SeforimDbLibraryBackLinks.cs).</summary>
        public const string ExternalLinksToMainLibrary = @"
            SELECT sourceBookId, sourceLineIndex, targetTitle, targetLineIndex, COALESCE(connectionType, '')
            FROM external_link
            WHERE targetSource = @source AND targetLineIndex >= 0 AND targetTitle IS NOT NULL";

        /// <summary>The connection types a book's external links have (the book's "has links" flags).</summary>
        public const string ExternalLinkTypesOfBook =
            "SELECT DISTINCT connectionType FROM external_link WHERE sourceBookId = @bookId";

        /// <summary>Every book's id and title, by id (title lookup of external link targets).</summary>
        public const string GetAllBookTitles = "SELECT id, title FROM book ORDER BY id";

        /// <summary>The ids of some lines of one book, by line index (64-bit: a library's own ids pass 2^31).</summary>
        public static string GetLineIdsByIndexes(int count) =>
            $"SELECT id, lineIndex FROM line WHERE bookId = @bookId AND lineIndex IN ({InPlaceholders("p", count)})";

        // ── Dictionary sources living in the seforim DB (מצודת ציון, מלבי״ם, מנחם, ערוך) ──

        public const string GetBookIdByExactTitle = "SELECT id FROM book WHERE title = @title";

        /// <summary>
        /// A page of lines as a specific version reads them.
        ///
        /// A version is an OVERLAY, not a separate book: version_line carries replacement
        /// content keyed by the SAME line ids, so ids, lineIndex, the TOC, links and
        /// highlights all stay valid when the text swaps underneath them.
        ///
        /// THREE cases, not two, and COALESCE cannot tell the last two apart:
        ///
        ///   no version_line row      the version does not cover this line  -> empty
        ///   row with NULL content    schema 6 only: the version's text is IDENTICAL to the
        ///                            base line, stored once rather than twice -> base text
        ///   row with content         the version's own text
        ///
        /// Before schema 6 the column was NOT NULL, so NULL only ever meant "no row" and
        /// COALESCE(vl.content, '') was right. In schema 6 it is nullable and 744 of 1542
        /// versions are entirely NULL, so that same expression would render each of them as a
        /// completely blank book. `vl.lineId IS NULL` is what distinguishes a missing row from
        /// a present one, which is why the fallback is spelled out rather than coalesced.
        ///
        /// Structural lines (heRef IS NULL — headings and titles) keep the base text: a version
        /// supplies body text, not the book's scaffolding. Body lines a partial version does not
        /// cover come back EMPTY rather than falling back to the base, which would silently
        /// interleave two different versions in one page and read as a single text. Partial
        /// versions are real here — some cover 31 of 1584 lines.
        ///
        /// WHY TWO COLUMNS RATHER THAN ONE CASE: on schema 6 both `line_content.content` and
        /// `version_line.content` hold zstd BLOBs, and SQLite applies ONE affinity to a CASE
        /// expression as a whole. Mixing a BLOB arm with the `''` arm coerced the chosen BLOB
        /// to TEXT, so the reader received the frame's raw bytes as a string, the codec's type
        /// dispatch passed it through as already-decoded text, and the page rendered base64.
        /// Selecting each candidate in its own column keeps both BLOBs intact; the reader picks
        /// between them, where the choice costs nothing and no affinity is imposed.
        /// </summary>
        public static string GetVersionLinesPaged(SeforimDbSchema schema) => $@"
            SELECT l.id, l.lineIndex,
                   {C_RawContentExpression(schema, "l")} AS baseContent,
                   vl.content AS versionContent,
                   CASE WHEN l.heRef IS NULL  THEN 0
                        WHEN vl.lineId IS NULL THEN 1
                        WHEN vl.content IS NULL THEN 0
                        ELSE 2 END AS contentSource
            FROM line l{C_ContentJoin(schema, "l")}
            LEFT JOIN version_line vl ON vl.versionId = @versionId AND vl.lineId = l.id
            WHERE l.bookId = @bookId AND l.lineIndex >= @fromIndex
            ORDER BY l.lineIndex
            LIMIT @limit";

        /// <summary>
        /// What <c>contentSource</c> in <see cref="GetVersionLinesPaged"/> says to read.
        /// Kept beside the SQL that produces it so the two cannot drift.
        /// </summary>
        public static class VersionLineContentSource
        {
            /// <summary>Read `baseContent` — a structural line, or a version row that stores
            /// NULL to mean "identical to the base".</summary>
            public const int Base = 0;

            /// <summary>Read neither — this version does not cover the line.</summary>
            public const int Uncovered = 1;

            /// <summary>Read `versionContent` — the version's own replacement text.</summary>
            public const int Version = 2;
        }

        // ── Book versions, provenance and schema stamp ───────────────────────────────

        /// <summary>Whether a book has any alternate version with text (see GetBookVersions); the
        /// book open asks only this, the list is read when the reader opens the version control.
        /// Uses the UNIQUE (bookId, versionTitle) index.</summary>
        public const string HasBookVersions = @"
            SELECT EXISTS (SELECT 1 FROM book_version WHERE bookId = @bookId AND hasContent = 1)";

        /// <summary>
        /// The alternate versions of a book that actually carry text.
        ///
        /// hasContent = 0 rows are metadata-only records (edition provenance and licence) with
        /// no version_line rows behind them — most version rows in the shipped database are
        /// these, and offering one would open a blank book. Ordered by the publisher's
        /// priority, then title, so the best-regarded edition heads the list.
        ///
        /// The caller probes for the table first: book_version arrives in a later library schema.
        /// </summary>
        public const string GetBookVersions = @"
            SELECT id, versionTitle, heVersionTitle, versionSource, versionNotes, heVersionNotes
            FROM book_version
            WHERE bookId = @bookId AND hasContent = 1
            ORDER BY priority DESC, versionTitle";

        /// <summary>The upstream source a book came from.</summary>
        public const string GetBookSourceName =
            "SELECT s.name AS sourceName FROM book b JOIN source s ON s.id = b.sourceId WHERE b.id = @bookId";

        // ── Book metadata (the book view's info popover) ──────────────────────────────

        /// <summary>
        /// A book's own descriptive columns plus its category and source names. heDesc and
        /// collectiveTitleHe exist in only one library schema, so the caller passes NULL in
        /// their place where the column is missing.
        /// </summary>
        public static string GetBookMetadata(bool hasHeDesc, bool hasCollectiveTitleHe) => $@"
            SELECT b.title, b.heRef, b.heShortDesc, {(hasHeDesc ? "b.heDesc" : "NULL")}, {(hasCollectiveTitleHe ? "b.collectiveTitleHe" : "NULL")},
                   c.title, s.name
            FROM book b
            LEFT JOIN category c ON c.id = b.categoryId
            LEFT JOIN source s ON s.id = b.sourceId
            WHERE b.id = @bookId";

        public const string GetBookMetadataAuthors =
            "SELECT a.name FROM book_author ba JOIN author a ON a.id = ba.authorId WHERE ba.bookId = @bookId";

        public const string GetBookMetadataPublicationPlaces =
            "SELECT p.name FROM book_pub_place bp JOIN pub_place p ON p.id = bp.pubPlaceId WHERE bp.bookId = @bookId";

        /// <summary>pub_date's value column is `date`, not `name`, in both library schemas.</summary>
        public const string GetBookMetadataPublicationDates =
            "SELECT d.date FROM book_pub_date bd JOIN pub_date d ON d.id = bd.pubDateId WHERE bd.bookId = @bookId";

        public const string GetBookMetadataTopics =
            "SELECT t.name FROM book_topic bt JOIN topic t ON t.id = bt.topicId WHERE bt.bookId = @bookId";

        /// <summary>Licences recorded on the book's versions (Otzaria schema: book_version.license).</summary>
        public const string GetBookMetadataLicensesFromVersions =
            "SELECT DISTINCT license FROM book_version WHERE bookId = @bookId";

        /// <summary>Licences recorded on the book's editions (SeforimApp schema: book_edition → license).</summary>
        public const string GetBookMetadataLicensesFromEditions =
            "SELECT DISTINCT l.code FROM book_edition be JOIN license l ON l.id = be.licenseId WHERE be.bookId = @bookId";

        public const string GetBookMetadataEditionSourcesFromVersions =
            "SELECT DISTINCT versionSource FROM book_version WHERE bookId = @bookId";

        public const string GetBookMetadataEditionSourcesFromEditions =
            "SELECT DISTINCT e.sourceUrl FROM book_edition be JOIN edition e ON e.id = be.editionId WHERE be.bookId = @bookId";

        /// <summary>
        /// The library build, for STAMPING a report only. Schema detection goes by table
        /// structure and never by this number — see SeforimDbSchema.
        /// </summary>
        public const string GetLibraryDbVersion =
            "SELECT value FROM schema_meta WHERE key = 'db_version' LIMIT 1";

        /// <summary>One line's canonical reference and stored text, for verifying a report.</summary>
        public static string GetLineRefAndContent(SeforimDbSchema schema) =>
            "SELECT l.id, l.lineIndex, l.heRef, " + C_ContentColumn(schema, "l")
            + " FROM line l" + C_ContentJoin(schema, "l")
            + " WHERE l.bookId = @bookId AND l.lineIndex = @lineIndex";

        /// <summary>Builds "@p0, @p1, …, @pN-1" for a dynamic IN clause.</summary>
        // ── Full-text search corpus feed (SeforimDbFtsCorpus) ─────────────────────────
        // The reads the FTS engine's corpus seam is served from. Ports of FtsLib's internal
        // ZayitDb queries, kept semantically identical so an index built through Core is
        // byte-for-byte the index the built-in reader would have built.

        internal const string FtsCountLines = "SELECT COUNT(*) FROM line";

        internal const string FtsCountLinesUpTo = "SELECT COUNT(*) FROM line WHERE id <= @id";
        internal static string FtsGetLineContent(SeforimDbSchema schema) =>
            "SELECT " + C_ContentExpression(schema, "l") +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.id = @id";

        /// <summary>Every line ascending, optionally capped - the from-scratch index feed.
        /// Streamed by the caller; no ORDER BY alternative exists, ascending id IS the contract.</summary>
        internal static string FtsReadLines(SeforimDbSchema schema, bool hasLimit) =>
            "SELECT l.id, " + C_ContentColumn(schema, "l") +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " ORDER BY l.id" + (hasLimit ? " LIMIT @lim" : "");

        /// <summary>Lines strictly after @after, ascending - the resume feed. Exclusive bound,
        /// so the resume point itself is never indexed twice.</summary>
        internal static string FtsReadLinesAfter(SeforimDbSchema schema, bool hasLimit) =>
            "SELECT l.id, " + C_ContentColumn(schema, "l") +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.id > @after ORDER BY l.id" + (hasLimit ? " LIMIT @lim" : "");

        /// <summary>Lines per book — lets the catalog-order feed skip whole books on resume.</summary>
        internal const string FtsLineCountsByBook = "SELECT bookId, COUNT(*) FROM line GROUP BY bookId";

        /// <summary>One book's lines in reading order (lineIndex; id breaks a tie), from the
        /// @skip-th on — the catalog-order index feed, one book at a time. Served by
        /// idx_line_book_index.</summary>
        internal static string FtsReadBookLines(SeforimDbSchema schema) =>
            "SELECT l.id, " + C_ContentColumn(schema, "l") +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.bookId = @b ORDER BY l.lineIndex, l.id LIMIT -1 OFFSET @skip";

        /// <summary>One chunk of search-result TEXT for verification (locate, filters, snippets):
        /// id and content only, read by primary key from the table that holds the text -
        /// `line_content` on a split database (no `line` row, no join), else `line`. A line
        /// with no text row is absent (it cannot match anyway). Placement is a separate,
        /// later read (<see cref="FtsFetchPlacements"/>) for the hits that pass.</summary>
        internal static string FtsFetchLines(SeforimDbSchema schema, int count) =>
            (schema.HasSplitLineContent ? "SELECT id, content FROM line_content" : "SELECT id, content FROM line") +
            " WHERE id IN (" + InPlaceholders("p", count) + ")";

        /// <summary>One chunk of PLACEMENTS: id, bookId, lineIndex. No text, no TOC entry (the
        /// page fetches TOC paths for the rows it renders). Read after verification, for the
        /// hits that passed.</summary>
        internal static string FtsFetchPlacements(SeforimDbSchema schema, int count) =>
            "SELECT l.id, l.bookId, l.lineIndex FROM line l" +
            " WHERE l.id IN (" + InPlaceholders("p", count) + ")";

        /// <summary>One chunk of search-result rows: id, content, and the line's PLACEMENT -
        /// bookId and lineIndex - read off the same `line` row the content fetch visits
        /// anyway, so hits leave the searcher complete without a second query per batch. No
        /// book title or TOC entry: the page resolves both for the rows it renders.
        /// IN-list sized to the chunk.</summary>
        internal static string FtsFetchPlacedLines(SeforimDbSchema schema, int count) =>
            "SELECT l.id, " + C_ContentColumn(schema, "l") + ", l.bookId, l.lineIndex" +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.id IN (" + InPlaceholders("p", count) + ")";

        /// <summary>
        /// The texts of the snippets a page shows, in ONE statement: (matched id, lineIndex
        /// delta, content). Rows @p* are plain lines, read by primary key from the table that
        /// holds the text, exactly as <see cref="FtsFetchLines"/> (delta 0). Rows @s* are SHORT
        /// lines: the line itself (delta 0) and every line of the SAME BOOK within
        /// ±@radius by lineIndex, over the (bookId, lineIndex) index — the bookId bound keeps
        /// context from bleeding across a book boundary. Either list may be empty.
        /// </summary>
        internal static string FtsFetchSnippetLines(SeforimDbSchema schema, int plainCount, int shortCount)
        {
            string? plain = plainCount == 0 ? null :
                (schema.HasSplitLineContent ? "SELECT id, 0, content FROM line_content" : "SELECT id, 0, content FROM line") +
                " WHERE id IN (" + InPlaceholders("p", plainCount) + ")";
            string? withNeighbours = shortCount == 0 ? null :
                "SELECT m.id, n.lineIndex - m.lineIndex, " + C_ContentColumn(schema, "n") +
                // The sidecar join must come AFTER this JOIN's own ON clause (see FtsFetchNeighborLines).
                " FROM line m JOIN line n" +
                " ON n.bookId = m.bookId" +
                " AND n.lineIndex BETWEEN m.lineIndex - @radius AND m.lineIndex + @radius" +
                " AND (n.lineIndex <> m.lineIndex OR n.id = m.id)" +
                C_ContentJoin(schema, "n") +
                " WHERE m.id IN (" + InPlaceholders("s", shortCount) + ")";
            return plain == null ? withNeighbours! : withNeighbours == null ? plain : plain + " UNION ALL " + withNeighbours;
        }

        /// <summary>
        /// Neighbour lines for one chunk of matched ids: m is the matched line, n every line in
        /// the SAME BOOK within ±@radius rows by lineIndex, excluding m itself. Returns the
        /// matched id, the signed delta, the neighbour's content and (last, so readers of the
        /// first three columns are unaffected) the neighbour's own id — the caller buckets by the
        /// delta's sign and joins each side in document order. One self-join per chunk, so a
        /// whole batch of short matches costs one round-trip, and the bookId bound keeps a
        /// snippet from ever bleeding across a book boundary.
        /// </summary>
        internal static string FtsFetchNeighborLines(SeforimDbSchema schema, int count) =>
            "SELECT m.id, n.lineIndex - m.lineIndex AS delta, " + C_ContentColumn(schema, "n") + ", n.id" +
            // The sidecar join must come AFTER this JOIN's own ON clause: putting it between
            // `JOIN line n` and its ON is a syntax error, because the ON would then bind to
            // the sidecar rather than to `n`.
            " FROM line m JOIN line n" +
            " ON n.bookId = m.bookId" +
            " AND n.lineIndex BETWEEN m.lineIndex - @radius AND m.lineIndex + @radius" +
            " AND n.lineIndex <> m.lineIndex" +
            C_ContentJoin(schema, "n") +
            " WHERE m.id IN (" + InPlaceholders("p", count) + ")";

        // ── Notes books (issue #13, SeforimDbNoteIds) ───────────────────────────────
        // A database with line_note gets a virtual notes book after each book with notes:
        // one line per note, in source order (source lineIndex, source id, noteIndex). A note
        // whose line row is gone is left out everywhere (every read JOINs line).

        internal const string FtsCountNotes =
            "SELECT COUNT(*) FROM line_note n JOIN line l ON l.id = n.lineId";

        /// <summary>Notes per SOURCE book — the notes book's line count.</summary>
        internal const string FtsNoteCountsByBook =
            "SELECT l.bookId, COUNT(*) FROM line_note n JOIN line l ON l.id = n.lineId GROUP BY l.bookId";

        /// <summary>One source book's notes in notes-book order, from the @skip-th on.</summary>
        internal const string FtsReadBookNotes =
            "SELECT n.lineId, n.noteIndex, n.body FROM line_note n JOIN line l ON l.id = n.lineId" +
            " WHERE l.bookId = @b ORDER BY l.lineIndex, l.id, n.noteIndex LIMIT -1 OFFSET @skip";

        /// <summary>Rows @skip .. @skip + @n of one book (@n -1: to its end) in reading order (lineIndex; id breaks
        /// a tie): the window's ids from idx_line_book_index alone, then only their rows read. id, content.</summary>
        internal static string SemanticBookLinesWindow(SeforimDbSchema schema) =>
            "SELECT l.id, " + C_ContentColumn(schema, "l") +
            " FROM (SELECT id FROM line WHERE bookId = @b ORDER BY lineIndex, id LIMIT @n OFFSET @skip) w" +
            " JOIN line l ON l.id = w.id" + C_ContentJoin(schema, "l") +
            " ORDER BY l.lineIndex, l.id";

        /// <summary>The notes of the same window's rows (see <see cref="SemanticBookLinesWindow"/>): lineId,
        /// lineIndex, charPos, hasMarker, body (non-NULL), in lineIndex, id, noteIndex order.</summary>
        internal const string SemanticBookNotesWindow =
            "SELECT n.lineId, l.lineIndex, n.charPos, n.hasMarker, n.body" +
            " FROM (SELECT id FROM line WHERE bookId = @b ORDER BY lineIndex, id LIMIT @n OFFSET @skip) w" +
            " JOIN line l ON l.id = w.id JOIN line_note n ON n.lineId = l.id" +
            " WHERE n.body IS NOT NULL ORDER BY l.lineIndex, l.id, n.noteIndex";

        /// <summary>Every note of the given source lines with the source placement:
        /// lineId, noteIndex, body, bookId, lineIndex. The caller keeps the notes it asked for.</summary>
        internal static string FtsFetchNotes(int count) =>
            "SELECT n.lineId, n.noteIndex, n.body, l.bookId, l.lineIndex FROM line_note n JOIN line l ON l.id = n.lineId" +
            " WHERE n.lineId IN (" + InPlaceholders("p", count) + ")";

        // ── Catalog index build (SeforimDbCatalogIndex) ───────────────────────────────
        // The reads the catalog index is built from. Here rather than beside the
        // indexer because SQL belongs to the DATABASE, not the feature (rule 9) — these read
        // the same seforim.db as everything above.

        /// <summary>Every line of one book, in reading order — the verse-marker scan.</summary>
        internal static string CatalogIndexBookLines(SeforimDbSchema schema) =>
            "SELECT l.lineIndex, " + C_ContentColumn(schema, "l") +
            " FROM line l" + C_ContentJoin(schema, "l") +
            " WHERE l.bookId = @b ORDER BY l.lineIndex";

        internal const string CatalogIndexTocRowsForBook = @"
            SELECT te.id, te.parentId, tt.text, l.lineIndex
            FROM tocEntry te
            JOIN tocText tt ON tt.id = te.textId
            LEFT JOIN line l ON l.id = te.lineId
            WHERE te.bookId = @b
            ORDER BY te.id";

        /// <summary>Same order the frontend loads categories in (level, then the sibling order
        /// above when the column exists) — the catalog tree-order computation depends on it.</summary>
        internal static string CatalogIndexCategories(bool hasOrderIndex) => hasOrderIndex
            ? "SELECT id, parentId, title FROM category ORDER BY level, " + CategorySiblingOrder
            : "SELECT id, parentId, title FROM category ORDER BY level";

        /// <summary>Every book; the index consumes the columns positionally in this order. The
        /// last two columns feed the tree order
        /// (<see cref="SeforimDb.SeforimDbBookTreeOrder"/>): a library whose schema lacks them
        /// gets 0 / NULL, i.e. no base-text promotion.</summary>
        internal static string CatalogIndexBooks(bool hasIsBaseBook, bool hasDependenceType) => $@"
            SELECT b.id, b.categoryId, b.title, group_concat(a.name, ', ') AS authors,
                   {(hasIsBaseBook ? "b.isBaseBook" : "0")} AS isBaseBook,
                   {(hasDependenceType ? "b.dependenceType" : "NULL")} AS dependenceType
            FROM book b
            LEFT JOIN book_author ba ON ba.bookId = b.id
            LEFT JOIN author a ON a.id = ba.authorId
            GROUP BY b.id
            ORDER BY b.orderIndex";

        /// <summary>Each book's first line. SQLite's MIN() aggregate guarantees the bare
        /// columns come from the minimal row.</summary>
        internal const string CatalogIndexFirstLines =
            "SELECT bookId, id, MIN(lineIndex) FROM line GROUP BY bookId";

        internal const string CatalogIndexAltStructures =
            "SELECT id, bookId, title, heTitle FROM alt_toc_structure";

        /// <summary>The TOC roots that are written differently than their book's title (by idx_toc_parent,
        /// about 1,000 rows).</summary>
        internal const string CatalogIndexTocRootsUnlikeTitle = @"
            SELECT te.bookId, b.title, tt.text
            FROM tocEntry te
            JOIN tocText tt ON tt.id = te.textId
            JOIN book b ON b.id = te.bookId
            WHERE te.parentId IS NULL AND tt.text <> b.title
            ORDER BY te.id";

        /// <summary>All TOC entries ordered by book, so the build materialises one book's tree
        /// at a time instead of all of them at once.</summary>
        internal const string CatalogIndexTocRowsAllBooks = @"
            SELECT te.bookId, te.id, te.parentId, tt.text, l.lineIndex
            FROM tocEntry te
            JOIN tocText tt ON tt.id = te.textId
            LEFT JOIN line l ON l.id = te.lineId
            ORDER BY te.bookId, te.id";

        /// <summary>All alt-TOC entries ordered by structure — one group per structure. The last
        /// column flags an entry that repeats a REGULAR TOC entry of the same book: same text and
        /// same line, or same text when the alt entry has no line of its own (a section heading
        /// such as an alt root "Orach Chaim" over the regular one). The "Chapters" structures are
        /// 96% such repeats, and indexing them put the same address in the results twice. ~4s on
        /// the shipped library (idx_toc_line / idx_toc_book).</summary>
        internal const string CatalogIndexAltTocRowsAllStructures = @"
            SELECT ae.structureId, ae.id, ae.parentId, tt.text, l.lineIndex,
                   -- Same answer as one EXISTS on (bookId, textId, lineId-or-null), split so
                   -- an entry with a line probes by line: probing by text scanned every
                   -- entry sharing a common text (perek 1) and took minutes per build.
                   CASE WHEN ae.lineId IS NOT NULL
                        THEN EXISTS (SELECT 1 FROM tocEntry te
                                     WHERE te.lineId = ae.lineId AND +te.textId = ae.textId AND +te.bookId = s.bookId)
                        ELSE EXISTS (SELECT 1 FROM tocEntry te
                                     WHERE te.bookId = s.bookId AND te.textId = ae.textId)
                   END AS dupOfRegular
            FROM alt_toc_entry ae
            JOIN alt_toc_structure s ON s.id = ae.structureId
            JOIN tocText tt ON tt.id = ae.textId
            LEFT JOIN line l ON l.id = ae.lineId
            ORDER BY ae.structureId, ae.id";

        // ── Schema probes (SeforimDbSchema, SeforimDbConnection.cs, the codec) ──────────────

        /// <summary>A whole-library scan's connection tuning (the full-text corpus): up to a 16 MB
        /// page cache, and temp_store=MEMORY keeps the neighbour self-join's transient structures
        /// off disk. Matches the engine's built-in reader.</summary>
        internal const string FtsScanPragmas = "PRAGMA cache_size=-16384;PRAGMA temp_store=MEMORY;";

        /// <summary>One table's existence, bound as $name (SeforimDbSchema's probe).</summary>
        internal const string TableExistsByDollarName =
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = $name LIMIT 1";

        /// <summary>A table's columns. PRAGMA takes no parameters; <paramref name="table"/> is
        /// always one of our own literals, never caller input.</summary>
        internal static string TableInfo(string table) => "PRAGMA table_info(" + table + ")";

        /// <summary>Every zstd dictionary the database ships (SeforimDbLineContentCodec).</summary>
        internal const string ZstdDictionaries = "SELECT dict FROM zstd_dict";

        /// <summary>The maxima the notes-book id encoding must hold (SeforimDbNoteIds).</summary>
        internal const string NoteIdMaxima =
            "SELECT (SELECT max(id) FROM line), (SELECT max(id) FROM book)," +
            " (SELECT max(lineId) FROM line_note), (SELECT min(noteIndex) FROM line_note), (SELECT max(noteIndex) FROM line_note)";

        // ── Content fingerprint (SeforimDbContentFingerprint) ────────────────────────────

        internal const string PragmaSchemaVersion = "PRAGMA schema_version";

        /// <summary>The lowest and highest id, one index seek each. Two subqueries on purpose: SQLite seeks only for a
        /// lone MIN or MAX; both in one SELECT read a whole index (1.7 s and 80 MB on `line`, at every start).
        /// <paramref name="table"/> is a literal of ours only, never caller input.</summary>
        internal static string IdRange(string table) =>
            $"SELECT (SELECT MIN(id) FROM {table}), (SELECT MAX(id) FROM {table})";

        /// <summary>The STORED length of one line's content, bound as $id.</summary>
        internal static string StoredLineContentLength(bool hasSplitLineContent) => hasSplitLineContent
            ? "SELECT length(content) FROM line_content WHERE id = $id"
            : "SELECT length(content) FROM line WHERE id = $id";

        internal const string SchemaMetaDbVersion = "SELECT value FROM schema_meta WHERE key = 'db_version'";

        // ── Talmud Bavli PDFs (TalmudBavliPdfLocator) ────────────────────────────────────

        /// <summary>The book's title with its folder chain from category_closure, root first
        /// (category.level ascending), bound as @b.</summary>
        internal const string BookTitleWithFolderChainRootFirst = @"
                    SELECT b.title, c.title
                    FROM book b
                    JOIN category_closure cc ON cc.descendantId = b.categoryId
                    JOIN category c ON c.id = cc.ancestorId
                    WHERE b.id = @b
                    ORDER BY c.level";

        // ── Library id map (UserAnnotations/LibraryIdMap) ────────────────────────────────

        internal const string IdMapLineIndexOfLine = "SELECT lineIndex FROM line WHERE id = @a AND bookId = @b";
        internal const string IdMapLineIdAt = "SELECT id FROM line WHERE bookId = @a AND lineIndex = @b";
        internal const string IdMapBookTitle = "SELECT title FROM book WHERE id = @a";
        internal const string IdMapBookCountByTitle = "SELECT count(*) FROM book WHERE title = @a";
        internal const string IdMapBookIdByTitle = "SELECT id FROM book WHERE title = @a";

        /// <summary>Line id, book and lineIndex of up to <paramref name="count"/> lines (@p0..):
        /// the place of each line in Otzaria's notes (UserAnnotations/OtzariaPersonalNotes).</summary>
        internal static string LinePlacesOf(int count) =>
            "SELECT id, bookId, lineIndex FROM line WHERE id IN (" +
            string.Join(",", System.Linq.Enumerable.Select(System.Linq.Enumerable.Range(0, count), i => "@p" + i)) + ")";

        // ── Related books: connection types, forward rows (SeforimDbRelatedBooks.cs) ─────

        internal const string ConnectionTypeNames = "SELECT id, name FROM connection_type";

        /// <summary>Autocomplete ranks: the root categories (id, title).</summary>
        internal const string RootCategories = "SELECT id, title FROM category WHERE parentId IS NULL";

        /// <summary>Autocomplete ranks: the base books (book.isBaseBook) anywhere under category @root.</summary>
        /// <summary>The books the library lists as based on @base (its commentaries).</summary>
        internal const string BooksOnBase = "SELECT bookId FROM book_base_text WHERE baseBookId = @base";

        internal const string BaseBooksUnderCategory = @"
            WITH RECURSIVE c(id) AS (SELECT @root UNION SELECT k.id FROM category k JOIN c ON k.parentId = c.id)
            SELECT b.id FROM book b JOIN c ON c.id = b.categoryId WHERE b.isBaseBook = 1";
        internal const string CommentaryConnectionTypeId = "SELECT id FROM connection_type WHERE name = 'COMMENTARY'";

        /// <summary>What depends on a book, one row per (book, type) in the order the links were
        /// first stored - the order getStaticFilterBooks' DISTINCT scan returned them in, which
        /// decides the order of equal-ranked categories.</summary>
        private const string StaticForwardSql = @"
            SELECT l.targetBookId, l.connectionTypeId
            FROM link l
            WHERE l.sourceBookId = @bookId
              AND l.connectionTypeId IN ({0})
            GROUP BY l.targetBookId, l.connectionTypeId
            ORDER BY MIN(l.id)";

        internal static string StaticForwardBooks(int typeCount) =>
            string.Format(StaticForwardSql, InPlaceholders("c", typeCount));

        /// <summary>Parallel works of @bookId: books tied to it by RELATED links (either direction),
        /// under the same top-level category, with their link count, most links first.</summary>
        internal const string ParallelWorkBooks = @"
            WITH rel AS (SELECT id FROM connection_type WHERE name = 'RELATED'),
            pairs AS (
                SELECT l.targetBookId AS b, COUNT(*) AS n FROM link l
                WHERE l.sourceBookId = @bookId AND l.connectionTypeId = (SELECT id FROM rel)
                GROUP BY l.targetBookId
                UNION ALL
                SELECT l.sourceBookId, COUNT(*) FROM link l
                WHERE l.targetBookId = @bookId AND l.connectionTypeId = (SELECT id FROM rel)
                GROUP BY l.sourceBookId),
            roots AS (
                SELECT c.id FROM book bk
                JOIN category_closure cc ON cc.descendantId = bk.categoryId
                JOIN category c ON c.id = cc.ancestorId AND c.parentId IS NULL
                WHERE bk.id = @bookId)
            SELECT p.b, SUM(p.n) AS n FROM pairs p
            JOIN book bk ON bk.id = p.b
            JOIN category_closure cc ON cc.descendantId = bk.categoryId
            JOIN category c ON c.id = cc.ancestorId AND c.parentId IS NULL
            WHERE p.b <> @bookId AND c.id IN (SELECT id FROM roots)
            GROUP BY p.b
            ORDER BY n DESC, p.b";

        // ── Related books: the click target (SeforimDbRelatedBookTarget.cs) ────────────

        internal const string RelatedLineIdAt = "SELECT id FROM line WHERE bookId = @b AND lineIndex = @i LIMIT 1";

        /// <summary>Base-text links (stored base -> this book) of the lines in [@lo, @hi] of @from.
        /// <paramref name="undeclaredOk"/> false: only DECLARED base links.</summary>
        // The unary + (here and in RelatedReverseLinksIntoLines) keeps these on the line range and
        // idx_link_target_line: without ANALYZE statistics SQLite took idx_link_type or the base
        // book's index and read millions of links (12 s per probe on a 43M-link library).
        internal static string RelatedBaseLinksNear(SeforimDbSchema schema, int typeCount, bool undeclaredOk) => $@"
                SELECT ln.lineIndex, l.sourceLineId, sl.lineIndex, l.connectionTypeId, l.id
                FROM line ln
                JOIN link l ON l.targetLineId = ln.id
                JOIN line sl ON sl.id = l.sourceLineId
                WHERE ln.bookId = @from AND ln.lineIndex BETWEEN @lo AND @hi
                  AND +l.connectionTypeId IN ({InPlaceholders("c", typeCount)})
                  AND +l.sourceBookId = @base
                  {(undeclaredOk ? "" : $"AND {schema.DeclaredBaseExpr("l")} > 0")}";

        /// <summary>Every link target of @sourceLineId in @targetBookId, with its reference and link type.
        /// The unary + on targetBookId here and in the two queries below keeps a library without
        /// ANALYZE statistics on the source-line index (the plan the main library's statistics pick):
        /// otherwise SQLite may take idx_link_target_book and read every link into a large book.</summary>
        internal const string RelatedLinkTargets = @"
                SELECT ln.id, ln.lineIndex, ln.heRef, ct.name
                FROM link lk
                JOIN line ln ON ln.id = lk.targetLineId
                LEFT JOIN connection_type ct ON ct.id = lk.connectionTypeId
                WHERE lk.sourceLineId = @sourceLineId AND +lk.targetBookId = @targetBookId";

        internal const string RelatedLineHeRef = "SELECT heRef FROM line WHERE id = @id";

        /// <summary>The nearest line of @fromBookId ahead of (or behind) @lineIndex with any link to
        /// @targetBookId, probed by (sourceLineId, targetBookOrderIndex).</summary>
        internal static string RelatedNearestLinkedLine(bool ahead, bool windowed = false) => $@"
                SELECT ln.id FROM line ln
                WHERE ln.bookId = @fromBookId AND ln.lineIndex {(ahead ? ">" : "<")} @lineIndex
                  {(windowed ? (ahead ? "AND ln.lineIndex <= @lineIndex + @window" : "AND ln.lineIndex >= @lineIndex - @window") : "")}
                  AND EXISTS (SELECT 1 FROM link lk
                              WHERE lk.sourceLineId = ln.id
                                AND lk.targetBookOrderIndex = (SELECT orderIndex FROM book WHERE id = @targetBookId)
                                AND +lk.targetBookId = @targetBookId)
                ORDER BY ln.lineIndex {(ahead ? "ASC" : "DESC")} LIMIT 1";

        /// <summary>The same answer as <see cref="RelatedNearestLinkedLine"/>, read from the links INTO
        /// @targetBookId (idx_link_target_book; the unary + keeps the planner off the source book's
        /// index): cheap when the target has few links, where the line walk would pass a whole book.</summary>
        internal static string RelatedNearestLinkedLineByLinks(bool ahead) => $@"
                SELECT sl.id FROM link lk JOIN line sl ON sl.id = lk.sourceLineId
                WHERE lk.targetBookId = @targetBookId AND +lk.sourceBookId = @fromBookId
                  AND sl.lineIndex {(ahead ? ">" : "<")} @lineIndex
                ORDER BY sl.lineIndex {(ahead ? "ASC" : "DESC")} LIMIT 1";

        /// <summary>getLinesPaged's positional OFFSET, as the frontend paged it.</summary>
        internal const string RelatedLineIdsByPosition = "SELECT id FROM line WHERE bookId = @b ORDER BY lineIndex LIMIT @n OFFSET @o";

        /// <summary>The reader's book linking INTO the given lines (GetReverseLineData's rules).</summary>
        internal static string RelatedReverseLinksIntoLines(SeforimDbSchema schema, string lineIdList, string typeIdList, bool undeclaredOk) => $@"
                    SELECT sl.lineIndex FROM link l JOIN line sl ON sl.id = l.sourceLineId
                    WHERE l.targetLineId IN ({lineIdList})
                      AND +l.connectionTypeId IN ({typeIdList})
                      AND +l.sourceBookId = @reader
                      {(undeclaredOk ? "" : $"AND {schema.DeclaredBaseExpr("l")} > 0")}";

        /// <summary>The given lines' own links into @reader's book.</summary>
        internal static string RelatedForwardLinksIntoBook(string lineIdList) => $@"
                    SELECT lk.sourceLineId, lk.connectionTypeId, ln.lineIndex
                    FROM link lk JOIN line ln ON ln.id = lk.targetLineId
                    WHERE lk.sourceLineId IN ({lineIdList}) AND +lk.targetBookId = @reader";

        // ── Related books: TOC sections (SeforimDbTocSectionLookup.cs) ────────────────

        internal const string TocSectionSeifimStructureId = "SELECT id FROM alt_toc_structure WHERE bookId = @b AND key = 'Seifim' LIMIT 1";

        /// <summary>Lean rows (no text) of a main TOC (@k = bookId) or an alt structure (@k = structureId).</summary>
        internal static string TocSectionLeanRows(bool alt) => alt
            ? @"SELECT a.id, a.parentId, a.lineId, a.textId, a.hasChildren, a.level, l.lineIndex
                FROM alt_toc_entry a LEFT JOIN line l ON l.id = a.lineId WHERE a.structureId = @k"
            : @"SELECT e.id, e.parentId, e.lineId, e.textId, e.hasChildren, e.level, l.lineIndex
                FROM tocEntry e LEFT JOIN line l ON l.id = e.lineId WHERE e.bookId = @k";

        // Seif rows of a merged structure: (seif id, siman id, seif lineIndex, text).
        private const string TocSectionSeifSelect = @"
            SELECT k.id, k.parentId, kl.lineIndex, kt.text
            FROM alt_toc_entry k
            JOIN tocText kt ON kt.id = k.textId
            LEFT JOIN line kl ON kl.id = k.lineId
            WHERE k.structureId = @s AND k.parentId IS NOT NULL";

        private static string TocSectionEntrySelect(bool alt) => !alt
            ? @"SELECT te.id, te.parentId, te.level, ln.lineIndex, tt.text
                FROM tocEntry te JOIN tocText tt ON tt.id = te.textId LEFT JOIN line ln ON ln.id = te.lineId
                WHERE te.bookId = @b"
            : @"SELECT te.id, te.parentId, te.level, ln.lineIndex, tt.text
                FROM alt_toc_entry te JOIN tocText tt ON tt.id = te.textId LEFT JOIN line ln ON ln.id = te.lineId
                WHERE te.structureId = @s";

        /// <summary>Every entry on the last line at or before @L that opens one.</summary>
        internal static string TocSectionEntriesAtHeading(bool alt)
        {
            string positioned = !alt
                ? "FROM line ln JOIN tocEntry te ON te.lineId = ln.id WHERE ln.bookId = @b AND te.bookId = @b AND ln.lineIndex <= @L"
                : "FROM line ln JOIN alt_toc_entry te ON te.lineId = ln.id WHERE ln.bookId = @b AND te.structureId = @s AND ln.lineIndex <= @L";
            // Driven from that one line (idx_line_book_index, then the entries on it), not from every
            // entry of the book: 39 ms -> 0.3 ms on an 8,000-entry TOC, 13 ms -> 0.2 ms on a main one.
            string entries = !alt
                ? "FROM line ln JOIN tocEntry te ON te.lineId = ln.id JOIN tocText tt ON tt.id = te.textId WHERE ln.bookId = @b AND te.bookId = @b"
                : "FROM line ln JOIN alt_toc_entry te ON te.lineId = ln.id JOIN tocText tt ON tt.id = te.textId WHERE ln.bookId = @b AND te.structureId = @s";
            return $"SELECT te.id, te.parentId, te.level, ln.lineIndex, tt.text {entries}"
                + $" AND ln.lineIndex = (SELECT ln.lineIndex {positioned} ORDER BY ln.lineIndex DESC LIMIT 1)";
        }

        /// <summary>Every merged seif on the last line at or before @L that opens one.</summary>
        internal static readonly string TocSectionSeifsAtHeading =
            TocSectionSeifSelect + @" AND kl.lineIndex = (SELECT kl2.lineIndex FROM line kl2
                        JOIN alt_toc_entry k2 ON k2.lineId = kl2.id
                        WHERE kl2.bookId = @b AND k2.structureId = @s AND k2.parentId IS NOT NULL AND kl2.lineIndex <= @L
                        ORDER BY kl2.lineIndex DESC LIMIT 1)";

        internal static string TocSectionEntryById(bool alt) => TocSectionEntryByKeySelect(alt) + " AND te.id = @id";

        /// <summary>Entries by id, many at once (the parents of a repeated label's entries).</summary>
        internal static string TocSectionEntriesByIds(bool alt, string idList) => TocSectionEntryByKeySelect(alt) + $" AND te.id IN ({idList})";

        /// <summary>The entry select with the book / structure filter kept OFF its index (unary +), so an
        /// id lookup is a primary-key read: on a library with statistics SQLite took idx_toc_book and read
        /// the whole book's TOC per id (up to 70 ms each, thousands of times per click).</summary>
        private static string TocSectionEntryByKeySelect(bool alt) =>
            TocSectionEntrySelect(alt).Replace("WHERE te.bookId = @b", "WHERE +te.bookId = @b").Replace("WHERE te.structureId = @s", "WHERE +te.structureId = @s");

        internal static readonly string TocSectionSeifById = TocSectionSeifSelect + " AND k.id = @id";

        /// <summary>The book's (structure's) entries with one of the labels. Driven from the book's own TOC
        /// (the unary + keeps SQLite off the text index, which reads that heading in EVERY book of the
        /// library first): 32 -> 11.5 ms for a label with 65k entries library-wide, main 21 -> 9 ms cold.</summary>
        internal static string TocSectionEntriesByTextIds(bool alt, string textIdList) =>
            TocSectionEntrySelect(alt) + $" AND +te.textId IN ({textIdList})";

        internal static string TocSectionSeifsByTextIds(string textIdList) =>
            TocSectionSeifSelect + $" AND k.textId IN ({textIdList})";

        /// <summary>The earliest positioned descendant's lineIndex of entry @id.</summary>
        internal static string TocSectionEarliestDescendantLine(bool alt)
        {
            string table = alt ? "alt_toc_entry" : "tocEntry";
            return $@"
                    WITH RECURSIVE d(id) AS (
                      SELECT id FROM {table} WHERE parentId = @id
                      UNION ALL SELECT c.id FROM {table} c JOIN d ON c.parentId = d.id)
                    SELECT MIN(ln.lineIndex) FROM d JOIN {table} e ON e.id = d.id JOIN line ln ON ln.id = e.lineId";
        }

        /// <summary>The first line after @start opening an entry at @level or shallower.</summary>
        internal static string TocSectionNextHeadingLine(bool alt) => !alt
            ? @"SELECT ln.lineIndex FROM line ln JOIN tocEntry te ON te.lineId = ln.id
                        WHERE ln.bookId = @b AND te.bookId = @b AND ln.lineIndex > @start AND te.level <= @level
                        ORDER BY ln.lineIndex LIMIT 1"
            : @"SELECT ln.lineIndex FROM line ln JOIN alt_toc_entry te ON te.lineId = ln.id
                        WHERE ln.bookId = @b AND te.structureId = @s AND ln.lineIndex > @start AND te.level <= @level
                        ORDER BY ln.lineIndex LIMIT 1";

        /// <summary>Merged seifs after @start (before @end when <paramref name="hasEnd"/>), in line order.</summary>
        internal static string TocSectionSeifStartsAfter(bool hasEnd) => @"
                    SELECT k.parentId, kl.lineIndex FROM line kl JOIN alt_toc_entry k ON k.lineId = kl.id
                    WHERE kl.bookId = @b AND k.structureId = @s AND k.parentId IS NOT NULL
                      AND kl.lineIndex > @start" + (hasEnd ? " AND kl.lineIndex < @end" : "") + @"
                    ORDER BY kl.lineIndex";

        /// <summary>tocText rows equal to @label or inside the ranges @lo{i}..@hi{i}.</summary>
        internal static string TocTextsByLabel(int rangeCount)
        {
            var sql = new System.Text.StringBuilder("SELECT id, text FROM tocText WHERE text = @label");
            for (int i = 0; i < rangeCount; i++) sql.Append($" OR (text >= @lo{i} AND text < @hi{i})");
            return sql.ToString();
        }

        /// <summary>tocText rows that are empty or inside the ranges @lo{i}..@hi{i}.</summary>
        internal static string TocTextsEmptyOrInRanges(int rangeCount)
        {
            var sql = new System.Text.StringBuilder("SELECT id, text FROM tocText WHERE text = ''");
            for (int i = 0; i < rangeCount; i++) sql.Append($" OR (text >= @lo{i} AND text < @hi{i})");
            return sql.ToString();
        }

        // ── Base texts of books (SeforimDbBaseTextLookup.cs) ─────────────────────────────

        internal static string BookBaseTextRows(string bookIdList) =>
            $"SELECT bookId, baseBookId FROM book_base_text WHERE bookId IN ({bookIdList}) AND baseBookId != bookId";

        internal static string DeclaredBaseLinkBooks(SeforimDbSchema schema, string bookIdList, string typeIdList)
        {
            string bp = schema.DeclaredBaseExpr("l");
            return $@"
                    SELECT l.targetBookId, l.sourceBookId, MAX({bp})
                    FROM link l
                    WHERE l.targetBookId IN ({bookIdList})
                      AND l.connectionTypeId IN ({typeIdList})
                      AND {bp} > 0
                      AND l.sourceBookId != l.targetBookId
                    GROUP BY l.targetBookId, l.sourceBookId";
        }

        /// <summary>How many dependant-type links each other book has into @bookId, declared or not.</summary>
        internal static string DependantLinkCountsInto(int typeCount) => $@"
                    SELECT l.sourceBookId, COUNT(*)
                    FROM link l
                    WHERE l.targetBookId = @bookId
                      AND l.connectionTypeId IN ({InPlaceholders("c", typeCount)})
                      AND l.sourceBookId != l.targetBookId
                    GROUP BY l.sourceBookId";

        internal static string BooksBasedOn(string baseBookIdList) =>
            $"SELECT DISTINCT bookId FROM book_base_text WHERE baseBookId IN ({baseBookIdList}) ORDER BY bookId";

        internal static string BaseCoverageCounts(SeforimDbSchema schema, string targetIdList, string sourceIdList, string typeIdList)
        {
            string bp = schema.DeclaredBaseExpr("l");
            return $@"
                SELECT l.targetBookId, l.sourceBookId, COUNT(DISTINCT l.targetLineId),
                       COUNT(DISTINCT CASE WHEN {bp} > 0 THEN l.targetLineId END)
                FROM link l
                WHERE l.targetBookId IN ({targetIdList})
                  AND l.sourceBookId IN ({sourceIdList})
                  AND l.connectionTypeId IN ({typeIdList})
                GROUP BY l.targetBookId, l.sourceBookId";
        }

        internal static string BaseTextBookFacts(int count) => $@"
                SELECT b.id, b.isBaseBook, b.orderIndex,
                       (SELECT cc.ancestorId FROM category_closure cc
                          JOIN category c ON c.id = cc.ancestorId AND c.level = 0
                         WHERE cc.descendantId = b.categoryId)
                FROM book b
                WHERE b.id IN ({InPlaceholders("b", count)})";

        // ── Line-content fragments ──────────────────────────────────────────────────────
        // The SQL fragments that differ between a database whose line text sits in `line` and
        // one whose line text sits in the `line_content` sidecar (SeforimLibrary schema 6+).
        //
        // WHY FRAGMENTS RATHER THAN TWO COPIES OF EVERY QUERY: more than thirty statements read
        // line text, and the only thing that changes between the two shapes is where the column
        // comes from. Writing each one twice would double the surface that has to stay in step
        // with the other backend's copy, and the two copies would drift silently - nothing fails
        // to compile when only one of them is edited. One fragment per shape, applied at the few
        // points that need it, keeps each query readable as a single statement.
        //
        // Every query that selects line text therefore takes the schema and asks for
        // ContentColumn (the expression that yields the text, aliased `content`) and
        // ContentJoin (the JOIN that makes that expression resolvable). The alias is always
        // `content`, on both shapes, so the readers are identical.

        /// <summary>
        /// The text expression for a line, aliased `content`. <paramref name="lineTableAlias"/>
        /// is the alias the query gave the `line` table ("l", "ln", "m", "n"); the sidecar is
        /// always joined as that alias + "_content" so a self-join (two line aliases in one
        /// statement) gets a distinct sidecar alias for each side.
        /// </summary>
        internal static string ContentColumn(SeforimDbSchema schema, string lineTableAlias)
            => schema.HasSplitLineContent
                ? "COALESCE(" + SidecarAlias(lineTableAlias) + ".content, '') AS content"
                : lineTableAlias + ".content";

        /// <summary>The same expression without the alias, for a query that selects the text
        /// alone (a scalar read) or wraps it in something else.</summary>
        internal static string ContentExpression(SeforimDbSchema schema, string lineTableAlias)
            => schema.HasSplitLineContent
                ? "COALESCE(" + SidecarAlias(lineTableAlias) + ".content, '')"
                : lineTableAlias + ".content";

        /// <summary>The raw text expression, WITHOUT the empty-string fallback - for the places
        /// that must tell a missing row from an empty one (version lines, see GetVersionLinesPaged).</summary>
        internal static string RawContentExpression(SeforimDbSchema schema, string lineTableAlias)
            => schema.HasSplitLineContent
                ? SidecarAlias(lineTableAlias) + ".content"
                : lineTableAlias + ".content";

        /// <summary>
        /// The JOIN that brings the text into scope, or an empty string when the text is already
        /// a column of `line`. LEFT JOIN, not JOIN: a line with no sidecar row must still come
        /// back, as an empty line rather than a vanished one. The join is on the sidecar's
        /// INTEGER PRIMARY KEY (SQLite's rowid): a direct row lookup, ~0.02 ms for a page of lines.
        /// </summary>
        internal static string ContentJoin(SeforimDbSchema schema, string lineTableAlias)
            => schema.HasSplitLineContent
                ? " LEFT JOIN line_content " + SidecarAlias(lineTableAlias) +
                  " ON " + SidecarAlias(lineTableAlias) + ".id = " + lineTableAlias + ".id"
                : string.Empty;

        /// <summary>
        /// A LIKE predicate against line text. NOTE: on a compressed database this matches
        /// against the COMPRESSED bytes and will find nothing; callers that search text must go
        /// through the full-text index instead (SeforimDbSchema.HasCompressedContent).
        /// </summary>
        internal static string ContentLikePredicate(SeforimDbSchema schema, string lineTableAlias, string parameterName)
            => RawContentExpression(schema, lineTableAlias) + " LIKE " + parameterName;

        /// <summary>The sidecar alias paired with a given `line` alias.</summary>
        private static string SidecarAlias(string lineTableAlias) => lineTableAlias + "_content";

        // Shorthands for the line-content fragments above, so a statement built by string
        // concatenation stays on one readable line.
        private static string C_ContentColumn(SeforimDbSchema schema, string lineAlias)
            => ContentColumn(schema, lineAlias);

        private static string C_ContentExpression(SeforimDbSchema schema, string lineAlias)
            => ContentExpression(schema, lineAlias);

        private static string C_ContentJoin(SeforimDbSchema schema, string lineAlias)
            => ContentJoin(schema, lineAlias);

        private static string C_RawContentExpression(SeforimDbSchema schema, string lineAlias)
            => RawContentExpression(schema, lineAlias);

        internal static string InPlaceholders(string prefix, int count)
        {
            var sb = new System.Text.StringBuilder();
            for (int i = 0; i < count; i++)
            {
                if (i > 0) sb.Append(", ");
                sb.Append('@').Append(prefix).Append(i);
            }
            return sb.ToString();
        }

        // ── Library update (SeforimLibraryDownload): patch, content hash, local version ─────────
        // Identifiers come from the patch file's own tables and the known table list, so they are
        // quoted here (QuoteIdentifier), never trusted raw.

        internal static string QuoteIdentifier(string identifier) => "\"" + identifier.Replace("\"", "\"\"") + "\"";

        /// <summary>A key of schema_meta (db_version, db_schema_version) in <paramref name="schema"/>.</summary>
        internal static string SchemaMetaValue(string schema) => $"SELECT value FROM {schema}.schema_meta WHERE key = $key LIMIT 1";

        /// <summary>Applied once per patch run, in this order.</summary>
        internal static readonly string[] PatchPragmas =
        {
            "PRAGMA foreign_keys = ON",
            "PRAGMA cache_size = -262144",
            "PRAGMA temp_store = FILE",
        };

        internal const string AttachPatch = "ATTACH DATABASE $path AS patch";
        internal const string DetachPatch = "DETACH DATABASE patch";
        // Raw BEGIN/COMMIT, not BeginTransaction(): the provider would then demand every command
        // carry the transaction object.
        internal const string BeginImmediate = "BEGIN IMMEDIATE";
        internal const string Commit = "COMMIT";
        internal const string Rollback = "ROLLBACK";
        internal const string DeferForeignKeys = "PRAGMA defer_foreign_keys = ON";

        internal static string TableExistsIn(string schema) =>
            $"SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=$name LIMIT 1";

        internal const string PatchMetaValue = "SELECT value FROM patch.patch_meta WHERE key = $key LIMIT 1";
        internal const string PatchMigrations = "SELECT sql FROM patch.migrations ORDER BY version ASC";

        internal static string PatchTableInfo(string table) => $"PRAGMA patch.table_info({QuoteIdentifier(table)})";
        internal static string PatchHasRows(string table) => $"SELECT 1 FROM patch.{QuoteIdentifier(table)} LIMIT 1";

        /// <summary>Insert-or-update of <paramref name="table"/> from the patch's <paramref name="patchTable"/>.
        /// An update only touches rows that differ (not updatable / no non-key column: insert only).
        /// "WHERE true" lets SQLite parse ON CONFLICT after a SELECT (the upsert-from-select ambiguity).</summary>
        internal static string PatchUpsert(string table, string patchTable, IReadOnlyList<string> columns, IReadOnlyList<string> primaryKey, bool updatable)
        {
            string columnList = string.Join(",", columns.Select(QuoteIdentifier));
            string keyList = string.Join(",", primaryKey.Select(QuoteIdentifier));
            var nonKey = columns.Where(c => !primaryKey.Contains(c, StringComparer.Ordinal)).ToList();
            string onConflict;
            if (!updatable || nonKey.Count == 0)
            {
                onConflict = $"ON CONFLICT({keyList}) DO NOTHING";
            }
            else
            {
                string target = QuoteIdentifier(table);
                string set = string.Join(",", nonKey.Select(c => $"{QuoteIdentifier(c)} = excluded.{QuoteIdentifier(c)}"));
                string changed = string.Join(" OR ", nonKey.Select(c =>
                    $"{target}.{QuoteIdentifier(c)} IS NOT excluded.{QuoteIdentifier(c)} COLLATE BINARY OR typeof({target}.{QuoteIdentifier(c)}) IS NOT typeof(excluded.{QuoteIdentifier(c)})"));
                onConflict = $"ON CONFLICT({keyList}) DO UPDATE SET {set} WHERE {changed}";
            }
            return $"INSERT INTO {QuoteIdentifier(table)} ({columnList}) SELECT {columnList} FROM patch.{QuoteIdentifier(patchTable)} WHERE true {onConflict}";
        }

        internal static string PatchDelete(string table, string patchTable, IReadOnlyList<string> primaryKey)
        {
            string keys = string.Join(",", primaryKey.Select(QuoteIdentifier));
            string target = primaryKey.Count == 1 ? keys : "(" + keys + ")";
            return $"DELETE FROM {QuoteIdentifier(table)} WHERE {target} IN (SELECT {keys} FROM patch.{QuoteIdentifier(patchTable)})";
        }

        internal const string AnalyzeSchema = "ANALYZE main.sqlite_schema";
        internal const string ClearStat1 = "DELETE FROM main.sqlite_stat1";
        internal const string ClearStat4 = "DELETE FROM main.sqlite_stat4";
        internal static string CopyStat1(string snapshotTable) =>
            $"INSERT INTO main.sqlite_stat1 (tbl, idx, stat) SELECT tbl, idx, stat FROM patch.{QuoteIdentifier(snapshotTable)}";

        internal static string QuotedTableInfo(string table) => $"PRAGMA table_info({QuoteIdentifier(table)})";

        /// <summary>The content hash's row read of <paramref name="table"/>: first one blob-mask integer
        /// per <paramref name="columnsPerMask"/> columns (bit i set = column i holds a blob), then every
        /// column, text as its raw bytes (CAST AS BLOB: decoding would drop a leading U+FEFF and change
        /// the hash), in <paramref name="orderBy"/> order.</summary>
        internal static string ContentHashRows(string table, IReadOnlyList<string> columns, IReadOnlyList<string> orderBy, int columnsPerMask)
        {
            var parts = new List<string>();
            for (int start = 0; start < columns.Count; start += columnsPerMask)
            {
                int end = Math.Min(start + columnsPerMask, columns.Count);
                var bits = new List<string>();
                for (int i = start; i < end; i++)
                    bits.Add($"((typeof({QuoteIdentifier(columns[i])})='blob')<<{i - start})");
                parts.Add(string.Join("|", bits));
            }
            foreach (string c in columns)
                parts.Add($"CASE WHEN typeof({QuoteIdentifier(c)})='text' THEN CAST({QuoteIdentifier(c)} AS BLOB) ELSE {QuoteIdentifier(c)} END");
            return $"SELECT {string.Join(",", parts)} FROM {QuoteIdentifier(table)} ORDER BY {string.Join(",", orderBy.Select(QuoteIdentifier))}";
        }

        // ── Parallel place (SeforimDbParallelPlace.cs): the commentary panel's linked book follows the reader ──

        public const string ParallelProfileTableName = "parallel_profile";
        public const string ParallelStateTableName = "parallel_state";

        /// <summary>Companion connection: creates the per-book profile tables when missing.</summary>
        public const string CreateParallelTables = @"
            CREATE TABLE IF NOT EXISTS parallel_profile (bookId INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL,
                hasRefs INTEGER NOT NULL, refsOrdered INTEGER NOT NULL, n2IsBaseSeif INTEGER NOT NULL,
                baseBookId INTEGER, defaultPart TEXT NOT NULL, parts TEXT NOT NULL, simanInTitle INTEGER NOT NULL,
                numberMap TEXT NOT NULL) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS parallel_state (signature TEXT NOT NULL);";
        public const string DropParallelTables = "DROP TABLE IF EXISTS parallel_profile; DROP TABLE IF EXISTS parallel_state;";
        public const string StoredParallelSignature = "SELECT signature FROM companion.parallel_state LIMIT 1";
        public const string ReplaceParallelState = "DELETE FROM parallel_state; INSERT INTO parallel_state (signature) VALUES ($signature)";
        public const string UpsertParallelProfile = @"
            INSERT OR REPLACE INTO parallel_profile (bookId, fingerprint, hasRefs, refsOrdered, n2IsBaseSeif, baseBookId, defaultPart, parts, simanInTitle, numberMap)
            VALUES ($bookId, $fingerprint, $hasRefs, $refsOrdered, $n2, $base, $defaultPart, $parts, $simanInTitle, $numberMap)";
        public const string StoredParallelProfile =
            "SELECT fingerprint, hasRefs, refsOrdered, n2IsBaseSeif, baseBookId, defaultPart, parts, simanInTitle, numberMap FROM companion.parallel_profile WHERE bookId = @bookId";

        /// <summary>A book's line count and id total (index only): moves when its lines change.</summary>
        public const string ParallelBookFingerprint = "SELECT COUNT(*), TOTAL(id), MAX(lineIndex) FROM line WHERE bookId = @bookId";

        /// <summary>A book's last lineIndex (one probe of the (bookId, lineIndex) index).</summary>
        public const string ParallelBookLastIndex = "SELECT MAX(lineIndex) FROM line WHERE bookId = @bookId";

        /// <summary>Every @step-th line of one book with its citation, in order: the profile's sample
        /// (a walk of the (bookId, lineIndex) index; rows read only for the sampled lines).</summary>
        public const string ParallelBookRefSample = @"
            SELECT id, heRef FROM line
            WHERE bookId = @bookId AND lineIndex % @step = 0 AND heRef IS NOT NULL ORDER BY lineIndex";

        /// <summary>The first lines with a citation from @fromIndex on (binary-search probe; index range).</summary>
        public const string ParallelRefsFrom = @"
            SELECT lineIndex, id, heRef FROM line
            WHERE bookId = @bookId AND lineIndex >= @fromIndex AND heRef IS NOT NULL
            ORDER BY lineIndex LIMIT @limit";

        /// <summary>One book's lines in [from, to): index, id and citation.</summary>
        public const string ParallelLineWindow = @"
            SELECT lineIndex, id, heRef FROM line
            WHERE bookId = @bookId AND lineIndex >= @fromIndex AND lineIndex < @toIndex ORDER BY lineIndex";

        public const string ParallelLineById = "SELECT bookId, lineIndex FROM line WHERE id = @id";

        /// <summary>Links between the given lines and any line of book @b, either direction:
        /// (reader line, other line, its index, type).</summary>
        public static string ParallelLinksToBook(int count) => $@"
            SELECT k.readerLine, k.other, o.lineIndex, k.typeId FROM (
                SELECT sourceLineId AS readerLine, targetLineId AS other, connectionTypeId AS typeId
                FROM link WHERE sourceLineId IN ({InPlaceholders("p", count)}) AND +targetBookId = @b
                UNION ALL
                SELECT targetLineId, sourceLineId, connectionTypeId
                FROM link WHERE targetLineId IN ({InPlaceholders("p", count)}) AND +sourceBookId = @b
            ) k JOIN line o ON o.id = k.other";

        public const string ParallelConnectionTypeByName = "SELECT id FROM connection_type WHERE name = @name";

        /// <summary>The book whose COMMENTARY links point at the given (sampled) lines of @bookId most
        /// (links run base -> commentary; (connectionTypeId, targetLineId) index).</summary>
        public static string ParallelBaseByLinks(int count) => $@"
            SELECT sourceBookId FROM link
            WHERE connectionTypeId = @type AND targetLineId IN ({InPlaceholders("p", count)}) AND +sourceBookId != @bookId
            GROUP BY sourceBookId ORDER BY COUNT(*) DESC LIMIT 1";

        public const string ParallelDeclaredBases = "SELECT baseBookId FROM book_base_text WHERE bookId = @bookId AND baseBookId != @bookId";

        /// <summary>COMMENTARY links base -> the given (sampled) lines with both citations, for the
        /// per-book n2 check ((connectionTypeId, targetLineId) index).</summary>
        public static string ParallelBaseLinkRefs(int count) => $@"
            SELECT s.heRef, t.heRef FROM link k
            JOIN line s ON s.id = k.sourceLineId JOIN line t ON t.id = k.targetLineId
            WHERE k.connectionTypeId = @type AND k.targetLineId IN ({InPlaceholders("p", count)}) AND +k.sourceBookId = @base
              AND s.heRef IS NOT NULL AND t.heRef IS NOT NULL";

        /// <summary>The TOC heading at or before a line (index walk backward from the line); of several on
        /// one line the deepest.</summary>
        public const string ParallelTocHeadingAtOrBefore = @"
            SELECT e.id FROM line l JOIN tocEntry e ON e.lineId = l.id
            WHERE l.bookId = @bookId AND l.lineIndex <= @lineIndex
            ORDER BY l.lineIndex DESC, e.level DESC, e.id DESC LIMIT 1";

        public const string ParallelLineTocEntryId = "SELECT tocEntryId FROM line WHERE id = @id";

        /// <summary>The deepest TOC heading on a line in [@fromIndex, @lineIndex], the last one first.</summary>
        public const string ParallelTocHeadingInWindow = @"
            SELECT e.id FROM line l JOIN tocEntry e ON e.lineId = l.id
            WHERE l.bookId = @bookId AND l.lineIndex BETWEEN @fromIndex AND @lineIndex
            ORDER BY l.lineIndex DESC, e.level DESC LIMIT 1";

        public const string ParallelTocSection = @"
            SELECT e.parentId, e.level, tt.text, e.lineId, l.lineIndex FROM tocEntry e
            JOIN tocText tt ON tt.id = e.textId LEFT JOIN line l ON l.id = e.lineId WHERE e.id = @id";

        /// <summary>Where a TOC section ends: the first heading after its line at its level or above (lines in
        /// order on (bookId, lineIndex), each line's heading by lineId; stops at the first hit).</summary>
        public const string ParallelTocSectionEnd = @"
            SELECT l.lineIndex FROM line l JOIN tocEntry e ON e.lineId = l.id
            WHERE l.bookId = @bookId AND l.lineIndex > @lineIndex AND e.level <= @level
            ORDER BY l.lineIndex LIMIT 1";

        public const string ParallelTocEntryById = @"
            SELECT e.parentId, tt.text FROM tocEntry e JOIN tocText tt ON tt.id = e.textId WHERE e.id = @id";

        /// <summary>Children of one TOC entry (parentId index), with their line.</summary>
        public const string ParallelTocChildren = @"
            SELECT e.id, tt.text, e.lineId, l.lineIndex, e.level FROM tocEntry e
            JOIN tocText tt ON tt.id = e.textId LEFT JOIN line l ON l.id = e.lineId
            WHERE e.parentId = @parentId";

        /// <summary>The children of one TOC entry whose text is exactly one of two titles, without reading
        /// the level: tocText by its text index, then tocEntry by (textId, level) narrowed to the book's id
        /// range (the index ends in the rowid), so only that book's entries of that text are touched.
        /// LIMIT 3: one row is all the walk takes; more is a tie it settles on the whole level.</summary>
        public const string ParallelTocChildByText = @"
            SELECT e.id, tt.text, e.lineId, l.lineIndex, e.level FROM tocText tt
            JOIN tocEntry e ON e.textId = tt.id LEFT JOIN line l ON l.id = e.lineId
            WHERE tt.text IN (@text, @clean) AND e.level = @level AND e.id BETWEEN @minId AND @maxId
              AND +e.parentId = @parentId LIMIT 3";

        /// <summary>A book's first and last TOC entry id (bookId index, one seek each).</summary>
        public const string ParallelTocIdBounds = @"
            SELECT (SELECT id FROM tocEntry WHERE bookId = @bookId ORDER BY id LIMIT 1),
                   (SELECT id FROM tocEntry WHERE bookId = @bookId ORDER BY id DESC LIMIT 1)";

        /// <summary>A book's TOC roots ((level, bookId) index; the unary + keeps the planner off the
        /// parentId index, whose NULL range holds every book's roots).</summary>
        public const string ParallelTocRoots = @"
            SELECT e.id, tt.text, e.lineId, l.lineIndex, e.level FROM tocEntry e
            JOIN tocText tt ON tt.id = e.textId LEFT JOIN line l ON l.id = e.lineId
            WHERE e.level = 0 AND e.bookId = @bookId AND +e.parentId IS NULL";
    }
}
