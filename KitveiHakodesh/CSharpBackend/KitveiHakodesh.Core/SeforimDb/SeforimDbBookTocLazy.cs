using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// One pane's tree as read by index: the children of a node (null = the roots) by window, a
    /// node's place among its siblings, a node by id. Rows are the pane's own (title-root strip,
    /// Seifim merge and alt group rows already applied), each sibling list in row order.
    /// </summary>
    internal interface IBookTocTreeRows
    {
        int ChildCount(long? parentId);
        List<BookTocNode> ChildRange(long? parentId, int offset, int count);
        /// <summary>How many siblings come before <paramref name="childId"/>.</summary>
        int ChildIndex(long? parentId, long childId);
        BookTocNode? Node(long id);
    }

    /// <summary>
    /// A pane of the book view's TOC tree read lazily: only the rows of the open nodes and of the
    /// window are read (IBookTocTreeRows), never the whole TOC. The answers are those of
    /// BookTocPane (TreeView's flattenVisible / changedSpans / ancestorPath) for a TOC whose rows
    /// are in tree order - every book but 117 of 8,299 in Otzaria's library (book-toc-lazy-probe.yml);
    /// in those the children now show under their parent, not at their id's place.
    /// </summary>
    public sealed class BookTocLazyPane
    {
        private const long RootKey = long.MinValue;
        private readonly IBookTocTreeRows _rows;
        private readonly object _sync;

        internal BookTocLazyPane(IBookTocTreeRows rows, object sync)
        {
            _rows = rows;
            _sync = sync;
        }

        private static long Key(long? parentId) => parentId ?? RootKey;
        private static long? Parent(long key) => key == RootKey ? null : key;

        /// <summary>The node's parent when that parent is a row of the pane (an orphan is a root, as in BookTocPane).</summary>
        private long? ParentOf(BookTocNode node) =>
            node.ParentId is long p && _rows.Node(p) != null ? p : null;

        /// <summary>The open nodes of an expand state that are shown (their ancestors open too):
        /// per parent, its open children by sibling index; per open node, the rows below it.</summary>
        private sealed class OpenTree
        {
            public readonly Dictionary<long, List<(int Index, long Id)>> OpenChildren = new();
            public readonly Dictionary<long, int> Below = new();
            public int Total;

            public List<(int Index, long Id)> Of(long key) =>
                OpenChildren.TryGetValue(key, out var list) ? list : new List<(int, long)>();
        }

        private OpenTree Build(IReadOnlySet<long> expanded)
        {
            var tree = new OpenTree();
            foreach (var id in expanded)
            {
                var node = _rows.Node(id);
                if (node == null || !node.HasChildren) continue;
                bool shown = true;
                var seen = new HashSet<long> { id };
                for (var p = ParentOf(node); p is long pid; )
                {
                    if (!expanded.Contains(pid) || !seen.Add(pid)) { shown = false; break; }
                    p = ParentOf(_rows.Node(pid)!);
                }
                if (!shown) continue;
                var parent = ParentOf(node);
                var key = Key(parent);
                if (!tree.OpenChildren.TryGetValue(key, out var list)) tree.OpenChildren[key] = list = new List<(int, long)>();
                list.Add((_rows.ChildIndex(parent, id), id));
            }
            foreach (var list in tree.OpenChildren.Values) list.Sort((a, b) => a.Index.CompareTo(b.Index));
            // Rows below each open node, deepest first (explicit stack: no recursion on depth).
            var order = new List<long>();
            var stack = new Stack<long>();
            stack.Push(RootKey);
            while (stack.Count > 0)
            {
                var key = stack.Pop();
                order.Add(key);
                foreach (var (_, child) in tree.Of(key)) stack.Push(child);
            }
            for (int i = order.Count - 1; i >= 0; i--)
            {
                var key = order[i];
                int below = _rows.ChildCount(Parent(key));
                foreach (var (_, child) in tree.Of(key)) below += tree.Below[child];
                if (key == RootKey) tree.Total = below;
                else tree.Below[key] = below;
            }
            return tree;
        }

        // ── Runs: the shown rows as runs of consecutive siblings ────────────────────

        /// <summary>Siblings [Start, End) of one parent, shown from row At on.</summary>
        private readonly record struct Run(long Key, int Start, int End, int At);

        /// <summary>The shown rows in order as runs (a few per open node), cut to rows [from, to).</summary>
        private List<Run> Runs(OpenTree tree, int from, int to)
        {
            var runs = new List<Run>();
            // Frames: (parent key, next sibling, index into its open children, row of that sibling).
            var frames = new Stack<(long Key, int Sibling, int OpenAt, int Row)>();
            frames.Push((RootKey, 0, 0, 0));
            while (frames.Count > 0)
            {
                var (key, sibling, openAt, row) = frames.Pop();
                if (row >= to) continue;
                var open = tree.Of(key);
                int count = _rows.ChildCount(Parent(key));
                if (openAt < open.Count)
                {
                    var (index, child) = open[openAt];
                    // Siblings up to and with the open child, then its rows, then the rest.
                    int end = index + 1;
                    if (row + (end - sibling) > from && end > sibling) runs.Add(new Run(key, sibling, end, row));
                    int childRow = row + (end - sibling);
                    int below = tree.Below[child];
                    frames.Push((key, end, openAt + 1, childRow + below));
                    if (childRow < to && childRow + below > from) frames.Push((child, 0, 0, childRow));
                }
                else if (count > sibling && row + (count - sibling) > from)
                {
                    runs.Add(new Run(key, sibling, count, row));
                }
            }
            return runs;
        }

        // ── The pane's questions ───────────────────────────────────────────────────

        /// <summary>BookTocPane.VisibleRows: the count of all shown rows and rows [from, to).</summary>
        public (int Total, List<BookTocPane.VisibleRow> Rows) VisibleRows(IReadOnlySet<long> expanded, int from, int to)
        {
            lock (_sync)
            {
                var tree = Build(expanded);
                var rows = new List<BookTocPane.VisibleRow>();
                foreach (var run in Runs(tree, from, to))
                {
                    int a = Math.Max(from, run.At), b = Math.Min(to, run.At + (run.End - run.Start));
                    if (a >= b) continue;
                    foreach (var n in _rows.ChildRange(Parent(run.Key), run.Start + (a - run.At), b - a))
                        rows.Add(new BookTocPane.VisibleRow(n, expanded.Contains(n.Id)));
                }
                return (tree.Total, rows);
            }
        }

        /// <summary>The row of a shown node, or -1.</summary>
        private int RowOf(OpenTree tree, long id)
        {
            var chain = new List<(long? Parent, long Id)>();
            var seen = new HashSet<long>();
            var node = _rows.Node(id);
            if (node == null) return -1;
            long current = id;
            while (true)
            {
                if (!seen.Add(current)) return -1;
                var parent = ParentOf(node!);
                chain.Add((parent, current));
                if (parent is not long p) break;
                if (!tree.Below.ContainsKey(p)) return -1;   // a closed (or hidden) ancestor
                current = p;
                node = _rows.Node(p);
            }
            int row = 0;
            for (int i = chain.Count - 1; i >= 0; i--)
            {
                var (parent, child) = chain[i];
                int index = _rows.ChildIndex(parent, child);
                row += index;
                foreach (var (openIndex, openId) in tree.Of(Key(parent)))
                    if (openIndex < index) row += tree.Below[openId];
                if (i > 0) row++;   // into the child's own rows
            }
            return row;
        }

        /// <summary>BookTocPane.RevealIndex: opens the ancestors (added to <paramref name="expanded"/>), then the row.</summary>
        public int RevealIndex(long id, HashSet<long> expanded)
        {
            lock (_sync)
            {
                var node = _rows.Node(id);
                if (node == null) return -1;
                var seen = new HashSet<long>();
                for (var p = ParentOf(node); p is long pid && seen.Add(pid); p = ParentOf(_rows.Node(pid)!))
                    expanded.Add(pid);
                return RowOf(Build(expanded), id);
            }
        }

        /// <summary>BookTocPane.AncestorsOfRow: the ancestors (root first) of a row, each with its row.</summary>
        public List<(BookTocNode Node, int Index)> AncestorsOfRow(IReadOnlySet<long> expanded, int rowIndex)
        {
            lock (_sync)
            {
                var result = new List<(BookTocNode, int)>();
                var tree = Build(expanded);
                if (rowIndex < 0 || rowIndex >= tree.Total) return result;
                BookTocNode? at = null;
                foreach (var run in Runs(tree, rowIndex, rowIndex + 1))
                {
                    if (rowIndex < run.At || rowIndex >= run.At + (run.End - run.Start)) continue;
                    var one = _rows.ChildRange(Parent(run.Key), run.Start + (rowIndex - run.At), 1);
                    if (one.Count > 0) at = one[0];
                }
                if (at == null) return result;
                var seen = new HashSet<long> { at.Id };
                for (var p = ParentOf(at); p is long pid && seen.Add(pid); )
                {
                    var n = _rows.Node(pid)!;
                    result.Add((n, RowOf(tree, pid)));
                    p = ParentOf(n);
                }
                result.Reverse();
                return result;
            }
        }

        /// <summary>BookTocPane.ChangedSpans, over runs (rows compared as (parent, sibling index)).</summary>
        public List<BookTocPane.RowSpan> ChangedSpans(IReadOnlySet<long> before, IReadOnlySet<long> after)
        {
            lock (_sync)
            {
                var bTree = Build(before);
                var aTree = Build(after);
                var b = new RunList(Runs(bTree, 0, int.MaxValue), bTree.Total);
                var a = new RunList(Runs(aTree, 0, int.MaxValue), aTree.Total);
                int shorterCount = Math.Min(b.Count, a.Count);
                int at = 0;
                while (at < shorterCount)
                {
                    int same = b.SameFrom(at, a, at);
                    if (same == 0) break;
                    at = Math.Min(shorterCount, at + same);
                }
                if (at == b.Count && at == a.Count) return new List<BookTocPane.RowSpan>();
                int tail = 0;
                while (tail < shorterCount - at)
                {
                    int same = b.SameBack(b.Count - 1 - tail, a, a.Count - 1 - tail);
                    if (same == 0) break;
                    tail = Math.Min(shorterCount - at, tail + same);
                }
                var single = new BookTocPane.RowSpan(at, b.Count - at - tail, a.Count - at - tail);
                if (b.Count == a.Count) return new List<BookTocPane.RowSpan> { single };
                bool isInsert = a.Count > b.Count;
                var longer = isInsert ? a : b;
                var shorter = isInsert ? b : a;
                var spans = new List<BookTocPane.RowSpan>();
                int i = 0, j = 0;
                while (i < longer.Count)
                {
                    if (j < shorter.Count)
                    {
                        int same = longer.SameFrom(i, shorter, j);
                        if (same > 0) { i += same; j += same; continue; }
                    }
                    int start = i;
                    i = j < shorter.Count ? longer.Find(shorter.At(j), i) : longer.Count;
                    spans.Add(isInsert ? new BookTocPane.RowSpan(start, 0, i - start) : new BookTocPane.RowSpan(start, i - start, 0));
                }
                if (j != shorter.Count) return new List<BookTocPane.RowSpan> { single };
                if (!isInsert) spans.Reverse();
                return spans;
            }
        }

        /// <summary>Shown rows as runs, with rows read as (parent, sibling index) - no row is read.</summary>
        private sealed class RunList
        {
            private readonly List<Run> _runs;
            public int Count { get; }

            public RunList(List<Run> runs, int count)
            {
                _runs = runs;
                Count = count;
            }

            private int RunAt(int row)
            {
                int lo = 0, hi = _runs.Count - 1;
                while (lo < hi)
                {
                    int mid = (lo + hi + 1) >> 1;
                    if (_runs[mid].At <= row) lo = mid; else hi = mid - 1;
                }
                return lo;
            }

            public (long Key, int Sibling) At(int row)
            {
                var r = _runs[RunAt(row)];
                return (r.Key, r.Start + (row - r.At));
            }

            /// <summary>How many rows from <paramref name="row"/> on equal <paramref name="other"/>'s from <paramref name="otherRow"/> on (one run's worth at most).</summary>
            public int SameFrom(int row, RunList other, int otherRow)
            {
                var r = _runs[RunAt(row)];
                var o = other._runs[other.RunAt(otherRow)];
                int mine = r.Start + (row - r.At), theirs = o.Start + (otherRow - o.At);
                if (r.Key != o.Key || mine != theirs) return 0;
                return Math.Min(r.End - mine, o.End - theirs);
            }

            /// <summary>As SameFrom, walking back from the rows given.</summary>
            public int SameBack(int row, RunList other, int otherRow)
            {
                var r = _runs[RunAt(row)];
                var o = other._runs[other.RunAt(otherRow)];
                int mine = r.Start + (row - r.At), theirs = o.Start + (otherRow - o.At);
                if (r.Key != o.Key || mine != theirs) return 0;
                return Math.Min(mine - r.Start, theirs - o.Start) + 1;
            }

            /// <summary>The row at or after <paramref name="from"/> that is the given row, or Count.</summary>
            public int Find((long Key, int Sibling) row, int from)
            {
                for (int k = RunAt(from); k < _runs.Count; k++)
                {
                    var r = _runs[k];
                    int first = Math.Max(r.Start, r.Start + (from - r.At));
                    if (r.Key == row.Key && row.Sibling >= first && row.Sibling < r.End) return r.At + (row.Sibling - r.Start);
                }
                return Count;
            }
        }

        /// <summary>BookTocPane.Children: every child of a node (null = the roots), in row order.</summary>
        public List<BookTocNode> Children(long? parentId)
        {
            lock (_sync)
            {
                if (parentId is long p && _rows.Node(p) == null) return new List<BookTocNode>();
                return _rows.ChildRange(parentId, 0, _rows.ChildCount(parentId));
            }
        }

        public BookTocNode? NodeById(long id)
        {
            lock (_sync) return _rows.Node(id);
        }

        /// <summary>BookTocPane.Chain: the node and its ancestors, root first.</summary>
        public List<BookTocNode> Chain(long id)
        {
            lock (_sync)
            {
                var chain = new List<BookTocNode>();
                var seen = new HashSet<long>();
                for (var n = _rows.Node(id); n != null && seen.Add(n.Id); n = ParentOf(n) is long p ? _rows.Node(p) : null)
                    chain.Add(n);
                chain.Reverse();
                return chain;
            }
        }

        /// <summary>BookTocPane.DisplayPath: "root · parent · node", or null for no such row.</summary>
        public string? DisplayPath(long id)
        {
            var chain = Chain(id);
            return chain.Count == 0 ? null : string.Join(" · ", chain.ConvertAll(n => n.Text));
        }
    }

    /// <summary>A pane's rows held in a list - an additional library's book, and the checks.</summary>
    internal sealed class BookTocListRows : IBookTocTreeRows
    {
        private readonly Dictionary<long, BookTocNode> _byId = new();
        private readonly Dictionary<long, List<BookTocNode>> _children = new();
        private readonly List<BookTocNode> _roots = new();

        public BookTocListRows(IReadOnlyList<BookTocNode> nodes)
        {
            foreach (var n in nodes) _byId[n.Id] = n;
            foreach (var n in nodes)
            {
                if (n.ParentId is long p && _byId.ContainsKey(p))
                {
                    if (!_children.TryGetValue(p, out var list)) _children[p] = list = new List<BookTocNode>();
                    list.Add(n);
                }
                else _roots.Add(n);
            }
        }

        private List<BookTocNode> Of(long? parentId) =>
            parentId is long p ? (_children.TryGetValue(p, out var l) ? l : new List<BookTocNode>()) : _roots;

        public int ChildCount(long? parentId) => Of(parentId).Count;

        public List<BookTocNode> ChildRange(long? parentId, int offset, int count)
        {
            var all = Of(parentId);
            int end = Math.Min(all.Count, offset + count);
            return offset >= end ? new List<BookTocNode>() : all.GetRange(offset, end - offset);
        }

        public int ChildIndex(long? parentId, long childId) => Of(parentId).FindIndex(n => n.Id == childId);

        public BookTocNode? Node(long id) => _byId.TryGetValue(id, out var n) ? n : null;
    }
}
