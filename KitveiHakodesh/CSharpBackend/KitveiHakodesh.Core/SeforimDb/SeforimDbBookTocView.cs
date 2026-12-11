using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using MessagePack;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>One TOC row as the book view's tree shows it.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class BookTocNode
    {
        public long Id { get; set; }
        public long? ParentId { get; set; }
        /// <summary>The level the tree indents by (after the title-root strip; -1 on alt group rows).</summary>
        public int Level { get; set; }
        public string Text { get; set; } = "";
        public long? LineId { get; set; }
        public int? LineIndex { get; set; }
        public bool HasChildren { get; set; }
        /// <summary>Set on rows merged in from an alt structure (main pane), or on every alt-pane row: its structure.</summary>
        public int? StructureId { get; set; }
    }

    /// <summary>
    /// One pane of a book's TOC (the main TOC, or every alt structure in one tree) held in the
    /// service, so the book view reads it by window: visible rows for an expand state, the entry
    /// at a line, a path, a search. The rows are the ones the view used to hold whole; every
    /// rule that shaped them there (title-root strip, alt group rows) is ported here unchanged.
    /// </summary>
    public sealed class BookTocPane
    {
        private readonly List<BookTocNode> _nodes;
        private readonly Dictionary<long, int> _positionOf;
        private readonly int[] _parent;
        private readonly List<int> _roots = new();
        private readonly List<int>?[] _children;
        private int[]? _byLine;   // positions with a line, ascending by line index (stable)
        private BookTocSearchTree? _searchTree;

        public BookTocPane(List<BookTocNode> nodes)
        {
            _nodes = nodes;
            _positionOf = new Dictionary<long, int>(nodes.Count);
            // On a repeated id the later node is the one found (as the view's search tree did).
            for (int i = 0; i < nodes.Count; i++) _positionOf[nodes[i].Id] = i;
            _parent = new int[nodes.Count];
            _children = new List<int>?[nodes.Count];
            for (int i = 0; i < nodes.Count; i++)
            {
                int p = nodes[i].ParentId is long pid && _positionOf.TryGetValue(pid, out var pp) ? pp : -1;
                _parent[i] = p;
                if (p < 0) _roots.Add(i);
                else (_children[p] ??= new List<int>()).Add(i);
            }
        }

        public int Count => _nodes.Count;
        public IReadOnlyList<BookTocNode> Nodes => _nodes;
        internal int[] ParentPositions => _parent;

        public BookTocNode? NodeById(long id) => _positionOf.TryGetValue(id, out var i) ? _nodes[i] : null;

        internal BookTocSearchTree SearchTree => _searchTree ??= new BookTocSearchTree(this);

        /// <summary>"root · parent · node" (the search results' subtitle and the breadcrumb).</summary>
        public string? DisplayPath(long id)
        {
            if (!_positionOf.TryGetValue(id, out var i)) return null;
            var parts = new List<string>();
            var seen = new HashSet<int>();
            for (; i >= 0 && seen.Add(i); i = _parent[i]) parts.Add(_nodes[i].Text);
            parts.Reverse();
            return string.Join(" · ", parts);
        }

        /// <summary>The node and its ancestors, root first.</summary>
        public List<BookTocNode> Chain(long id)
        {
            var chain = new List<BookTocNode>();
            if (!_positionOf.TryGetValue(id, out var i)) return chain;
            var seen = new HashSet<int>();
            for (; i >= 0 && seen.Add(i); i = _parent[i]) chain.Add(_nodes[i]);
            chain.Reverse();
            return chain;
        }

        /// <summary>One visible row: the node and whether it is open.</summary>
        public readonly record struct VisibleRow(BookTocNode Node, bool Expanded);

        /// <summary>
        /// The rows on screen for <paramref name="expanded"/> - TreeView's flattenVisible
        /// (treeViewRows.ts), ported as is: one pass in row order, a row hidden when its parent is
        /// hidden, a node with children hiding them unless open. The count of all visible rows
        /// and rows [from, to).
        /// </summary>
        public (int Total, List<VisibleRow> Rows) VisibleRows(IReadOnlySet<long> expanded, int from, int to)
        {
            var rows = new List<VisibleRow>(Math.Max(0, Math.Min(to - from, 1000)));
            var hidden = new HashSet<long>();
            int index = 0;
            foreach (var node in _nodes)
            {
                if (node.ParentId is long pid && hidden.Contains(pid)) { hidden.Add(node.Id); continue; }
                bool open = expanded.Contains(node.Id);
                if (index >= from && index < to) rows.Add(new VisibleRow(node, open));
                index++;
                if (node.HasChildren && !open) hidden.Add(node.Id);
            }
            return (index, rows);
        }

        /// <summary>The positions of the visible rows, in order (VisibleRows without the window).</summary>
        private List<int> VisiblePositions(IReadOnlySet<long> expanded)
        {
            var list = new List<int>();
            var hidden = new HashSet<long>();
            for (int i = 0; i < _nodes.Count; i++)
            {
                var node = _nodes[i];
                if (node.ParentId is long pid && hidden.Contains(pid)) { hidden.Add(node.Id); continue; }
                list.Add(i);
                if (node.HasChildren && !expanded.Contains(node.Id)) hidden.Add(node.Id);
            }
            return list;
        }

        /// <summary>One changed run of rows: at <c>At</c>, <c>Removed</c> rows became <c>Inserted</c> rows.</summary>
        public readonly record struct RowSpan(int At, int Removed, int Inserted);

        /// <summary>
        /// How the visible rows change from <paramref name="before"/> to <paramref name="after"/>
        /// (an expand or a collapse) - TreeView's changedSpans (treeViewRows.ts), ported as is:
        /// separate runs (a node's rows need not be contiguous), inserts first-first, removals
        /// last-first; a change that both adds and removes rows is one span.
        /// </summary>
        public List<RowSpan> ChangedSpans(IReadOnlySet<long> before, IReadOnlySet<long> after)
        {
            var b = VisiblePositions(before);
            var a = VisiblePositions(after);
            int shorterCount = Math.Min(b.Count, a.Count);
            int at = 0;
            while (at < shorterCount && b[at] == a[at]) at++;
            if (at == b.Count && at == a.Count) return new List<RowSpan>();
            int tail = 0;
            while (tail < shorterCount - at && b[b.Count - 1 - tail] == a[a.Count - 1 - tail]) tail++;
            var single = new RowSpan(at, b.Count - at - tail, a.Count - at - tail);
            if (b.Count == a.Count) return new List<RowSpan> { single };
            bool isInsert = a.Count > b.Count;
            var longer = isInsert ? a : b;
            var shorter = isInsert ? b : a;
            var spans = new List<RowSpan>();
            int i = 0, j = 0;
            while (i < longer.Count)
            {
                if (j < shorter.Count && longer[i] == shorter[j]) { i++; j++; continue; }
                int start = i;
                while (i < longer.Count && !(j < shorter.Count && longer[i] == shorter[j])) i++;
                spans.Add(isInsert ? new RowSpan(start, 0, i - start) : new RowSpan(start, i - start, 0));
            }
            if (j != shorter.Count) return new List<RowSpan> { single };
            if (!isInsert) spans.Reverse();
            return spans;
        }

        /// <summary>The ancestors (root first) of the row at <paramref name="rowIndex"/>, each with its
        /// own row index - what the sticky header shows (the ones scrolled above the top).</summary>
        public List<(BookTocNode Node, int Index)> AncestorsOfRow(IReadOnlySet<long> expanded, int rowIndex)
        {
            var result = new List<(BookTocNode, int)>();
            var visible = VisiblePositions(expanded);
            if (rowIndex < 0 || rowIndex >= visible.Count) return result;
            var indexOf = new Dictionary<int, int>(visible.Count);
            for (int k = 0; k < visible.Count; k++) indexOf[visible[k]] = k;
            var seen = new HashSet<int>();
            // ancestorPath walks parentId through the node map (treeViewRows.ts).
            for (int p = _parent[visible[rowIndex]]; p >= 0 && seen.Add(p); p = _parent[p])
                result.Add((_nodes[p], indexOf.TryGetValue(p, out var idx) ? idx : -1));
            result.Reverse();
            return result;
        }

        /// <summary>The row index of <paramref name="id"/> once its ancestors are open too (they
        /// are added to <paramref name="expanded"/>), or -1 when it is not shown.</summary>
        public int RevealIndex(long id, HashSet<long> expanded)
        {
            if (!_positionOf.TryGetValue(id, out var target)) return -1;
            var seen = new HashSet<int>();
            for (int p = _parent[target]; p >= 0 && seen.Add(p); p = _parent[p]) expanded.Add(_nodes[p].Id);
            var hidden = new HashSet<long>();
            int index = 0;
            for (int i = 0; i < _nodes.Count; i++)
            {
                var node = _nodes[i];
                if (node.ParentId is long pid && hidden.Contains(pid)) { hidden.Add(node.Id); continue; }
                if (i == target) return index;
                index++;
                if (node.HasChildren && !expanded.Contains(node.Id)) hidden.Add(node.Id);
            }
            return -1;
        }

        /// <summary>
        /// The main TOC's entry for a line, as the view's binary search found it: over the rows in
        /// their own order, rows without a line skipped, the last one at or before the line.
        /// </summary>
        public BookTocNode? EntryAtLineInRowOrder(int lineIndex)
        {
            int lo = 0, hi = _nodes.Count - 1;
            BookTocNode? result = null;
            while (lo <= hi)
            {
                int mid = (int)((uint)(lo + hi) >> 1);
                var e = _nodes[mid];
                if (e.LineIndex is not int li)
                {
                    bool found = false;
                    for (int i = mid - 1; i >= lo; i--)
                    {
                        if (_nodes[i].LineIndex != null) { hi = i; found = true; break; }
                    }
                    if (!found) lo = mid + 1;
                    continue;
                }
                if (li <= lineIndex) { result = e; lo = mid + 1; }
                else hi = mid - 1;
            }
            return result;
        }

        /// <summary>The last row at or before the line, over the rows sorted by line (stable) - the
        /// alt structures' lookup, since their ids are not always document order.</summary>
        public BookTocNode? EntryAtLineSorted(int lineIndex)
        {
            if (_byLine == null)
            {
                var withLine = new List<int>();
                for (int i = 0; i < _nodes.Count; i++) if (_nodes[i].LineIndex != null) withLine.Add(i);
                // Stable by line index (List.Sort is not stable: the position breaks ties).
                withLine.Sort((a, b) => _nodes[a].LineIndex!.Value != _nodes[b].LineIndex!.Value
                    ? _nodes[a].LineIndex!.Value.CompareTo(_nodes[b].LineIndex!.Value) : a.CompareTo(b));
                _byLine = withLine.ToArray();
            }
            BookTocNode? result = null;
            int lo = 0, hi = _byLine.Length - 1;
            while (lo <= hi)
            {
                int mid = (int)((uint)(lo + hi) >> 1);
                var e = _nodes[_byLine[mid]];
                if (e.LineIndex!.Value <= lineIndex) { result = e; lo = mid + 1; }
                else hi = mid - 1;
            }
            return result;
        }

        /// <summary>Rows whose line is in [fromLine, toLine], in row order (inline labels of a line window).</summary>
        public List<BookTocNode> RowsInLineRange(int fromLine, int toLine)
        {
            var rows = new List<BookTocNode>();
            foreach (var n in _nodes)
                if (n.LineIndex is int li && li >= fromLine && li <= toLine) rows.Add(n);
            return rows;
        }

        /// <summary>The children of a node (null = the roots), in row order.</summary>
        public List<BookTocNode> Children(long? parentId)
        {
            var list = new List<BookTocNode>();
            List<int>? positions;
            if (parentId is not long pid) positions = _roots;
            else if (_positionOf.TryGetValue(pid, out var p)) positions = _children[p];
            else positions = null;
            if (positions != null) foreach (var i in positions) list.Add(_nodes[i]);
            return list;
        }
    }

    /// <summary>The two panes of a book's TOC and the rules that build them from the database rows.</summary>
    public sealed class BookTocView
    {
        public int BookId { get; }
        public BookTocPane Main { get; }
        /// <summary>Null when the book has no alt structure.</summary>
        public BookTocPane? Alt { get; }
        /// <summary>The alt structures, preferred first (the pane's order).</summary>
        public List<AltTocStructureRow> AltStructures { get; }
        /// <summary>Added to every alt row's level when indenting: 1 under group rows.</summary>
        public int AltLevelOffset { get; }
        /// <summary>Per alt structure (preferred first): its own pane, for per-structure lookups.</summary>
        public List<BookTocPane> AltSections { get; }
        /// <summary>The inline alt-TOC labels by line, built once (BookTocLookups.Labels).</summary>
        internal Dictionary<int, BookTocLineLabels>? LabelsByLine;
        internal readonly object LabelsLock = new();

        private BookTocView(int bookId, BookTocPane main, BookTocPane? alt, List<AltTocStructureRow> structures,
            int levelOffset, List<BookTocPane> sections)
        {
            BookId = bookId; Main = main; Alt = alt; AltStructures = structures; AltLevelOffset = levelOffset; AltSections = sections;
        }

        /// <param name="structureTitle">The pane title of an alt structure (the view's own name for
        /// its key, else its Hebrew title) - the client's, since the names are its translations.</param>
        public static BookTocView Build(int bookId, string? bookTitle, List<TocEntryRow> mainRows,
            List<AltTocStructureWithEntries> alt, Func<AltTocStructureRow, string> structureTitle)
        {
            var main = new List<BookTocNode>(mainRows.Count);
            foreach (var r in mainRows) main.Add(ToNode(r, r.AltStructureId));
            if (!string.IsNullOrEmpty(bookTitle)) main = BookTocTitleRoots.Strip(main, bookTitle!, bookId, singleRootOnly: true);

            var sections = new List<AltTocStructureWithEntries>(alt);
            BookTocAltPreference.Sort(sections);
            var structures = sections.ConvertAll(s => s.Structure);
            var sectionPanes = sections.ConvertAll(s => new BookTocPane(s.Entries.ConvertAll(e => ToNode(e, s.Structure.Id))));

            BookTocPane? altPane = null;
            int offset = 0;
            if (sections.Count == 1)
            {
                altPane = new BookTocPane(sections[0].Entries.ConvertAll(e => ToNode(e, sections[0].Structure.Id)));
            }
            else if (sections.Count > 1)
            {
                offset = 1;
                var rows = new List<BookTocNode>();
                foreach (var s in sections)
                {
                    long groupId = -s.Structure.Id;
                    rows.Add(new BookTocNode
                    {
                        Id = groupId, ParentId = null, Level = -1, HasChildren = s.Entries.Count > 0,
                        Text = structureTitle(s.Structure), StructureId = s.Structure.Id,
                    });
                    foreach (var e in s.Entries)
                    {
                        var n = ToNode(e, s.Structure.Id);
                        if (n.ParentId == null) n.ParentId = groupId;
                        rows.Add(n);
                    }
                }
                altPane = new BookTocPane(rows);
            }
            return new BookTocView(bookId, new BookTocPane(main), altPane, structures, offset, sectionPanes);
        }

        private static BookTocNode ToNode(TocEntryRow r, int? structureId) => new()
        {
            Id = r.Id, ParentId = r.ParentId, Level = r.Level, Text = r.Text, LineId = r.LineId,
            LineIndex = r.LineIndex, HasChildren = r.HasChildren != 0, StructureId = structureId,
        };

        /// <summary>One search hit: the pane it came from (0 main, 1 alt) and the row.</summary>
        public readonly record struct SearchHit(int Pane, BookTocNode Node, string Path);

        /// <summary>The TOC search over both panes as one list (see BookTocSearchTree.SearchAcross).</summary>
        public List<SearchHit> Search(string query, int limit)
        {
            var parts = new List<BookTocPane> { Main };
            if (Alt != null && Main.Count > 0) parts.Add(Alt);
            else if (Alt != null && Main.Count == 0) parts = new List<BookTocPane> { Alt };
            var hits = BookTocSearchTree.SearchAcross(parts, query, limit);
            var result = new List<SearchHit>(hits.Count);
            foreach (var (part, position) in hits)
            {
                var pane = parts[part];
                int paneIndex = ReferenceEquals(pane, Main) ? 0 : 1;
                var node = pane.Nodes[position];
                result.Add(new SearchHit(paneIndex, node, pane.DisplayPath(node.Id) ?? node.Text));
            }
            return result;
        }
    }

    /// <summary>
    /// Removing root TOC entries that repeat the book title - the book view's rule, ported as is
    /// (tocSearchUtils.ts stripTocTitleRoots): quotes/maqaf stripped, the shorter word set a subset
    /// of the longer with at least 0.6 of its words, plus a list of books the ratio misses.
    /// </summary>
    public static class BookTocTitleRoots
    {
        private static readonly HashSet<int> ForceStripBookIds = new() { 6036, 6037, 6042, 6043, 6044 };

        /// <summary>Strip's rule for one root (the by-index TOC asks it of a book's single root).</summary>
        internal static bool StripsRoot(string bookTitle, int bookId, string rootText) =>
            ForceStripBookIds.Contains(bookId) || IsTitleVariant(bookTitle, rootText);

        private static string[] NormTitle(string s)
        {
            var sb = new StringBuilder(s.Length);
            foreach (var c in s)
            {
                bool strip = c == '"' || c == '-' || c == (char)0x05f4 || c == (char)0x05f3 || c == (char)0x201c
                    || c == (char)0x201d || c == (char)0x2018 || c == (char)0x2019 || c == (char)0x05be;
                if (!strip) sb.Append(c);
            }
            return BookTocSearchTree.SplitWhitespace(sb.ToString());
        }

        public static bool IsTitleVariant(string bookTitle, string rootText)
        {
            var bt = NormTitle(bookTitle);
            var rt = NormTitle(rootText);
            if (bt.Length == 0 || rt.Length == 0) return false;
            var (shorter, longer) = bt.Length <= rt.Length ? (bt, rt) : (rt, bt);
            if (shorter.Length < longer.Length * 0.6) return false;
            foreach (var w in shorter) if (Array.IndexOf(longer, w) < 0) return false;
            return true;
        }

        public static List<BookTocNode> Strip(List<BookTocNode> nodes, string bookTitle, int bookId, bool singleRootOnly)
        {
            if (string.IsNullOrEmpty(bookTitle) || nodes.Count == 0) return nodes;
            var roots = nodes.FindAll(n => n.ParentId == null);
            if (singleRootOnly && roots.Count != 1) return nodes;
            bool force = ForceStripBookIds.Contains(bookId);
            var rootIds = new HashSet<long>();
            foreach (var r in roots) if (force || IsTitleVariant(bookTitle, r.Text)) rootIds.Add(r.Id);
            if (rootIds.Count == 0) return nodes;
            var parentOf = new Dictionary<long, long?>(nodes.Count);
            foreach (var n in nodes) parentOf[n.Id] = n.ParentId;
            var under = new Dictionary<long, bool>();
            bool IsUnder(long id)
            {
                // Iterative walk up (a TOC may be deep), memoized per id.
                var path = new List<long>();
                bool result = false;
                long cur = id;
                while (true)
                {
                    if (under.TryGetValue(cur, out var known)) { result = known; break; }
                    path.Add(cur);
                    if (!parentOf.TryGetValue(cur, out var p) || p is not long pid) { result = false; break; }
                    if (rootIds.Contains(pid)) { result = true; break; }
                    if (path.Count > parentOf.Count) { result = false; break; }   // a cycle in bad data
                    cur = pid;
                }
                foreach (var x in path) under[x] = result;
                return result;
            }
            var kept = nodes.FindAll(n => !rootIds.Contains(n.Id));
            var lift = kept.ConvertAll(n => IsUnder(n.Id));
            for (int i = 0; i < kept.Count; i++)
            {
                var n = kept[i];
                if (n.ParentId is long pid && rootIds.Contains(pid)) n.ParentId = null;
                if (lift[i]) n.Level--;
            }
            return kept;
        }
    }

    /// <summary>Which alt structure leads the pane - the book view's order (altTocPreference.ts), ported as is.</summary>
    public static class BookTocAltPreference
    {
        public static int Priority(string key) => key.ToLowerInvariant() switch
        {
            "daf" => 0,
            "parasha" => 1,
            "hilchot" => 2,
            "chapters" or "chapter" => 3,
            "simannames" or "simanim" or "siman" => 4,
            "topic" => 5,
            "section" => 6,
            "seifim" => 200,
            "letter" => 201,
            _ => 100,
        };

        /// <summary>Stable: ties keep the database order.</summary>
        public static void Sort(List<AltTocStructureWithEntries> sections)
        {
            var indexed = new List<(AltTocStructureWithEntries S, int I)>(sections.Count);
            for (int i = 0; i < sections.Count; i++) indexed.Add((sections[i], i));
            indexed.Sort((a, b) =>
            {
                int c = Priority(a.S.Structure.Key).CompareTo(Priority(b.S.Structure.Key));
                return c != 0 ? c : a.I.CompareTo(b.I);
            });
            for (int i = 0; i < sections.Count; i++) sections[i] = indexed[i].S;
        }
    }

    /// <summary>
    /// The book view's TOC search (segmentSearchTree.ts SegmentSearchTree.searchAcross), ported
    /// as is so it finds and orders exactly what the view found: query words matched in order
    /// over a node's ancestor chain (each word a token prefix; first with the last word exact),
    /// scored by intra-segment spread plus 10 per segment boundary, bonded pairs of the best hit
    /// enforced, descendants of a hit dropped, at most <c>limit</c> results.
    /// </summary>
    internal sealed class BookTocSearchTree
    {
        private const int SegmentCrossingPenalty = 10;
        private readonly BookTocPane _pane;
        private readonly int[] _tokenStart;
        private readonly int[] _tokenIds;
        private readonly List<string> _vocab = new();

        public BookTocSearchTree(BookTocPane pane)
        {
            _pane = pane;
            var nodes = pane.Nodes;
            var idOf = new Dictionary<string, int>(StringComparer.Ordinal);
            _tokenStart = new int[nodes.Count + 1];
            var ids = new List<int>(nodes.Count * 3);
            for (int i = 0; i < nodes.Count; i++)
            {
                _tokenStart[i] = ids.Count;
                foreach (var token in Tokenize(nodes[i].Text))
                {
                    if (!idOf.TryGetValue(token, out var id))
                    {
                        id = _vocab.Count;
                        idOf[token] = id;
                        _vocab.Add(token);
                    }
                    ids.Add(id);
                }
            }
            _tokenStart[nodes.Count] = ids.Count;
            _tokenIds = ids.ToArray();
        }

        /// <summary>JavaScript's \s, for splitting the query as the view did.</summary>
        internal static bool IsJsWhitespace(char c) =>
            c == ' ' || (c >= (char)0x09 && c <= (char)0x0d) || c == (char)0xa0 || c == (char)0x1680
                || (c >= (char)0x2000 && c <= (char)0x200a) || c == (char)0x2028 || c == (char)0x2029
                || c == (char)0x202f || c == (char)0x205f || c == (char)0x3000 || c == (char)0xfeff;

        internal static string[] SplitWhitespace(string s)
        {
            var parts = new List<string>();
            int start = -1;
            for (int i = 0; i <= s.Length; i++)
            {
                bool ws = i == s.Length || IsJsWhitespace(s[i]);
                if (!ws) { if (start < 0) start = i; }
                else if (start >= 0) { parts.Add(s.Substring(start, i - start)); start = -1; }
            }
            return parts.ToArray();
        }

        private static bool IsWordCategory(UnicodeCategory c) => c is UnicodeCategory.UppercaseLetter
            or UnicodeCategory.LowercaseLetter or UnicodeCategory.TitlecaseLetter or UnicodeCategory.ModifierLetter
            or UnicodeCategory.OtherLetter or UnicodeCategory.DecimalDigitNumber or UnicodeCategory.LetterNumber
            or UnicodeCategory.OtherNumber;

        /// <summary>tokenizeSegmentText: lowercase; letters/digits form tokens; "." and ":" stay
        /// attached after a letter/digit (Talmud amud forms "י." / "י:").</summary>
        internal static List<string> Tokenize(string text)
        {
            var s = text.ToLowerInvariant();
            var tokens = new List<string>();
            var token = new StringBuilder();
            bool prevIsWord = false;
            int i = 0;
            while (i < s.Length)
            {
                char c = s[i];
                if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                {
                    if (IsWordCategory(CharUnicodeInfo.GetUnicodeCategory(s, i))) token.Append(c).Append(s[i + 1]);
                    else if (token.Length > 0) { tokens.Add(token.ToString()); token.Clear(); }
                    prevIsWord = false;
                    i += 2;
                    continue;
                }
                bool isWord = !char.IsSurrogate(c) && IsWordCategory(CharUnicodeInfo.GetUnicodeCategory(c));
                if (isWord || ((c == '.' || c == ':') && prevIsWord)) token.Append(c);
                else if (token.Length > 0) { tokens.Add(token.ToString()); token.Clear(); }
                prevIsWord = isWord;
                i++;
            }
            if (token.Length > 0) tokens.Add(token.ToString());
            return tokens;
        }

        private (bool[] Prefix, bool[] Exact)[] MatchersFor(string[] words)
        {
            var result = new (bool[], bool[])[words.Length];
            for (int w = 0; w < words.Length; w++)
            {
                var word = words[w];
                var prefix = new bool[_vocab.Count];
                var exact = new bool[_vocab.Count];
                for (int id = 0; id < _vocab.Count; id++)
                {
                    var t = _vocab[id];
                    if (t.Length < word.Length || !t.StartsWith(word, StringComparison.Ordinal)) continue;
                    prefix[id] = true;
                    if (t.Length == word.Length) exact[id] = true;
                    else if (t.Length == word.Length + 1 && (t[word.Length] == '.' || t[word.Length] == ':')) exact[id] = true;
                }
                result[w] = (prefix, exact);
            }
            return result;
        }

        private void SegmentsOf(int index, List<int> output)
        {
            output.Clear();
            var parent = _pane.ParentPositions;
            // Bounded by the node count: a parent cycle in bad data must not hang the search.
            for (int i = index; i >= 0 && output.Count <= parent.Length; i = parent[i]) output.Add(i);
            output.Reverse();
        }

        private double Score(List<int> segs, (bool[] Prefix, bool[] Exact)[] words, bool lastWordExact, out int[] segIndices)
        {
            segIndices = new int[words.Length];
            var tokenIndices = new int[words.Length];
            int segFrom = 0;
            for (int wi = 0; wi < words.Length; wi++)
            {
                var match = lastWordExact && wi == words.Length - 1 ? words[wi].Exact : words[wi].Prefix;
                bool found = false;
                for (int si = segFrom; si < segs.Count && !found; si++)
                {
                    int node = segs[si];
                    int start = _tokenStart[node], end = _tokenStart[node + 1];
                    for (int k = start; k < end; k++)
                    {
                        if (!match[_tokenIds[k]]) continue;
                        segIndices[wi] = si;
                        tokenIndices[wi] = k - start;
                        segFrom = si;
                        found = true;
                        break;
                    }
                }
                if (!found) return double.PositiveInfinity;
            }
            double score = 0;
            for (int i = 1; i < words.Length; i++)
            {
                if (segIndices[i] == segIndices[i - 1]) score += tokenIndices[i] - tokenIndices[i - 1];
                else score += (segIndices[i] - segIndices[i - 1]) * SegmentCrossingPenalty;
            }
            return score;
        }

        private bool HasMatchedAncestor(int position, HashSet<int> matched)
        {
            var parent = _pane.ParentPositions;
            int steps = 0;
            for (int i = parent[position]; i >= 0 && steps++ <= parent.Length; i = parent[i]) if (matched.Contains(i)) return true;
            return false;
        }

        private readonly record struct Hit(int Part, int Position, double Score, int[] SegIndices, int Order);

        /// <summary>Hits as (part, node position), best first.</summary>
        public static List<(int Part, int Position)> SearchAcross(List<BookTocPane> panes, string query, int limit)
        {
            var words = SplitWhitespace(query.Trim().ToLowerInvariant());
            var result = new List<(int, int)>();
            if (words.Length == 0) return result;
            var trees = panes.ConvertAll(p => p.SearchTree);
            var matchers = trees.ConvertAll(t => t.MatchersFor(words));
            var scratch = new List<int>();

            List<Hit> ScoreAll(bool lastWordExact)
            {
                var output = new List<Hit>();
                for (int part = 0; part < trees.Count; part++)
                {
                    var tree = trees[part];
                    for (int n = 0; n < tree._pane.Count; n++)
                    {
                        tree.SegmentsOf(n, scratch);
                        double score = tree.Score(scratch, matchers[part], lastWordExact, out var segIndices);
                        if (!double.IsPositiveInfinity(score)) output.Add(new Hit(part, n, score, segIndices, output.Count));
                    }
                }
                return output;
            }

            var scored = ScoreAll(true);
            if (scored.Count == 0) scored = ScoreAll(false);
            if (scored.Count == 0) return result;
            // Stable by score, like Array.prototype.sort.
            scored.Sort((a, b) => a.Score != b.Score ? a.Score.CompareTo(b.Score) : a.Order.CompareTo(b.Order));

            var best = scored[0];
            var bonded = new bool[words.Length - 1];
            for (int i = 0; i < bonded.Length; i++) bonded[i] = best.SegIndices[i] == best.SegIndices[i + 1];
            var filtered = scored.FindAll(h =>
            {
                for (int i = 0; i < bonded.Length; i++)
                    if (bonded[i] && h.SegIndices[i] != h.SegIndices[i + 1]) return false;
                return true;
            });

            var matched = trees.ConvertAll(_ => new HashSet<int>());
            foreach (var h in filtered) matched[h.Part].Add(h.Position);
            foreach (var h in filtered)
            {
                if (trees[h.Part].HasMatchedAncestor(h.Position, matched[h.Part])) continue;
                result.Add((h.Part, h.Position));
                if (result.Count >= limit) break;
            }
            return result;
        }
    }
}
