using System;
using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.SeforimDb
{
    public sealed partial class SeforimDbQueries
    {
        /// <summary>
        /// Where a book picked in the related-books list opens: the line in
        /// <paramref name="target"/> that corresponds to <paramref name="topLineIndex"/> in
        /// <paramref name="fromBookId"/>, or null for the book's start. See
        /// <see cref="RelatedBookTargetResolver"/> for the rules.
        /// </summary>
        public int? ResolveRelatedTarget(int fromBookId, int topLineIndex, RelatedBook target)
        {
            if (fromBookId >= SeforimDbLibraryId.SmallIdBand) return ResolveRelatedTargetOfAdditionalLibrary(fromBookId, topLineIndex, target);
            using var session = OpenReadSession();
            return new RelatedBookTargetResolver(session).Resolve(fromBookId, topLineIndex, target);
        }
    }

    /// <summary>
    /// The related-books click: links first, kept inside the TOC section that matches the
    /// reader's place.
    ///
    ///   1. A line reached by links: a base text by the reverse (base -> this book) links near
    ///      the top line; a commentary of a base text through that base's line (and, for a
    ///      commentary on one of the base's commentaries, through that one's line too); any
    ///      other book by this line's own link, else the nearest linked line ahead, then behind.
    ///   2. The TOC section of the target whose heading matches the reader's (deepest heading
    ///      first, then its parents; main TOC, then the alt structures). A linked line inside it
    ///      wins; else its start - but only when the section's division lines up with the
    ///      reader's: the Rif labels its own folios "daf" too, so a section is trusted only when
    ///      one of its first lines links back into the section the reader sits in.
    ///
    /// The same answers as the dropdown's former frontend code (resolveTargetLineIndex and
    /// what it called), from indexed queries rather than one RPC per probe line.
    /// THINKING only: every read is a SeforimDbQueries.ReadSession reader.
    /// </summary>
    internal sealed class RelatedBookTargetResolver
    {
        private const int BaseLineProbeRadius = 30;
        private const int DivisionProbeLines = 3;

        private readonly SeforimDbQueries.ReadSession _db;
        private readonly List<int> _dependantTypeIds;
        private readonly HashSet<int> _commentaryShapedTypeIds;
        private readonly BaseTextLookup _bases;
        private readonly TocSectionLookup _toc;

        private readonly struct Position
        {
            public readonly int BookId;
            public readonly int LineIndex;
            public Position(int bookId, int lineIndex) { BookId = bookId; LineIndex = lineIndex; }
        }

        private readonly struct LinkedLine
        {
            public readonly int LineId;
            public readonly int LineIndex;
            public LinkedLine(int lineId, int lineIndex) { LineId = lineId; LineIndex = lineIndex; }
        }

        private readonly struct Section
        {
            public readonly int Start;
            public readonly int? End;
            public Section(int start, int? end) { Start = start; End = end; }
            public bool Contains(int lineIndex) => lineIndex >= Start && (End == null || lineIndex < End);
        }

        public RelatedBookTargetResolver(SeforimDbQueries.ReadSession db)
        {
            _db = db;
            var typeNames = db.ReadConnectionTypeNames();
            _dependantTypeIds = SeforimDbQueries.DependantTypeIds(typeNames);
            _commentaryShapedTypeIds = new HashSet<int>(typeNames
                .Where(kv => kv.Value is "COMMENTARY" or "SUPER_COMMENTARY" or "TARGUM").Select(kv => kv.Key));
            _bases = new BaseTextLookup(db, _dependantTypeIds);
            _toc = new TocSectionLookup(db);
        }

        // -- Target line -----------------------------------------------------------

        public int? Resolve(int fromBookId, int topLineIndex, RelatedBook book)
        {
            var (linked, positions) = ResolveLinked(fromBookId, topLineIndex, book);
            foreach (var position in positions)
            {
                var section = FindMatchingSection(position, book.BookId);
                if (section == null) continue;
                if (linked is int l && section.Value.Contains(l)) return linked;
                if (SectionMatchesReaderDivision(book.BookId, section.Value, position)) return section.Value.Start;
            }
            return linked;
        }

        private (int? Linked, List<Position> Positions) ResolveLinked(int fromBookId, int topLineIndex, RelatedBook book)
        {
            var top = new Position(fromBookId, topLineIndex);
            int? topLineId = _db.ReadLineIdAt(fromBookId, topLineIndex);
            if (topLineId == null) return (null, new List<Position> { top });

            // A commentary of a base text has no link of its own: hop through the base's line,
            // and for a commentary on one of the base's commentaries through that one's too.
            // A commentary on the open book itself (Rif -> Shiltei) links directly.
            if (book.ViaSourceBookId is int via && book.ChainBaseBookId != fromBookId)
            {
                var sourceLine = BaseLineNear(fromBookId, topLineIndex, via);
                if (sourceLine == null) return (null, new List<Position> { top });
                if (book.ChainBaseBookId is int chain)
                {
                    var chainLine = LinkedLineFrom(via, sourceLine.Value, chain);
                    if (chainLine == null) return (null, new List<Position>());
                    var chained = LinkedLineFrom(chain, chainLine.Value, book.BookId);
                    return (chained?.LineIndex, new List<Position> { new(chain, chainLine.Value.LineIndex) });
                }
                var target = LinkedLineFrom(via, sourceLine.Value, book.BookId);
                return (target?.LineIndex, new List<Position> { top, new(via, sourceLine.Value.LineIndex) });
            }

            if (book.IsBaseText)
            {
                var baseLine = BaseLineNear(fromBookId, topLineIndex, book.BookId);
                return (baseLine?.LineIndex, baseLine is { } b
                    ? new List<Position> { top, new(book.BookId, b.LineIndex) }
                    : new List<Position> { top });
            }

            var direct = LinkedLineFrom(fromBookId, new LinkedLine(topLineId.Value, topLineIndex), book.BookId);
            return (direct?.LineIndex, new List<Position> { top });
        }

        // -- Base line: reverse links near the top line ------------------------------

        /// <summary>
        /// The base text's line linked to the nearest line around the top one (top, then +1, -1,
        /// +2, -2 ... up to the radius), in ONE query over the whole window. Base-text links are
        /// stored base -> this book, so this is a reverse lookup; a link counts when the data
        /// declares the base, or the pair passes GetReverseLineData's corpus test. Of several
        /// base lines on one probe line, the one GetReverseLineData listed first (lowest type
        /// id, then link id - its index order).
        /// </summary>
        private LinkedLine? BaseLineNear(int fromBookId, int topLineIndex, int baseBookId)
        {
            if (baseBookId == fromBookId || _dependantTypeIds.Count == 0) return null;
            bool undeclaredOk = _bases.PairAllowedUndeclared(baseBookId, fromBookId);
            var rows = _db.ReadBaseLinksNear(fromBookId, topLineIndex - BaseLineProbeRadius, topLineIndex + BaseLineProbeRadius,
                baseBookId, _dependantTypeIds, undeclaredOk);

            (int Distance, int Side, int Type, long LinkId)? best = null;
            LinkedLine? found = null;
            foreach (var row in rows)
            {
                int probe = row.ProbeLineIndex;
                int distance = Math.Abs(probe - topLineIndex);
                var key = (distance, probe >= topLineIndex ? 0 : 1, row.TypeId, row.LinkId);
                if (best == null || key.CompareTo(best.Value) < 0)
                {
                    best = key;
                    found = new LinkedLine(row.SourceLineId, row.SourceLineIndex);
                }
            }
            return found;
        }

        // -- Linked line: this line's link, else the nearest linked line ahead / behind --

        /// <summary>A candidate target line and how close it is to the reader's place:
        /// (chapters apart, verses apart, 1 when after the verse, line index). A verse after the
        /// reader's counts double: the one above is already on screen. Chapters apart is
        /// int.MaxValue when no chapter and verse could be read - an unrated candidate.</summary>
        private readonly struct Scored
        {
            public readonly LinkedLine Line;
            public readonly (int, int, int, int) Key;
            public Scored(LinkedLine line, (int, int, int, int) key) { Line = line; Key = key; }
            public bool Rated => Key.Item1 != int.MaxValue;
            public bool IsExactVerse => Rated && Key.Item1 == 0 && Key.Item2 == 0;
        }

        private LinkedLine? LinkedLineFrom(int fromBookId, LinkedLine from, int targetBookId)
        {
            // The reader's place as a reference ("בראשית, יז, י"): every candidate is judged against
            // it, whichever neighbouring line the links are read from.
            string? readerRef = _db.ReadLineHeRef(from.LineId);
            var direct = LinkTarget(from.LineId, targetBookId, readerRef);
            // Its own link to the very verse needs no second opinion.
            if (direct is { IsExactVerse: true } exact) return exact.Line;
            // No readable reference on the reader's side: nothing can be compared, so its own
            // link stands (the neighbour scan could never change the answer).
            if (direct != null && ReferenceChapterVerse.Parse(readerRef) == null) return direct.Value.Line;

            // Otherwise the nearest linked line on either side is a candidate too: a verse's own
            // links also carry far-off comments that merely mention it (Ramban 17:3 on 17:15).
            Scored? behind = null, ahead = null;
            int behindIndex = 0, aheadIndex = 0;
            foreach (bool isAhead in new[] { false, true })
            {
                int probeFrom = from.LineIndex;
                for (int hop = 0; hop < NeighbourLinkedLineHops; hop++)
                {
                    if (_db.ReadNearestLinkedLineId(fromBookId, targetBookId, probeFrom, isAhead) is not int lineId) break;
                    if (_db.ReadLineIndexOfLine(lineId, fromBookId) is not long index) break;
                    if (LinkTarget(lineId, targetBookId, readerRef) is { } near)
                    {
                        if (isAhead) { ahead = near; aheadIndex = (int)index; }
                        else { behind = near; behindIndex = (int)index; }
                        break;
                    }
                    probeFrom = (int)index;
                }
            }

            var candidates = new List<Scored>();
            if (direct is { } d) candidates.Add(d);
            if (behind is { } b) candidates.Add(b);
            if (ahead is { } a) candidates.Add(a);
            if (candidates.Count == 0) return null;

            if (candidates.Any(c => c.Rated))
                return candidates.Where(c => c.Rated).OrderBy(c => c.Key).First().Line;

            // Nothing can be compared by reference: its own link, else the closer neighbour (the
            // earlier on a tie - the lines above are already on screen).
            if (direct != null) return direct.Value.Line;
            if (behind == null) return ahead!.Value.Line;
            if (ahead == null) return behind.Value.Line;
            return from.LineIndex - behindIndex <= aheadIndex - from.LineIndex ? behind.Value.Line : ahead.Value.Line;
        }

        /// <summary>How many linked neighbours are tried on each side before giving up (a
        /// neighbour whose only links are cross-references to other chapters has no answer).</summary>
        private const int NeighbourLinkedLineHops = 8;

        /// <summary>
        /// The best line a source line links to in the target book. Commentary-shaped links come
        /// first (a REFERENCE link to some other passage is not the commentary on this one). Among
        /// them, the target nearest the reader's chapter and verse - the same-chapter one at or
        /// before the verse first - and only without a readable reference, the earliest line. A
        /// non-commentary link into another chapter is no answer (null), so the neighbours decide.
        /// </summary>
        private Scored? LinkTarget(int sourceLineId, int targetBookId, string? readerRef)
        {
            var all = _db.ReadLinkTargets(sourceLineId, targetBookId);
            if (all.Count == 0) return null;
            bool Shaped((int LineId, int LineIndex, string? HeRef, string? TypeName) t) =>
                t.TypeName is "COMMENTARY" or "SUPER_COMMENTARY" or "TARGUM";
            var pool = all.Any(Shaped) ? all.Where(Shaped).ToList() : all;
            var reader = ReferenceChapterVerse.Parse(readerRef);

            Scored? best = null;
            foreach (var t in pool)
            {
                var at = ReferenceChapterVerse.Parse(t.HeRef);
                (int, int, int, int) key;
                if (reader != null && at != null)
                {
                    if (!Shaped(t) && at.Value.Chapter != reader.Value.Chapter) continue;
                    int d = at.Value.Verse - reader.Value.Verse;
                    key = (Math.Abs(at.Value.Chapter - reader.Value.Chapter), d > 0 ? 2 * d : -d, d > 0 ? 1 : 0, t.LineIndex);
                }
                else key = (int.MaxValue, 0, 0, t.LineIndex);
                if (best == null || key.CompareTo(best.Value.Key) < 0) best = new Scored(new LinkedLine(t.LineId, t.LineIndex), key);
            }
            return best;
        }

        // The nearest linked line (ReadNearestLinkedLineId) walks the lines, probing each one's
        // links by (sourceLineId, targetBookOrderIndex) - an index seek to the target's links
        // only, instead of reading every link of every line passed (GetSectionWithCommentary).
        // Timed against that walk and against scanning the two books' link set: ~2x faster than
        // the first, 3-7x than the second.

        // -- TOC section match -----------------------------------------------------

        /// <summary>findMatchingTocSection: the main TOC first, then each alt structure the two
        /// books share by key.</summary>
        private Section? FindMatchingSection(Position from, int targetBookId)
        {
            var main = MatchCascade(new TocSectionLookup.Toc(from.BookId, null), new TocSectionLookup.Toc(targetBookId, null), from.LineIndex);
            if (main != null) return main;

            var fromAlt = _toc.AltStructures(from.BookId);
            if (fromAlt.Count == 0) return null;
            var targetAlt = _toc.AltStructures(targetBookId);
            foreach (var (id, key) in fromAlt)
            {
                int at = targetAlt.FindIndex(t => t.Key == key);
                if (at < 0) continue;
                var alt = MatchCascade(new TocSectionLookup.Toc(from.BookId, id),
                    new TocSectionLookup.Toc(targetBookId, targetAlt[at].Id), from.LineIndex);
                if (alt != null) return alt;
            }
            return null;
        }

        /// <summary>matchTocCascade: the reader's heading looked up by label in the target (a
        /// repeated label disambiguated by its parent's), then its parent, and up.</summary>
        private Section? MatchCascade(TocSectionLookup.Toc current, TocSectionLookup.Toc target, int lineIndex)
        {
            var heading = _toc.HeadingAt(current, lineIndex);
            while (heading != null)
            {
                var sameLabel = _toc.WithLabel(target, heading.Text);
                List<TocSectionLookup.Entry> matches = sameLabel;
                if (sameLabel.Count > 1)
                {
                    string pair = _toc.LabelPair(current, heading);
                    matches = sameLabel.Where(e => _toc.LabelPair(target, e) == pair).ToList();
                }
                if (matches.Count == 1 && _toc.Range(target, matches[0]) is { } range)
                    return new Section(range.Start, range.End);
                heading = heading.ParentId is int p ? _toc.ById(current, p) : null;
            }
            return null;
        }

        /// <summary>
        /// sectionMatchesReaderDivision: one of the matched section's first lines links (either
        /// direction) into the TOC section the reader sits in.
        /// </summary>
        private bool SectionMatchesReaderDivision(int targetBookId, Section section, Position position)
        {
            var readerToc = new TocSectionLookup.Toc(position.BookId, null);
            var heading = _toc.HeadingAt(readerToc, position.LineIndex);
            if (heading == null || _toc.Range(readerToc, heading) is not { } r) return false;
            var reader = new Section(r.Start, r.End);

            int probeCount = section.End == null ? DivisionProbeLines : Math.Min(DivisionProbeLines, section.End.Value - section.Start);
            if (probeCount <= 0) return false;
            // getLinesPaged's positional OFFSET, as the frontend paged it.
            var probeIds = _db.ReadLineIdsByPosition(targetBookId, probeCount, section.Start);
            if (probeIds.Count == 0) return false;

            // Reverse: the reader's book links INTO a probe line (GetReverseLineData's rules).
            if (position.BookId != targetBookId && _dependantTypeIds.Count > 0)
            {
                bool undeclaredOk = _bases.PairAllowedUndeclared(position.BookId, targetBookId);
                foreach (int sourceLineIndex in _db.ReadReverseLinkSourceLineIndexes(probeIds, _dependantTypeIds, position.BookId, undeclaredOk))
                    if (reader.Contains(sourceLineIndex)) return true;
            }

            // Forward: each probe line's own first link into the reader's book.
            var first = new Dictionary<int, (int Rank, int LineIndex)>();
            foreach (var (lineId, typeId, lineIndex) in _db.ReadForwardLinksIntoBook(probeIds, position.BookId))
            {
                var key = (_commentaryShapedTypeIds.Contains(typeId) ? 0 : 1, lineIndex);
                if (!first.TryGetValue(lineId, out var known) || key.CompareTo(known) < 0) first[lineId] = key;
            }
            return first.Values.Any(f => reader.Contains(f.LineIndex));
        }
    }
}
