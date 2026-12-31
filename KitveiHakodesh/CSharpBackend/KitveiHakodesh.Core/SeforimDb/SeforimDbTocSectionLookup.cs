using System;
using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The few TOC questions the related-books resolver asks, answered by indexed queries
    /// instead of loading whole TOCs: the heading a line sits under, an entry and its parent,
    /// the entries of a book whose label equals a given one, and an entry's line range.
    ///
    /// A "TOC" is either a book's main TOC as the reader sees it - GetAllTocEntries, with a
    /// mergeable Seifim structure merged in as the simanim's children (SeifimTocMerge) - or one
    /// alt structure. Answers match what the frontend computed over the full entry list
    /// (findHeadingAt / tocEntryRange / tocLabelPair in BookViewRelatedBooksDropdown.vue).
    /// One instance per request: it remembers what it read for that request only.
    /// THINKING only: every read is a SeforimDbQueries.ReadSession reader.
    /// </summary>
    internal sealed class TocSectionLookup
    {
        /// <summary>A TOC entry as the matcher sees it. Text is trimmed (JS trim).</summary>
        public sealed class Entry
        {
            public int Id;
            public int? ParentId;
            public int Level;
            public int? LineIndex;
            public string Text = "";
            /// <summary>Position in the full list: main rows by id, a merged seif right after
            /// its siman (then by its own id). Breaks findHeadingAt's ties.</summary>
            public (long, int, long) Order;
        }

        /// <summary>Which TOC: a book's main one (merged seifim included) or an alt structure.</summary>
        public readonly struct Toc : IEquatable<Toc>
        {
            public readonly int BookId;
            public readonly int? AltStructureId;
            public Toc(int bookId, int? altStructureId) { BookId = bookId; AltStructureId = altStructureId; }
            public bool Equals(Toc other) => BookId == other.BookId && AltStructureId == other.AltStructureId;
            public override bool Equals(object? obj) => obj is Toc t && Equals(t);
            public override int GetHashCode() => HashCode.Combine(BookId, AltStructureId);
        }

        private readonly SeforimDbQueries.ReadSession _db;
        private readonly Dictionary<int, MergedSeifim?> _merged = new();
        private readonly Dictionary<(Toc, int), Entry?> _headingAt = new();
        private readonly Dictionary<(Toc, int), Entry?> _byId = new();
        private readonly Dictionary<(Toc, int), (int Start, int? End)?> _range = new();
        private readonly Dictionary<string, List<int>> _textIds = new();
        private List<(int Id, string Text)>? _leadingWhitespaceTexts;

        public TocSectionLookup(SeforimDbQueries.ReadSession db) { _db = db; }

        // -- Merged seifim ---------------------------------------------------------

        /// <summary>A book's merged Seifim structure: its id, and each siman's main-TOC twin
        /// (the LAST main leaf on the siman's line - SeifimTocMerge's map), which becomes the
        /// parent of the siman's seifim, one level below it.</summary>
        internal sealed class MergedSeifim
        {
            public int StructureId;
            public Dictionary<int, (int TwinId, int TwinLevel)> TwinOfSiman = new();
            public int MinSeifLevel = int.MaxValue;
        }

        private MergedSeifim? MergedOf(int bookId)
        {
            if (_merged.TryGetValue(bookId, out var known)) return known;
            var mm = LoadMergedSeifim(_db, bookId);
            return _merged[bookId] = mm;
        }

        /// <summary>
        /// GetAllTocEntries' merge decision, made in memory from the two lists' ids and line
        /// numbers (no text): GetMergeableSeifimStructure's rules, then SeifimTocMerge's own
        /// bail-out (a siman whose last-leaf twin carries another text). The SQL form of the
        /// check walks the main TOC once per siman - 200 ms on Mishna Berura.
        /// </summary>
        internal static MergedSeifim? LoadMergedSeifim(SeforimDbQueries.ReadSession db, int bookId)
        {
            if (db.ReadSeifimStructureIdOfBook(bookId) is not int structureId) return null;
            var main = db.ReadTocLeanRows(alt: false, bookId);
            var alt = db.ReadTocLeanRows(alt: true, structureId);

            // The main TOC by (lineIndex, id), NULLs first: each row's LEAD lineIndex.
            var byLine = main.OrderBy(m => m.LineIndex.HasValue ? 1 : 0).ThenBy(m => m.LineIndex ?? 0).ThenBy(m => m.Id).ToList();
            var next = new Dictionary<int, int?>();
            for (int i = 0; i < byLine.Count; i++) next[byLine[i].Id] = i + 1 < byLine.Count ? byLine[i + 1].LineIndex : null;
            var mainByLine = main.Where(m => m.LineId != null).ToLookup(m => m.LineId!.Value);
            var kidsOf = alt.Where(a => a.ParentId != null).ToLookup(a => a.ParentId!.Value);

            var parents = alt.Where(a => a.HasChildren == 1).ToList();
            if (parents.Count == 0) return null;
            foreach (var p in parents)
            {
                bool ok = p.LineId is int pl && mainByLine[pl].Any(m =>
                    m.TextId == p.TextId && m.HasChildren == 0
                    && !kidsOf[p.Id].Any(k => k.HasChildren == 1 || k.LineIndex == null
                        || (m.LineIndex != null && k.LineIndex < m.LineIndex)
                        || (next[m.Id] is int n && k.LineIndex >= n)));
                if (!ok) return null;
            }

            // SeifimTocMerge: the twin is the last main leaf on the siman's line, with the same text.
            var lastLeafByLine = new Dictionary<int, TocLeanRow>();
            foreach (var m in main.OrderBy(m => m.Id))
                if (m.HasChildren == 0 && m.LineId is int l) lastLeafByLine[l] = m;
            var merged = new MergedSeifim { StructureId = structureId };
            foreach (var siman in alt)
            {
                if (!kidsOf[siman.Id].Any()) continue;
                if (siman.LineId is not int line || !lastLeafByLine.TryGetValue(line, out var twin) || twin.TextId != siman.TextId)
                    return null;
                merged.TwinOfSiman[siman.Id] = (twin.Id, twin.Level);
                merged.MinSeifLevel = Math.Min(merged.MinSeifLevel, twin.Level + 1);
            }
            return merged;
        }

        /// <summary>A merged seif as an entry of the main TOC: under its siman's twin, one level below.</summary>
        private static Func<TocSeifRow, Entry> SeifEntry(MergedSeifim merged) => row =>
        {
            var (twinId, twinLevel) = merged.TwinOfSiman[row.SimanId];
            return new Entry
            {
                Id = SeifimTocMerge.MergedAltEntryIdOffset + row.Id,
                ParentId = twinId,
                Level = twinLevel + 1,
                LineIndex = row.LineIndex,
                Text = JsTrim(row.Text),
                Order = (twinId, 1, row.Id),
            };
        };

        // -- Plain entry rows ------------------------------------------------------

        private static Entry PlainEntry(TocEntrySectionRow row) => new()
        {
            Id = row.Id,
            ParentId = row.ParentId,
            Level = row.Level,
            LineIndex = row.LineIndex,
            Text = JsTrim(row.Text),
            Order = (row.Id, 0, 0),
        };

        private static bool IsAlt(Toc toc) => toc.AltStructureId != null;

        /// <summary>The structure bound with every entry read: the alt structure, else the book's
        /// merged Seifim structure (0 when none).</summary>
        private int StructureOf(Toc toc) => toc.AltStructureId ?? MergedOf(toc.BookId)?.StructureId ?? 0;

        // -- Questions -------------------------------------------------------------

        /// <summary>findHeadingAt: the last-starting positioned entry at or before the line,
        /// deepest on ties, earliest in list order after that.</summary>
        public Entry? HeadingAt(Toc toc, int lineIndex)
        {
            if (_headingAt.TryGetValue((toc, lineIndex), out var known)) return known;
            var candidates = new List<Entry>();
            // The last line at or before lineIndex that opens an entry, then every entry there.
            candidates.AddRange(_db.ReadTocEntriesAtHeading(IsAlt(toc), toc.BookId, StructureOf(toc), lineIndex).Select(PlainEntry));
            if (toc.AltStructureId == null && MergedOf(toc.BookId) is { } mergedHere)
                candidates.AddRange(_db.ReadTocSeifsAtHeading(toc.BookId, StructureOf(toc), lineIndex).Select(SeifEntry(mergedHere)));

            Entry? found = null;
            foreach (var e in candidates)
                if (found == null || e.LineIndex > found.LineIndex
                    || (e.LineIndex == found.LineIndex && (e.Level > found.Level
                        || (e.Level == found.Level && e.Order.CompareTo(found.Order) < 0))))
                    found = e;
            foreach (var e in candidates) _byId[(toc, e.Id)] = e;
            return _headingAt[(toc, lineIndex)] = found;
        }

        /// <summary>An entry by id (a merged seif's id included), or null.</summary>
        public Entry? ById(Toc toc, int id)
        {
            if (_byId.TryGetValue((toc, id), out var known)) return known;
            Entry? entry;
            if (toc.AltStructureId == null && id >= SeifimTocMerge.MergedAltEntryIdOffset)
                entry = MergedOf(toc.BookId) is not { } m ? null
                    : _db.ReadTocSeifById(toc.BookId, StructureOf(toc), id - SeifimTocMerge.MergedAltEntryIdOffset)
                        .Select(SeifEntry(m)).FirstOrDefault();
            else
                entry = _db.ReadTocEntryById(IsAlt(toc), toc.BookId, StructureOf(toc), id).Select(PlainEntry).FirstOrDefault();
            return _byId[(toc, id)] = entry;
        }

        /// <summary>The entries whose trimmed text is <paramref name="label"/>, in list order.</summary>
        public List<Entry> WithLabel(Toc toc, string label)
        {
            var textIds = TextIdsFor(label);
            if (textIds.Count == 0) return new List<Entry>();
            var list = _db.ReadTocEntriesByTextIds(IsAlt(toc), toc.BookId, StructureOf(toc), textIds).Select(PlainEntry).ToList();
            if (toc.AltStructureId == null && MergedOf(toc.BookId) is { } m)
                list.AddRange(_db.ReadTocSeifsByTextIds(toc.BookId, StructureOf(toc), textIds).Select(SeifEntry(m)));
            foreach (var e in list) _byId[(toc, e.Id)] = e;
            // Their parents in one read per 900: a repeated label (thousands of "a" headings in a
            // fine-grained TOC) asks LabelPair for every one, one id read each otherwise.
            var parents = list.Where(e => e.ParentId is int p && p < SeifimTocMerge.MergedAltEntryIdOffset && !_byId.ContainsKey((toc, p)))
                .Select(e => e.ParentId!.Value).Distinct().ToList();
            foreach (var part in parents.Chunk(900))
                foreach (var row in _db.ReadTocEntriesByIds(IsAlt(toc), toc.BookId, StructureOf(toc), part))
                    _byId[(toc, row.Id)] = PlainEntry(row);
            list.Sort((a, b) => a.Order.CompareTo(b.Order));
            return list;
        }

        /// <summary>tocLabelPair: "parent label / label" - the same label can repeat across chapters.</summary>
        public string LabelPair(Toc toc, Entry entry)
        {
            var parent = entry.ParentId is int p ? ById(toc, p) : null;
            return (parent?.Text ?? "") + " / " + entry.Text;
        }

        /// <summary>tocEntryRange: from the entry's line (an unpositioned heading: its earliest
        /// positioned descendant) to the next entry at its level or shallower; null end = book end.</summary>
        public (int Start, int? End)? Range(Toc toc, Entry entry)
        {
            if (_range.TryGetValue((toc, entry.Id), out var known)) return known;
            int? start = entry.LineIndex;
            if (start == null && entry.Id < SeifimTocMerge.MergedAltEntryIdOffset)
            {
                // A merged seif never starts before its siman (the merge check proves it), so
                // the main rows alone give the earliest descendant.
                if (_db.ReadTocEarliestDescendantLineIndex(IsAlt(toc), entry.Id) is int min) start = min;
            }
            if (start == null) return _range[(toc, entry.Id)] = null;

            int? end = _db.ReadTocNextHeadingLineIndex(IsAlt(toc), toc.BookId, toc.AltStructureId ?? 0, start.Value, entry.Level);
            if (toc.AltStructureId == null && MergedOf(toc.BookId) is { } merged && entry.Level >= merged.MinSeifLevel)
            {
                // Seifs after the start, in line order, until one sits at the entry's level or above.
                // The stream stops at the first such seif: no row past it is read.
                foreach (var (simanId, seifStart) in _db.ReadSeifStartsAfter(toc.BookId, merged.StructureId, start.Value, end))
                    if (merged.TwinOfSiman.TryGetValue(simanId, out var twin) && twin.TwinLevel + 1 <= entry.Level)
                    {
                        end = seifStart;
                        break;
                    }
            }
            return _range[(toc, entry.Id)] = (start.Value, end);
        }

        /// <summary>The alt structures the reader's TOC panel offers (a merged Seifim one is part
        /// of the main TOC, not an alt one), by id: (id, key).</summary>
        public List<(int Id, string Key)> AltStructures(int bookId)
        {
            var list = _db.ReadAltTocStructureKeys(bookId);
            if (list.Exists(s => s.Key == "Seifim") && MergedOf(bookId) is { } merged)
                list.RemoveAll(s => s.Id == merged.StructureId);
            return list;
        }

        // -- Label -> text ids -----------------------------------------------------

        /// <summary>JS String.prototype.trim's whitespace (not .NET's: no U+0085, plus U+FEFF).</summary>
        private static bool IsJsWhitespace(char c) =>
            c is '\t' or '\n' or '\v' or '\f' or '\r' or ' ' or '\u00A0' or '\u1680'
              or (>= '\u2000' and <= '\u200A') or '\u2028' or '\u2029' or '\u202F' or '\u205F' or '\u3000' or '\uFEFF';

        internal static string JsTrim(string s)
        {
            int a = 0, b = s.Length;
            while (a < b && IsJsWhitespace(s[a])) a++;
            while (b > a && IsJsWhitespace(s[b - 1])) b--;
            return a == 0 && b == s.Length ? s : s.Substring(a, b - a);
        }

        // First characters of JS whitespace as [from, to) code point ranges.
        private static readonly (int From, int To)[] WhitespaceRanges =
        {
            (0x09, 0x0E), (0x20, 0x21), (0xA0, 0xA1), (0x1680, 0x1681), (0x2000, 0x200B),
            (0x2028, 0x202A), (0x202F, 0x2030), (0x205F, 0x2060), (0x3000, 0x3001), (0xFEFF, 0xFF00),
        };

        /// <summary>The whitespace ranges as text bounds after <paramref name="prefix"/>.</summary>
        private static List<(string Lo, string Hi)> RangesAfter(string prefix) => WhitespaceRanges
            .Select(r => (prefix + char.ConvertFromUtf32(r.From), prefix + char.ConvertFromUtf32(r.To)))
            .ToList();

        /// <summary>
        /// The tocText ids whose trimmed text is <paramref name="label"/>: the exact text, the
        /// text followed by whitespace (index ranges right after the label), and any text that
        /// STARTS with whitespace (a small fixed set, read once per request).
        /// </summary>
        private List<int> TextIdsFor(string label)
        {
            if (_textIds.TryGetValue(label, out var known)) return known;
            var ids = new List<int>();
            foreach (var (id, text) in _db.ReadTocTextsByLabel(label, RangesAfter(label)))
                if (JsTrim(text) == label) ids.Add(id);
            foreach (var (id, text) in LeadingWhitespaceTexts())
                if (JsTrim(text) == label && !ids.Contains(id)) ids.Add(id);
            return _textIds[label] = ids;
        }

        private List<(int Id, string Text)> LeadingWhitespaceTexts() =>
            _leadingWhitespaceTexts ??= _db.ReadTocTextsEmptyOrInRanges(RangesAfter(""));
    }
}
