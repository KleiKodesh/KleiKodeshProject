using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The main TOC of a book read by index (SeforimDbQueries' BookToc readers), with the rules
    /// BookTocView.Build applies to the whole list: a mergeable Seifim structure's seifim as the
    /// simanim's children (SeifimTocMerge), and the title root stripped (BookTocTitleRoots.Strip,
    /// single root only: every level one less). Reads: the roots (a few hundred at most), the
    /// children of a node by window, a node by id, the entry at a line. Caches only what it read, bounded.
    /// THINKING only.
    /// </summary>
    internal sealed class BookTocMainIndexRows : IBookTocTreeRows
    {
        /// <summary>Sibling lists up to this size are read whole once; longer ones by window.</summary>
        private const int WholeListLimit = 1000;
        private const int CacheLimit = 20_000;

        private readonly SeforimDbQueries _db;
        private readonly int _bookId;
        private readonly long? _strippedRootId;
        private readonly int _levelShift;
        private readonly List<BookTocNode>? _roots;
        private readonly int? _seifimId;
        /// <summary>Main twin -> the siman whose seifim it takes (the last siman on it, as the merge's map).</summary>
        private readonly Dictionary<long, long> _simanOfTwin = new();
        private readonly Dictionary<long, long> _twinOfSiman = new();
        private readonly Dictionary<long, BookTocNode?> _nodes = new();
        private readonly Dictionary<long, int> _counts = new();
        private readonly Dictionary<long, List<BookTocNode>> _lists = new();

        public int? SeifimStructureId => _seifimId;

        public BookTocMainIndexRows(SeforimDbQueries db, int bookId, string? bookTitle, int? mergeableSeifimId)
        {
            _db = db;
            _bookId = bookId;
            _seifimId = mergeableSeifimId;
            if (mergeableSeifimId is int sid)
            {
                // SeifimTocMerge: every siman needs its twin (the last main leaf on its line, same
                // text), else nothing is merged.
                var twins = db.ReadBookTocSeifimTwins(bookId, sid);
                bool all = twins.TrueForAll(t => t.TwinId != null && t.SameText);
                if (all)
                    foreach (var (siman, twin, _) in twins)
                    {
                        _simanOfTwin[twin!.Value] = siman;
                        _twinOfSiman[siman] = twin.Value;
                    }
            }
            var rootRows = db.ReadBookTocRootLevel(bookId) is int level ? db.ReadBookTocMainRoots(bookId, level) : new List<TocEntryRow>();
            if (rootRows.Count == 1 && !string.IsNullOrEmpty(bookTitle) && BookTocTitleRoots.StripsRoot(bookTitle!, bookId, rootRows[0].Text))
            {
                _strippedRootId = rootRows[0].Id;
                _levelShift = -1;
            }
            else _roots = rootRows.ConvertAll(ToNode);
        }

        private BookTocNode ToNode(TocEntryRow r) => new()
        {
            Id = r.Id,
            ParentId = r.ParentId == _strippedRootId ? null : r.ParentId,
            Level = r.Level + _levelShift,
            Text = r.Text,
            LineId = r.LineId,
            LineIndex = r.LineIndex,
            HasChildren = r.HasChildren != 0 || _simanOfTwin.ContainsKey(r.Id),
        };

        /// <summary>A seif row of the Seifim structure as the main TOC holds it, or null when it is not merged.</summary>
        private BookTocNode? SeifNode(TocEntryRow k)
        {
            if (k.ParentId is not long siman || !_twinOfSiman.TryGetValue(siman, out var twin)) return null;
            if (!_simanOfTwin.TryGetValue(twin, out var current) || current != siman) return null;
            var twinNode = Node(twin);
            if (twinNode == null) return null;
            return new BookTocNode
            {
                Id = SeifimTocMerge.MergedAltEntryIdOffset + k.Id,
                ParentId = twin,
                Level = twinNode.Level + 1,
                Text = k.Text,
                LineId = k.LineId,
                LineIndex = k.LineIndex,
                HasChildren = false,
                StructureId = _seifimId,
            };
        }

        private void Remember(BookTocNode n)
        {
            if (_nodes.Count >= CacheLimit) _nodes.Clear();
            _nodes[n.Id] = n;
        }

        public BookTocNode? Node(long id)
        {
            if (_nodes.TryGetValue(id, out var known)) return known;
            BookTocNode? node = null;
            if (id == _strippedRootId) node = null;
            else if (_seifimId is int sid && id >= SeifimTocMerge.MergedAltEntryIdOffset)
            {
                if (_db.ReadBookTocAltById(id - SeifimTocMerge.MergedAltEntryIdOffset) is { } alt && alt.StructureId == sid)
                    node = SeifNode(alt.Row);
            }
            else if (_db.ReadBookTocMainById(_bookId, id) is { } row) node = ToNode(row);
            if (_nodes.Count >= CacheLimit) _nodes.Clear();
            _nodes[id] = node;
            return node;
        }

        /// <summary>The database parent a pane parent reads its children from: (main parent, alt siman).</summary>
        private (long? Main, long? Siman) Source(long? parentId)
        {
            if (parentId is not long p) return (_strippedRootId, null);
            return _simanOfTwin.TryGetValue(p, out var siman) ? (null, siman) : (p, null);
        }

        public int ChildCount(long? parentId)
        {
            if (parentId == null && _roots != null) return _roots.Count;
            long key = parentId ?? long.MinValue;
            if (_counts.TryGetValue(key, out var known)) return known;
            var (main, siman) = Source(parentId);
            int count = siman is long s ? _db.ReadBookTocAltChildCount(s) : main is long m ? _db.ReadBookTocMainChildCount(m) : 0;
            if (_counts.Count >= CacheLimit) _counts.Clear();
            _counts[key] = count;
            return count;
        }

        private List<BookTocNode> Read(long? parentId, int offset, int count)
        {
            var (main, siman) = Source(parentId);
            var list = new List<BookTocNode>();
            if (siman is long s)
            {
                foreach (var (row, _) in _db.ReadBookTocAltChildren(s, offset, count))
                    if (SeifNode(row) is { } n) list.Add(n);
            }
            else if (main is long m)
            {
                foreach (var row in _db.ReadBookTocMainChildren(m, offset, count)) list.Add(ToNode(row));
            }
            foreach (var n in list) Remember(n);
            return list;
        }

        private List<BookTocNode>? WholeList(long? parentId)
        {
            if (parentId == null && _roots != null) return _roots;
            long key = parentId ?? long.MinValue;
            if (_lists.TryGetValue(key, out var known)) return known;
            int count = ChildCount(parentId);
            if (count > WholeListLimit) return null;
            var list = Read(parentId, 0, count);
            if (_lists.Count >= CacheLimit / WholeListLimit + 64) _lists.Clear();
            _lists[key] = list;
            return list;
        }

        public List<BookTocNode> ChildRange(long? parentId, int offset, int count)
        {
            if (WholeList(parentId) is { } all)
            {
                int end = Math.Min(all.Count, offset + count);
                return offset >= end ? new List<BookTocNode>() : all.GetRange(offset, end - offset);
            }
            return Read(parentId, offset, count);
        }

        public int ChildIndex(long? parentId, long childId)
        {
            if (WholeList(parentId) is { } all) return all.FindIndex(n => n.Id == childId);
            var (main, siman) = Source(parentId);
            if (siman is long s) return _db.ReadBookTocAltChildIndex(s, childId - SeifimTocMerge.MergedAltEntryIdOffset);
            return main is long m ? _db.ReadBookTocMainChildIndex(m, childId) : -1;
        }

        // ── Lines ────────────────────────────────────────────────────────────────

        /// <summary>The last row (in row order) on a line at or before <paramref name="lineIndex"/>.</summary>
        public BookTocNode? AtLine(int lineIndex)
        {
            var main = _db.ReadBookTocMainAtLine(_bookId, lineIndex, _strippedRootId ?? -1) is long m ? Node(m) : null;
            BookTocNode? seif = null;
            if (_seifimId is int sid && _simanOfTwin.Count > 0 && _db.ReadBookTocSeifAtLine(_bookId, sid, lineIndex) is long k)
                seif = Node(SeifimTocMerge.MergedAltEntryIdOffset + k);
            if (seif == null) return main;
            if (main == null) return seif;
            int ml = main.LineIndex ?? int.MinValue, sl = seif.LineIndex ?? int.MinValue;
            if (ml != sl) return sl > ml ? seif : main;
            // One line: a seif comes right after its siman's twin, before the main rows after it.
            return seif.ParentId >= main.Id ? seif : main;
        }

        /// <summary>The first row (in row order) on the line: its main entry, else a merged seif on it.</summary>
        public BookTocNode? OnLine(long lineId)
        {
            foreach (var r in _db.ReadBookTocMainOnLine(_bookId, lineId))
            {
                if (r.Id == _strippedRootId) continue;
                var n = ToNode(r);
                Remember(n);
                return n;
            }
            if (_seifimId is int sid && _simanOfTwin.Count > 0)
            {
                BookTocNode? first = null;
                foreach (var (r, _) in _db.ReadBookTocAltOnLine(sid, lineId))
                    if (SeifNode(r) is { } n && (first == null || n.ParentId < first.ParentId)) first = n;
                return first;
            }
            return null;
        }

        /// <summary>The rows on lines [fromLine, toLine], in row order (a seif right after its twin).</summary>
        public List<BookTocNode> InLineRange(int fromLine, int toLine)
        {
            var rows = new List<(long Order, long Sub, BookTocNode Node)>();
            foreach (var r in _db.ReadBookTocMainInLineRange(_bookId, fromLine, toLine))
            {
                if (r.Id == _strippedRootId) continue;
                var n = ToNode(r);
                Remember(n);
                rows.Add((n.Id, -1, n));
            }
            if (_seifimId is int sid && _simanOfTwin.Count > 0)
                foreach (var (r, _) in _db.ReadBookTocAltInLineRange(_bookId, sid, fromLine, toLine))
                    if (SeifNode(r) is { } n) rows.Add((n.ParentId!.Value, r.Id, n));
            rows.Sort((a, b) => a.Order != b.Order ? a.Order.CompareTo(b.Order) : a.Sub.CompareTo(b.Sub));
            return rows.ConvertAll(x => x.Node);
        }

        /// <summary>BookTocLookups.Landmarks from ints only: per level (coarse first) its rows' lines, ascending.</summary>
        public List<(int Level, List<int> LineIndexes)> Landmarks()
        {
            var byLevel = new Dictionary<int, List<int>>();
            var levelOf = new Dictionary<long, int>();
            void Add(int level, int line)
            {
                if (!byLevel.TryGetValue(level, out var tier)) byLevel[level] = tier = new List<int>();
                tier.Add(line);
            }
            foreach (var (level, line, id) in _db.ReadBookTocMainLandmarks(_bookId))
            {
                if (id == _strippedRootId) continue;
                levelOf[id] = level + _levelShift;
                Add(level + _levelShift, line);
            }
            if (_seifimId is int sid && _simanOfTwin.Count > 0)
                foreach (var (siman, line) in _db.ReadBookTocSeifimLines(sid))
                    if (_twinOfSiman.TryGetValue(siman, out var twin) && _simanOfTwin[twin] == siman && levelOf.TryGetValue(twin, out var twinLevel))
                        Add(twinLevel + 1, line);
            var levels = new List<int>(byLevel.Keys);
            levels.Sort();
            return levels.ConvertAll(l => { var t = byLevel[l]; t.Sort(); return (l, t); });
        }

        /// <summary>mergedAltTocSections' rows of the merged Seifim structure: the simanim's twins (row
        /// order), then the seifim (row order) - the whole structure is read (the inline labels'
        /// statistics need every row). Null when nothing is merged.</summary>
        public (int StructureId, List<BookTocNode> Rows)? MergedSection()
        {
            if (_seifimId is not int sid || _simanOfTwin.Count == 0) return null;
            var seifs = new List<(long Twin, long Id, BookTocNode Node)>();
            foreach (var r in _db.GetAllAltTocEntries(sid))
                if (SeifNode(r) is { } n) seifs.Add((n.ParentId!.Value, r.Id, n));
            if (seifs.Count == 0) return null;
            seifs.Sort((a, b) => a.Twin != b.Twin ? a.Twin.CompareTo(b.Twin) : a.Id.CompareTo(b.Id));
            var twins = new SortedSet<long>();
            foreach (var s in seifs) twins.Add(s.Twin);
            var rows = new List<BookTocNode>();
            foreach (var twin in twins) if (Node(twin) is { } t) rows.Add(t);
            foreach (var s in seifs) rows.Add(s.Node);
            return (sid, rows);
        }

        /// <summary>The pane's row count (BookTocView's Main.Count).</summary>
        public int Count()
        {
            int count = _db.ReadBookTocMainCount(_bookId) - (_strippedRootId != null ? 1 : 0);
            if (_seifimId is int sid && _simanOfTwin.Count > 0)
            {
                count += _db.ReadBookTocSeifimCount(sid);
                // A siman whose twin another siman took (same line) adds no seifim (SeifimTocMerge keeps the last).
                foreach (var (siman, twin) in _twinOfSiman)
                    if (_simanOfTwin[twin] != siman) count -= _db.ReadBookTocAltChildCount(siman);
            }
            return count;
        }
    }

    /// <summary>
    /// The alt TOCs of a book read by index: one structure as the pane, or (several) each under a
    /// group row (id -structureId, level -1) in preference order, as BookTocView.Build. A section
    /// is one structure as stored (its roots without the group parent). THINKING only.
    /// </summary>
    internal sealed class BookTocAltIndexRows : IBookTocTreeRows
    {
        private const int WholeListLimit = 1000;
        private const int CacheLimit = 20_000;

        private readonly SeforimDbQueries _db;
        private readonly int _bookId;
        private readonly List<AltTocStructureRow> _structures;
        private readonly Dictionary<int, int> _sectionOf = new();
        private readonly int[] _counts;
        private readonly List<BookTocNode> _groups = new();
        private readonly Dictionary<int, List<BookTocNode>> _roots = new();
        private readonly Dictionary<long, BookTocNode?> _raw = new();
        private readonly Dictionary<long, int> _childCounts = new();
        private readonly Dictionary<long, List<BookTocNode>> _lists = new();

        private bool Grouped => _structures.Count > 1;

        public BookTocAltIndexRows(SeforimDbQueries db, int bookId, List<AltTocStructureRow> structures, Func<AltTocStructureRow, string> structureTitle)
        {
            _db = db;
            _bookId = bookId;
            _structures = structures;
            _counts = new int[structures.Count];
            for (int i = 0; i < structures.Count; i++)
            {
                _sectionOf[structures[i].Id] = i;
                _counts[i] = db.ReadBookTocAltCount(structures[i].Id);
            }
            if (Grouped)
                for (int i = 0; i < structures.Count; i++)
                    _groups.Add(new BookTocNode
                    {
                        Id = -structures[i].Id, ParentId = null, Level = -1, HasChildren = _counts[i] > 0,
                        Text = structureTitle(structures[i]), StructureId = structures[i].Id,
                    });
        }

        /// <summary>The pane's row count (BookTocView's Alt.Count).</summary>
        public int Count()
        {
            int count = Grouped ? _structures.Count : 0;
            foreach (var c in _counts) count += c;
            return count;
        }

        private static BookTocNode ToNode(TocEntryRow r, int structureId) => new()
        {
            Id = r.Id, ParentId = r.ParentId, Level = r.Level, Text = r.Text, LineId = r.LineId,
            LineIndex = r.LineIndex, HasChildren = r.HasChildren != 0, StructureId = structureId,
        };

        /// <summary>A section root as the pane shows it: under its group row when grouped.</summary>
        private BookTocNode InPane(BookTocNode raw)
        {
            if (!Grouped || raw.ParentId != null) return raw;
            return new BookTocNode
            {
                Id = raw.Id, ParentId = -raw.StructureId!.Value, Level = raw.Level, Text = raw.Text, LineId = raw.LineId,
                LineIndex = raw.LineIndex, HasChildren = raw.HasChildren, StructureId = raw.StructureId,
            };
        }

        private void Remember(BookTocNode raw)
        {
            if (_raw.Count >= CacheLimit) _raw.Clear();
            _raw[raw.Id] = raw;
        }

        /// <summary>A row of one of the book's structures as stored, or null.</summary>
        public BookTocNode? Raw(long id)
        {
            if (_raw.TryGetValue(id, out var known)) return known;
            BookTocNode? node = null;
            if (_db.ReadBookTocAltById(id) is { } r && _sectionOf.ContainsKey(r.StructureId)) node = ToNode(r.Row, r.StructureId);
            if (_raw.Count >= CacheLimit) _raw.Clear();
            _raw[id] = node;
            return node;
        }

        private List<BookTocNode> RootsOf(int section)
        {
            if (_roots.TryGetValue(section, out var known)) return known;
            var list = _db.ReadBookTocAltRoots(_structures[section].Id).ConvertAll(x => ToNode(x.Row, x.StructureId));
            foreach (var n in list) Remember(n);
            _roots[section] = list;
            return list;
        }

        public BookTocNode? Node(long id)
        {
            if (id < 0) return Grouped && _sectionOf.TryGetValue((int)-id, out var s) ? _groups[s] : null;
            return Raw(id) is { } raw ? InPane(raw) : null;
        }

        /// <summary>The pane's list for a parent when it is known whole: the groups, a section's roots, or a cached list.</summary>
        private List<BookTocNode>? WholeList(long? parentId)
        {
            if (parentId is not long p) return Grouped ? _groups : _structures.Count == 1 ? RootsOf(0).ConvertAll(InPane) : new List<BookTocNode>();
            if (p < 0) return _sectionOf.TryGetValue((int)-p, out var s) && Grouped ? RootsOf(s).ConvertAll(InPane) : new List<BookTocNode>();
            if (_lists.TryGetValue(p, out var known)) return known;
            int count = ChildCount(p);
            if (count > WholeListLimit) return null;
            var list = Read(p, 0, count);
            if (_lists.Count >= CacheLimit / WholeListLimit + 64) _lists.Clear();
            _lists[p] = list;
            return list;
        }

        private List<BookTocNode> Read(long parentId, int offset, int count)
        {
            var list = _db.ReadBookTocAltChildren(parentId, offset, count).ConvertAll(x => ToNode(x.Row, x.StructureId));
            foreach (var n in list) Remember(n);
            return list;
        }

        public int ChildCount(long? parentId)
        {
            if (parentId is not long p || p < 0) return WholeList(parentId)!.Count;
            if (_childCounts.TryGetValue(p, out var known)) return known;
            int count = _db.ReadBookTocAltChildCount(p);
            if (_childCounts.Count >= CacheLimit) _childCounts.Clear();
            _childCounts[p] = count;
            return count;
        }

        public List<BookTocNode> ChildRange(long? parentId, int offset, int count)
        {
            if (WholeList(parentId) is { } all)
            {
                int end = Math.Min(all.Count, offset + count);
                return offset >= end ? new List<BookTocNode>() : all.GetRange(offset, end - offset);
            }
            return Read(parentId!.Value, offset, count);
        }

        public int ChildIndex(long? parentId, long childId)
        {
            if (WholeList(parentId) is { } all) return all.FindIndex(n => n.Id == childId);
            return _db.ReadBookTocAltChildIndex(parentId!.Value, childId);
        }

        // ── One structure (section) as stored ────────────────────────────────────

        public int SectionCount => _structures.Count;

        /// <summary>The section's last row at or before the line (ties: the last by id) - EntryAtLineSorted.</summary>
        public BookTocNode? SectionAtLine(int section, int lineIndex) =>
            _db.ReadBookTocAltAtLine(_bookId, _structures[section].Id, lineIndex) is long id ? Raw(id) : null;

        /// <summary>The row and its ancestors within its structure, root first.</summary>
        public List<BookTocNode> SectionChain(long id)
        {
            var chain = new List<BookTocNode>();
            var seen = new HashSet<long>();
            for (var n = Raw(id); n != null && seen.Add(n.Id); n = n.ParentId is long p ? Raw(p) : null) chain.Add(n);
            chain.Reverse();
            return chain;
        }

        /// <summary>Every row of one structure, in id order - read whole (the inline labels' statistics).</summary>
        public List<BookTocNode> SectionAll(int section)
        {
            int sid = _structures[section].Id;
            return _db.GetAllAltTocEntries(sid).ConvertAll(r => ToNode(r, sid));
        }

        public List<BookTocNode> SectionInLineRange(int section, int fromLine, int toLine)
        {
            var list = _db.ReadBookTocAltInLineRange(_bookId, _structures[section].Id, fromLine, toLine).ConvertAll(x => ToNode(x.Row, x.StructureId));
            foreach (var n in list) Remember(n);
            return list;
        }
    }

    /// <summary>
    /// A book's TOC as the book view reads it, by index: the two panes, the entry at a line, the
    /// rows on a window of lines, the scrollbar's landmarks, the title bar's breadcrumb. What the
    /// whole-TOC BookTocView still answers (search, inline labels, scanned-PDF match, the section
    /// steps) stays there. An additional library's book is small and read whole (BookTocView).
    /// </summary>
    public sealed class BookTocLazyView
    {
        internal readonly object Sync = new();
        private readonly BookTocMainIndexRows? _mainRows;
        private readonly BookTocAltIndexRows? _altRows;
        private readonly BookTocView? _whole;

        public int BookId { get; }
        public BookTocLazyPane Main { get; }
        public BookTocLazyPane? Alt { get; }
        public List<AltTocStructureRow> AltStructures { get; }
        public int AltLevelOffset { get; }
        public int MainCount { get; }
        public int AltCount { get; }

        internal BookTocLazyView(SeforimDbQueries db, int bookId, string? bookTitle, Func<AltTocStructureRow, string> structureTitle)
        {
            BookId = bookId;
            int? seifimId = db.GetMergeableSeifimStructureId(bookId);
            _mainRows = new BookTocMainIndexRows(db, bookId, bookTitle, seifimId);
            Main = new BookTocLazyPane(_mainRows, Sync);
            // GetAltTocStructures' list without a second mergeable check, preferred first.
            var structures = db.ReadAltTocStructures(bookId);
            if (seifimId is int merged && structures.Exists(s => s.Key == "Seifim")) structures.RemoveAll(s => s.Id == merged);
            var sections = structures.ConvertAll(s => new AltTocStructureWithEntries { Structure = s });
            BookTocAltPreference.Sort(sections);
            AltStructures = sections.ConvertAll(s => s.Structure);
            AltLevelOffset = AltStructures.Count > 1 ? 1 : 0;
            if (AltStructures.Count > 0)
            {
                _altRows = new BookTocAltIndexRows(db, bookId, AltStructures, structureTitle);
                Alt = new BookTocLazyPane(_altRows, Sync);
                AltCount = _altRows.Count();
            }
            MainCount = _mainRows.Count();
        }

        /// <summary>Over a whole view (an additional library's book).</summary>
        internal BookTocLazyView(BookTocView whole)
        {
            _whole = whole;
            BookId = whole.BookId;
            Main = new BookTocLazyPane(new BookTocListRows(whole.Main.Nodes), Sync);
            if (whole.Alt != null) Alt = new BookTocLazyPane(new BookTocListRows(whole.Alt.Nodes), Sync);
            AltStructures = whole.AltStructures;
            AltLevelOffset = whole.AltLevelOffset;
            MainCount = whole.Main.Count;
            AltCount = whole.Alt?.Count ?? 0;
        }

        /// <summary>The main TOC's entry for a line (the last row at or before it).</summary>
        public BookTocNode? MainAtLine(int lineIndex)
        {
            lock (Sync) return _whole != null ? _whole.Main.EntryAtLineInRowOrder(lineIndex) : _mainRows!.AtLine(lineIndex);
        }

        public int AltSectionCount => _whole != null ? _whole.AltSections.Count : _altRows?.SectionCount ?? 0;

        /// <summary>One alt structure's entry for a line (preferred first).</summary>
        public BookTocNode? AltSectionAtLine(int section, int lineIndex)
        {
            lock (Sync) return _whole != null ? _whole.AltSections[section].EntryAtLineSorted(lineIndex) : _altRows!.SectionAtLine(section, lineIndex);
        }

        /// <summary>An alt row and its ancestors within its structure, root first.</summary>
        public List<BookTocNode> AltSectionChain(int section, long id)
        {
            lock (Sync) return _whole != null ? _whole.AltSections[section].Chain(id) : _altRows!.SectionChain(id);
        }

        /// <summary>BookTocLookups.EntryByLineId: the first main row on the line.</summary>
        public BookTocNode? MainOnLine(long lineId)
        {
            lock (Sync) return _whole != null ? BookTocLookups.EntryByLineId(_whole, lineId) : _mainRows!.OnLine(lineId);
        }

        public List<BookTocNode> MainInLineRange(int fromLine, int toLine)
        {
            lock (Sync) return _whole != null ? _whole.Main.RowsInLineRange(fromLine, toLine) : _mainRows!.InLineRange(fromLine, toLine);
        }

        public List<BookTocNode> AltSectionInLineRange(int section, int fromLine, int toLine)
        {
            lock (Sync) return _whole != null ? _whole.AltSections[section].RowsInLineRange(fromLine, toLine) : _altRows!.SectionInLineRange(section, fromLine, toLine);
        }

        /// <summary>The book's TOC row a catalog-index hit names (the TOC panel's search): the
        /// row of its structure on its line whose text is the hit's last path segment, else that
        /// structure's first row on the line, else the main TOC's row for the line. Pane 0 = main,
        /// 1 = alt. Read by index: only the rows on that one line.</summary>
        public (int Pane, BookTocNode Node)? EntryForSearchHit(int structureId, int lineIndex, string lastSegment)
        {
            if (lineIndex < 0) return null;
            int section = structureId == 0 ? -1 : AltStructures.FindIndex(x => x.Id == structureId);
            var onLine = section >= 0 ? AltSectionInLineRange(section, lineIndex, lineIndex) : MainInLineRange(lineIndex, lineIndex);
            var node = onLine.Find(x => string.Equals(x.Text?.Trim(), lastSegment, StringComparison.Ordinal))
                ?? (onLine.Count > 0 ? onLine[0] : null);
            if (node != null) return (section >= 0 ? 1 : 0, node);
            return MainAtLine(lineIndex) is { } main ? (0, main) : null;
        }

        /// <summary>BookTocLookups.Landmarks (ints read, not rows).</summary>
        public List<(int Level, List<int> LineIndexes)> Landmarks()
        {
            lock (Sync) return _whole != null ? BookTocLookups.Landmarks(_whole) : _mainRows!.Landmarks();
        }

        private Dictionary<int, BookTocLineLabels>? _labels;

        /// <summary>
        /// BookTocLookups.Labels: the inline alt-TOC labels of lines [fromLine, toLine]. Built once per
        /// view from every alt structure and the merged seifim, read whole (a label's kind comes from
        /// its whole structure's statistics) - the main TOC is not read.
        /// </summary>
        public List<BookTocLineLabels> Labels(int fromLine, int toLine, Func<List<long>, IReadOnlyDictionary<long, string>> contents)
        {
            if (_whole != null) return BookTocLookups.Labels(_whole, fromLine, toLine, contents);
            lock (Sync)
            {
                if (_labels == null)
                {
                    var sections = new List<(int, IReadOnlyList<BookTocNode>)>();
                    for (int i = 0; i < (_altRows?.SectionCount ?? 0); i++) sections.Add((AltStructures[i].Id, _altRows!.SectionAll(i)));
                    if (_mainRows!.MergedSection() is { } merged) sections.Add((merged.StructureId, merged.Rows));
                    _labels = BookTocLookups.BuildLabels(sections, BookTocLookups.PrintingSections(sections, contents));
                }
                return BookTocLookups.LabelsInRange(_labels, fromLine, toLine);
            }
        }

        /// <summary>The main TOC's roots (the book-title dropdown).</summary>
        public List<BookTocNode> Roots() => Main.Children(null);

        /// <summary>BookTocLookups.Breadcrumb over the children lists read by index.</summary>
        public List<BookTocBreadcrumbSegment> Breadcrumb(IReadOnlyList<string> labels)
        {
            var segments = new List<BookTocBreadcrumbSegment>();
            if (MainCount == 0 || labels.Count == 0) return segments;
            long? parent = null;
            for (int i = 0; i < labels.Count; i++)
            {
                var label = labels[i];
                var siblings = Main.Children(parent);
                BookTocNode? matched = null;
                foreach (var s in siblings) if (string.Equals(s.Text, label, StringComparison.Ordinal)) { matched = s; break; }
                var children = matched != null ? Main.Children(matched.Id) : new List<BookTocNode>();
                segments.Add(new BookTocBreadcrumbSegment { Label = label, Entry = matched, Siblings = siblings, Children = children, IsActive = i == labels.Count - 1 });
                if (matched == null) break;
                parent = matched.Id;
            }
            return segments;
        }
    }
}
