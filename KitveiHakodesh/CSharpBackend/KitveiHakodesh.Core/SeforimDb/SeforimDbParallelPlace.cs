using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using MessagePack;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Where the reader's place is in another book: the line (null when none) and how it was found
    /// ("link", "linkViaBase", "refSeif", "refSiman", "toc", "none").</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class ParallelPlaceResult
    {
        public int? TargetLineId { get; set; }
        public int? TargetLineIndex { get; set; }
        public string Method { get; set; } = "none";
        /// <summary>A problem worth the page console (the profile could not be saved), else null.</summary>
        public string? Warning { get; set; }
        /// <summary>The TOC section holding the found line (null when none): its entry and the
        /// section's line range [SectionLineIndex, SectionEndIndex) up to the next entry at its level or above.</summary>
        public ParallelSection? Section { get; set; }
    }

    /// <summary>One TOC entry of the target book and where its section ends (exclusive line index).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class ParallelSection
    {
        public int EntryId { get; set; }
        public int? ParentId { get; set; }
        public int Level { get; set; }
        public string Text { get; set; } = "";
        public int LineId { get; set; }
        public int LineIndex { get; set; }
        public int EndIndex { get; set; }
    }

    /// <summary>
    /// The commentary panel's linked book follows the reader: finds the line of book B matching the
    /// reader's line in book A, with indexed point reads only (never a whole TOC or line list):
    ///  1. a link from the reader's line (or the nearest preceding line of the same citation) to B;
    ///  2. via a shared base text: reader line -> base line -> B (base = book_base_text when the
    ///     library has it, else the book whose COMMENTARY links point at the book most);
    ///  3. the citation (line.heRef "book, part, siman, seif"): a binary search over B's lines by
    ///     lineIndex - citations run in order inside a book (100% in the Shulchan Aruch family,
    ///     5527 of 8300 Otzaria books >= 99%) - seif only when both books' 2nd number is the base's
    ///     seif, else the siman's first line; a part that numbers its own comments (a commentary's named
    ///     subsection: one running count, not the base's numbers) goes through the (own, base) number
    ///     pairs its profile keeps from its links;
    ///  4. the TOC: the reader's TOC path matched level by level through B's TOC (parentId index;
    ///     titles B lacks are passed over, a tie it cannot settle stops the walk at the last sure level);
    ///     documents with no book line (PDF outline, headings) give their title path for this step.
    ///
    /// Per book a SMALL profile is kept in the companion DB (parallel_profile: has citations, are
    /// they in order, does its 2nd number mean the base's seif - decided from the links, never by
    /// book name -, base book, default part, part order), from a sample of ~1500 of its lines and the
    /// links of ~300 of them (indexed reads, ~20 ms a book). Built when the panel links a book
    /// (PrepareParallelPlace) or at the first resolve, re-built when the book's lines change
    /// (fingerprint, checked once per library file change), dropped when another library opens (signature).
    ///
    /// THINKING only (Core/CLAUDE.md 5): SQL in SeforimDbSqlStrings.cs, calls in SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private const string ParallelFormat = "p8";
        private const char PartSeparator = '\u001F';
        /// <summary>How far back the reader's line may borrow a preceding line's links (same citation only).</summary>
        private const int ParallelLookBack = 8;

        private readonly object _parallelLock = new();
        private (long Length, long Ticks) _parallelStamp;
        /// <summary>Books whose stored profile was checked against the library file of <see cref="_parallelStamp"/>.</summary>
        private readonly HashSet<int> _parallelVerified = new();
        private string? _parallelWrittenSignature;
        /// <summary>The current resolve's write problem (resolves are synchronous: one per thread).</summary>
        [ThreadStatic] private static string? _parallelWriteError;

        /// <summary><paramref name="Numbers"/>: per part (its index in Parts) that numbers its own lines
        /// (a running count of its comments, not the base's siman: a commentary's named subsection), the
        /// base part the map was built against and the (own number, base number) pairs its sampled links
        /// show, own number ascending; other parts use the base's numbers.</summary>
        private sealed record ParallelProfile(int BookId, bool HasRefs, bool RefsOrdered, bool N2IsBaseSeif, int? BaseBookId, string DefaultPart, string[] Parts, bool SimanInTitle,
            IReadOnlyDictionary<int, ParallelNumberMap> Numbers);

        /// <summary>One own-numbered part's map: the base part it maps into (its index in the base profile's Parts; -1 = unknown) and its pairs.</summary>
        private sealed record ParallelNumberMap(int BaseOrd, (int Own, int Base)[] Pairs);

        /// <summary>
        /// The line of <paramref name="targetBookId"/> at the reader's place: the reader's line
        /// (<paramref name="readerLineId"/> of <paramref name="readerBookId"/>), or for a reader with no
        /// book line, its title path (root first).
        /// </summary>
        public ParallelPlaceResult ResolveParallelPlace(int readerBookId, int? readerLineId, int targetBookId, IReadOnlyList<string>? titlePath)
        {
            var result = ResolveParallelPlace(readerBookId, readerLineId, targetBookId, titlePath, useLinks: true);
            result.Warning = _parallelWriteError;
            _parallelWriteError = null;
            return result;
        }

        /// <summary>Builds (or checks) the profiles of the given books ahead of the first resolve: the
        /// panel calls it when it links a book, so the first follow does not wait for them.</summary>
        public ParallelPlaceResult PrepareParallelPlace(IReadOnlyList<int> bookIds)
        {
            using (var reads = OpenParallelReads())
                foreach (int id in bookIds.Distinct()) Profile(reads, id, 0);
            var result = new ParallelPlaceResult { Warning = _parallelWriteError };
            _parallelWriteError = null;
            return result;
        }

        /// <summary><paramref name="useLinks"/> false skips steps 1-2 (the accuracy check measures the
        /// citation and TOC steps against the links).</summary>
        internal ParallelPlaceResult ResolveParallelPlace(int readerBookId, int? readerLineId, int targetBookId, IReadOnlyList<string>? titlePath, bool useLinks)
        {
            using var reads = OpenParallelReads();
            var result = Resolve(reads, readerBookId, readerLineId, targetBookId, titlePath, useLinks);
            if (result.TargetLineId is int foundId && result.TargetLineIndex is int foundIndex)
                result.Section = SectionOf(reads, targetBookId, foundId, foundIndex);
            return result;
        }

        private ParallelPlaceResult Resolve(ParallelReads reads, int readerBookId, int? readerLineId, int targetBookId, IReadOnlyList<string>? titlePath, bool useLinks)
        {
            if (readerLineId is not int lineId)
            {
                if (titlePath is not { Count: > 0 }) return None();
                // A host that knows its library book (a document opened from it) gives its main part as the hint.
                // Read only when the walk needs it (a level of parts the path does not name).
                Func<string?> hint = () => readerBookId > 0 && readerBookId != targetBookId ? Profile(reads, readerBookId, 0).DefaultPart : null;
                return TocWalk(reads, targetBookId, titlePath.ToList(), null, hint);
            }

            var line = reads.ReadLine(lineId);
            if (line is null) return None();
            int readerBook = line.Value.BookId, readerIndex = line.Value.LineIndex;
            if (readerBook == targetBookId) return new ParallelPlaceResult { TargetLineId = lineId, TargetLineIndex = readerIndex, Method = "link" };

            var readerProfile = Profile(reads, readerBook, 0);
            var targetProfile = Profile(reads, targetBookId, 0);
            bool split = readerProfile.SimanInTitle;
            var window = reads.ReadLineWindow(readerBook, Math.Max(0, readerIndex - ParallelLookBack), readerIndex + 6);
            // A heading line has no citation: the next line's stands for it.
            ParallelRef? key = null;
            foreach (var row in window)
                if (row.LineIndex >= readerIndex && (key = ParallelRef.Parse(row.HeRef, split)) != null) break;

            // The reader's line, then preceding lines while they cite the same place.
            // A heading (no citation of its own) borrows nothing from the section before it.
            var candidates = new List<int> { lineId };
            bool ownRef = window.Any(row => row.Id == lineId && ParallelRef.Parse(row.HeRef, split) != null);
            for (int i = window.Count - 1; ownRef && i >= 0; i--)
            {
                var row = window[i];
                if (row.LineIndex >= readerIndex) continue;
                var r = ParallelRef.Parse(row.HeRef, split);
                if (r != null && (key == null || r.Value != key.Value)) break;
                candidates.Add(row.Id);
            }

            if (useLinks)
            {
                var preferred = new HashSet<int>();
                foreach (string name in new[] { "COMMENTARY", "RELATED" })
                    if (reads.ReadConnectionTypeId(name) is int typeId) preferred.Add(typeId);
                var direct = PickLink(reads.ReadLinksToBook(candidates, targetBookId), candidates, preferred);
                if (direct is { } d) return new ParallelPlaceResult { TargetLineId = d.OtherLineId, TargetLineIndex = d.OtherLineIndex, Method = "link" };

                foreach (int? baseId in new[] { readerProfile.BaseBookId, targetProfile.BaseBookId }.Distinct())
                {
                    if (baseId is not int b || b == readerBook || b == targetBookId) continue;
                    if (PickLink(reads.ReadLinksToBook(candidates, b), candidates, preferred) is not { } baseLine) continue;
                    var via = new List<int> { baseLine.OtherLineId };
                    if (PickLink(reads.ReadLinksToBook(via, targetBookId), via, preferred) is { } t)
                        return new ParallelPlaceResult { TargetLineId = t.OtherLineId, TargetLineIndex = t.OtherLineIndex, Method = "linkViaBase" };
                }
            }

            if (key is { } k && readerProfile.HasRefs && targetProfile.HasRefs && targetProfile.RefsOrdered)
            {
                string part = k.Part.Length > 0 ? k.Part : readerProfile.DefaultPart;
                var ords = PartOrdinals(targetProfile, part, readerProfile);
                int last = ords.Count > 0 ? reads.ReadLastIndex(targetBookId) + 1 : 0;
                // A part numbering its own comments: the reader's number in the base's terms, then in the target's.
                int readerOrd = Array.IndexOf(readerProfile.Parts, part);
                var readerMap = readerOrd >= 0 ? readerProfile.Numbers.GetValueOrDefault(readerOrd) : null;
                int baseNumber = readerMap is null ? k.Siman : ToBaseNumber(readerMap.Pairs, k.Siman);
                // The base part the reader's place is in: the reader's own part when it is the target's base,
                // else, on the same base, the part its map was built against (-1: not known).
                int readerBaseOrd = targetProfile.BaseBookId == readerBook ? readerOrd
                    : readerProfile.BaseBookId == targetProfile.BaseBookId ? readerMap?.BaseOrd ?? -1 : -1;
                foreach (int ord in ords)
                {
                    int hi = last;
                    var targetMap = targetProfile.Numbers.GetValueOrDefault(ord);
                    // A map counts only for the base part it was built against.
                    if (readerMap is not null && readerMap.BaseOrd >= 0 && readerProfile.BaseBookId == targetBookId && readerMap.BaseOrd != ord) continue;
                    if (targetMap is not null && targetMap.BaseOrd >= 0 && readerBaseOrd >= 0 && targetMap.BaseOrd != readerBaseOrd) continue;
                    int siman = targetMap is null ? baseNumber : FromBaseNumber(targetMap.Pairs, baseNumber);
                    bool mapped = readerMap is not null || targetMap is not null;
                    if (!mapped && k.Seif > 0 && readerProfile.N2IsBaseSeif && targetProfile.N2IsBaseSeif)
                    {
                        var seif = LowerBound(reads, targetProfile, hi, ord, k.Siman, k.Seif);
                        if (seif is { } s && s.Ord == ord && s.Ref.Siman == k.Siman && s.Ref.Seif == k.Seif)
                            return new ParallelPlaceResult { TargetLineId = s.Line.Id, TargetLineIndex = s.Line.LineIndex, Method = "refSeif" };
                        // The siman starts at or before where the seif would be.
                        if (seif is { } after && after.Ord == ord) hi = after.Line.LineIndex + 1;
                    }
                    var found = LowerBound(reads, targetProfile, hi, ord, siman, 0);
                    // A mapped number may fall in a gap of the target's own numbering: the next line of the part.
                    if (found is { } m && m.Ord == ord && (m.Ref.Siman == siman || (mapped && m.Ref.Siman > siman && m.Ref.Siman - siman <= MappedGapMax)))
                        return new ParallelPlaceResult { TargetLineId = m.Line.Id, TargetLineIndex = m.Line.LineIndex, Method = "refSiman" };
                }
            }

            var path = ReaderTocPath(reads, readerBook, readerIndex);
            if (path.Count == 0) return None();
            int readerLast = reads.ReadLastIndex(readerBook);
            double? position = readerLast > 0 ? (double)readerIndex / readerLast : null;
            string partHint = key is { } pk && pk.Part.Length > 0 ? pk.Part : readerProfile.DefaultPart;
            return TocWalk(reads, targetBookId, path, position, () => partHint);
        }

        /// <summary>How far past a mapped number the next numbered line of the part may be (a small gap only).</summary>
        private const int MappedGapMax = 3;

        /// <summary>A part's own number in the base's terms: the pair's base number, else interpolated
        /// between the pairs around it (beyond them: the nearest pair's base number shifted by the distance).</summary>
        private static int ToBaseNumber((int Own, int Base)[] map, int own)
        {
            int i = Array.FindIndex(map, x => x.Own >= own);
            if (i >= 0 && map[i].Own == own) return map[i].Base;
            if (i < 0) return Math.Max(1, map[^1].Base + own - map[^1].Own);
            if (i == 0) return Math.Max(1, map[0].Base - (map[0].Own - own));
            var (a, b) = (map[i - 1], map[i]);
            return a.Base + (int)Math.Round((double)(own - a.Own) * (b.Base - a.Base) / (b.Own - a.Own));
        }

        /// <summary>The first own number of a base number (pairs ascend in both): exact, else interpolated.</summary>
        private static int FromBaseNumber((int Own, int Base)[] map, int baseNumber)
        {
            int i = Array.FindIndex(map, x => x.Base >= baseNumber);
            if (i >= 0 && map[i].Base == baseNumber) return map[i].Own;
            if (i < 0) return Math.Max(1, map[^1].Own + baseNumber - map[^1].Base);
            if (i == 0) return Math.Max(1, map[0].Own - (map[0].Base - baseNumber));
            var (a, b) = (map[i - 1], map[i]);
            // The pair before holds the last comment of a smaller base number: its next own number on.
            return Math.Max(a.Own + 1, a.Own + (int)Math.Round((double)(baseNumber - a.Base) * (b.Own - a.Own) / (b.Base - a.Base)));
        }

        /// <summary>Lines looked back for the heading at or before a line before the TOC tree is descended.</summary>
        private const int SectionLookBack = 512;

        /// <summary>The TOC section holding a line of the book (indexed reads only): the line's own
        /// tocEntryId, else the deepest heading in the few lines before it, else a descent of the TOC
        /// tree (children by parentId, the last one starting at or before the line).</summary>
        private static ParallelSection? SectionOf(ParallelReads reads, int bookId, int lineId, int lineIndex)
        {
            // The heading nearest before the line wins over the line's own tocEntryId (a shallower
            // ancestor there must not hide a deeper heading in between); a tie goes to the deeper one.
            ParallelSection? entry = null;
            foreach (int? candidate in new[] { reads.ReadTocHeadingInWindow(bookId, Math.Max(0, lineIndex - SectionLookBack), lineIndex), reads.ReadLineTocEntryId(lineId) })
            {
                if (candidate is not int id || reads.ReadTocSection(id) is not { } e || e.LineIndex > lineIndex) continue;
                if (entry is null || e.LineIndex > entry.LineIndex || (e.LineIndex == entry.LineIndex && e.Level > entry.Level)) entry = e;
            }
            entry ??= DescendToc(reads, bookId, lineIndex);
            if (entry is null) return null;

            // The end: the next sibling's start, else the parent's next sibling's, up to the roots.
            int end = reads.ReadLastIndex(bookId) + 1;
            var current = entry;
            for (int depth = 0; current is not null && depth < 32; depth++)
            {
                var siblings = current.ParentId is int parent ? reads.ReadTocChildren(parent) : reads.ReadTocRoots(bookId);
                int? next = null;
                foreach (var s in siblings)
                    if (s.LineIndex is int li && li > entry.LineIndex && (next is null || li < next)) next = li;
                if (next is int n) { end = n; break; }
                current = current.ParentId is int up ? reads.ReadTocSection(up) : null;
            }
            entry.EndIndex = Math.Max(end, entry.LineIndex + 1);
            return entry;
        }

        /// <summary>From the roots down: at each level the child starting last at or before the line.</summary>
        private static ParallelSection? DescendToc(ParallelReads reads, int bookId, int lineIndex)
        {
            ParallelSection? best = null;
            var nodes = reads.ReadTocRoots(bookId);
            for (int depth = 0; nodes.Count > 0 && depth < 32; depth++)
            {
                // An entry with no line of its own stands for its children (a few levels at most).
                for (int flatten = 0; flatten < 4 && nodes.Any(n => n.LineIndex is null); flatten++)
                    nodes = nodes.SelectMany(n => n.LineIndex is null ? reads.ReadTocChildren(n.Id) : new List<ParallelTocRow> { n }).ToList();
                ParallelTocRow? pick = null;
                foreach (var n in nodes)
                    if (n.LineIndex is int li && li <= lineIndex && (pick is null || li >= pick.Value.LineIndex!.Value)) pick = n;
                if (pick is not { } p) break;
                if (p.LineId != null && reads.ReadTocSection(p.Id) is { } s) best = s;
                nodes = reads.ReadTocChildren(p.Id);
            }
            return best;
        }

        private static ParallelPlaceResult None() => new() { Method = "none" };

        /// <summary>The nearest candidate line with a link (candidates are nearest first), a preferred
        /// connection type first, then the earliest line of the other book.</summary>
        private static ParallelLinkRow? PickLink(List<ParallelLinkRow> links, List<int> candidates, HashSet<int> preferred)
        {
            ParallelLinkRow? best = null;
            (int, int, int) bestRank = default;
            foreach (var link in links)
            {
                int c = candidates.IndexOf(link.ReaderLineId);
                if (c < 0) continue;
                var rank = (c, preferred.Contains(link.TypeId) ? 0 : 1, link.OtherLineIndex);
                if (best == null || rank.CompareTo(bestRank) < 0) { best = link; bestRank = rank; }
            }
            return best;
        }

        /// <summary>The target's part for the reader's (empty list: none): the same name; else the single
        /// part whose words begin or end with the other's (a named subsection written in one book and left
        /// out in the other: "part" / "part subsection" / "subsection"); else, when both books have a single
        /// named part and the reader cites its own, the target's (the two name the same part differently).</summary>
        private static List<int> PartOrdinals(ParallelProfile p, string part, ParallelProfile reader)
        {
            var ords = new List<int>();
            int i = Array.IndexOf(p.Parts, part);
            // A book with no default part keeps "" for its citations that write none.
            if (i < 0 && string.Equals(p.DefaultPart, part, StringComparison.Ordinal)) i = Array.IndexOf(p.Parts, "");
            if (i >= 0) { ords.Add(i); return ords; }
            // No part of that name: the part that differs only by a named subsection ("part" / "part
            // subsection" / "subsection"), else one sharing distinctive words with it (a subsection named a
            // little differently). Several: the one sharing the most words, when only one does.
            if (part.Length > 0)
            {
                var words = part.Split(' ');
                var common = CommonWords(p.Parts);
                int Shared(string q) => q.Split(' ').Distinct().Count(w => Array.IndexOf(words, w) >= 0);
                // A word only this one target part has (a generic word shared by several parts tells nothing).
                int Distinct(string q) => q.Split(' ').Distinct().Count(w => Array.IndexOf(words, w) >= 0
                    && w.Length >= 3 && ParallelRef.HebrewNumeral(w) == 0 && !common.Contains(w)
                    && p.Parts.Count(o => Array.IndexOf(o.Split(' '), w) >= 0) == 1);
                foreach (var score in new Func<string, int>[]
                    { q => WordsOverlapAtEdge(q, part) ? Shared(q) : 0, Distinct })
                {
                    var scores = p.Parts.Select(q => q.Length == 0 ? 0 : score(q)).ToArray();
                    // Several candidates, the book's main part among them: the reader named a subsection.
                    if (scores.Count(v => v > 0) > 1)
                        for (int k = 0; k < scores.Length; k++)
                            if (string.Equals(p.Parts[k], p.DefaultPart, StringComparison.Ordinal)) scores[k] = 0;
                    int best = scores.Length == 0 ? 0 : scores.Max();
                    if (best == 0) continue;
                    var top = Enumerable.Range(0, scores.Length).Where(k => scores[k] == best).ToList();
                    if (top.Count == 1) { ords.Add(top[0]); return ords; }
                }
            }
            // Two single-part books that name their part differently.
            // Only for related books (one is the other's base, or they share a base).
            bool related = reader.BaseBookId == p.BookId || p.BaseBookId == reader.BookId
                || (reader.BaseBookId is int rb && rb == p.BaseBookId);
            if (related && p.Parts.Count(x => x.Length > 0) == 1 && reader.Parts.Count(x => x.Length > 0) <= 1
                && string.Equals(part, reader.DefaultPart, StringComparison.Ordinal))
                ords.Add(Array.FindIndex(p.Parts, x => x.Length > 0));
            return ords;
        }

        /// <summary>Words every non-empty part has (the part's own name in "part subsection" names): no
        /// help in telling the parts apart. Empty for a book with fewer than two named parts.</summary>
        private static HashSet<string> CommonWords(string[] parts)
        {
            var named = parts.Where(x => x.Length > 0).ToList();
            var common = new HashSet<string>(StringComparer.Ordinal);
            if (named.Count < 2) return common;
            common.UnionWith(named[0].Split(' '));
            foreach (string x in named.Skip(1)) common.IntersectWith(x.Split(' '));
            return common;
        }

        /// <summary>One part name is the other's first or last words (whole words).</summary>
        private static bool WordsOverlapAtEdge(string a, string b)
        {
            if (a.Length == b.Length) return false;
            string shortName = a.Length < b.Length ? a : b, longName = a.Length < b.Length ? b : a;
            // A lone short word or number (a generic "part 2") is no name.
            if (shortName.IndexOf(' ') < 0 && (shortName.Length < 4 || ParallelRef.HebrewNumeral(shortName) > 0)) return false;
            return longName.StartsWith(shortName + " ", StringComparison.Ordinal) || longName.EndsWith(" " + shortName, StringComparison.Ordinal);
        }

        private readonly record struct ParallelProbe(ParallelLineRow Line, ParallelRef Ref, int Ord);

        /// <summary>The first line with a parsed citation at or after <paramref name="fromIndex"/>.</summary>
        private static ParallelProbe? Probe(ParallelReads reads, ParallelProfile p, int fromIndex)
        {
            for (int step = 0; step < 8; step++)
            {
                var rows = reads.ReadRefsFrom(p.BookId, fromIndex, 6);
                if (rows.Count == 0) return null;
                // A part the profile's sample did not see has no known place in the order: stepped over.
                foreach (var row in rows)
                    if (ParallelRef.Parse(row.HeRef, p.SimanInTitle) is { } r && Array.IndexOf(p.Parts, r.Part.Length > 0 ? r.Part : p.DefaultPart) is int ord && ord >= 0)
                        return new ParallelProbe(row, r, ord);
                fromIndex = rows[^1].LineIndex + 1;
            }
            return null;
        }

        /// <summary>Binary search over lineIndex in [0, <paramref name="end"/>): the first line whose
        /// citation is at or after (ord, siman, seif). One probe (one indexed statement) per step.</summary>
        private static ParallelProbe? LowerBound(ParallelReads reads, ParallelProfile p, int end, int ord, int siman, int seif)
        {
            var want = (ord, siman, seif);
            int lo = 0, hi = end;
            ParallelProbe? atHi = null;
            bool atHiKnown = false;
            while (lo < hi)
            {
                int mid = lo + (hi - lo) / 2;
                var probe = Probe(reads, p, mid);
                if (probe is not { } pr || (pr.Ord, pr.Ref.Siman, pr.Ref.Seif).CompareTo(want) >= 0) { hi = mid; atHi = probe; atHiKnown = true; }
                else lo = Math.Max(mid + 1, pr.Line.LineIndex + 1);
            }
            // The probe made at the final bound already holds the answer.
            return atHiKnown && lo == hi ? atHi : Probe(reads, p, lo);
        }

        /// <summary>The titles of the TOC heading at or before the line, root first; a single root
        /// (the book's own title) is left out.</summary>
        private static List<string> ReaderTocPath(ParallelReads reads, int bookId, int lineIndex)
        {
            var path = new List<string>();
            int? id = reads.ReadTocHeadingAtOrBefore(bookId, lineIndex);
            for (int depth = 0; id is int entryId && depth < 32; depth++)
            {
                var entry = reads.ReadTocEntry(entryId);
                if (entry is null) break;
                path.Insert(0, entry.Value.Text);
                id = entry.Value.ParentId;
            }
            if (path.Count > 1 && reads.ReadTocRoots(bookId).Count == 1) path.RemoveAt(0);
            return path;
        }

        /// <summary>Walks the target's TOC level by level (children by parentId), matching each title by
        /// text or by its number. A title with no match at the level is passed over (the reader's own book
        /// title; a part or level the target does not have). Several matches: the same text first, then
        /// the one nearest the reader's relative position, else the one whose children hold the next
        /// title; still several: the walk stops at the last sure level (never the first of a tie).</summary>
        /// <param name="partHintOf">Gives the reader's part, asked at most once (its citation's, else its book's main part), or null: when a
        /// title matches nothing at a level of parts, the one part named like it is entered, once.</param>
        private static ParallelPlaceResult TocWalk(ParallelReads reads, int targetBookId, List<string> titles, double? position, Func<string?> partHintOf)
        {
            var nodes = reads.ReadTocRoots(targetBookId);
            if (nodes.Count == 1 && !TitleMatches(nodes[0].Text, titles[0])) nodes = reads.ReadTocChildren(nodes[0].Id);
            int last = position.HasValue ? reads.ReadLastIndex(targetBookId) : 0;
            ParallelTocRow? best = null;
            bool skipped = false, matchedAny = false, hintUsed = false;
            string? partHint = null;
            List<ParallelTocRow>? chosenChildren = null;
            List<ParallelTocRow>? hintLevel = null, hintChildren = null;
            ParallelTocRow? hintPart = null;
            // The chosen entry whose children are not read yet: the next title is first looked up by its
            // exact text (indexed); only when that finds no single entry is the whole level read.
            ParallelTocRow? pendingParent = null;
            (int Min, int Max)? idBounds = null;
            for (int i = 0; i < titles.Count && (pendingParent != null || nodes.Count > 0); i++)
            {
                string title = titles[i];
                if (pendingParent is { } parent)
                {
                    var exact = ExactChild(reads, targetBookId, ref idBounds, parent, title);
                    if (exact.Count == 1)
                    {
                        // The one entry of that text: what the level's read would choose (same text wins ties).
                        skipped = false;
                        matchedAny = true;
                        if (exact[0].LineId != null) best = exact[0];
                        pendingParent = exact[0];
                        continue;
                    }
                    pendingParent = null;
                    nodes = reads.ReadTocChildren(parent.Id);
                    if (nodes.Count == 0) break;
                }
                // After a passed-over inner title only the same text counts (a bare number could hit another level).
                var matches = nodes.Where(n => skipped
                    ? string.Equals(ParallelRef.Clean(n.Text), ParallelRef.Clean(title), StringComparison.Ordinal)
                    : TitleMatches(n.Text, title)).ToList();
                // Leading titles that match nothing (the reader's own book title) pass freely.
                if (matches.Count == 0)
                {
                    // The path names no part where the target has several: the reader's part, when exactly one
                    // node is named like it and holds the title.
                    // Only where the level has several entries; the one part's children are read once per walk.
                    if (!hintUsed && nodes.Count > 1)
                    {
                        if (!ReferenceEquals(hintLevel, nodes))
                        {
                            hintLevel = nodes;
                            partHint ??= partHintOf() ?? "";
                            var named = nodes.Where(n => PartNamed(n.Text, partHint!)).Take(2).ToList();
                            hintPart = named.Count == 1 ? named[0] : null;
                            hintChildren = hintPart is null ? null : reads.ReadTocChildren(hintPart.Value.Id);
                        }
                        if (hintPart is not null && hintChildren is { } inside && inside.Any(n => TitleMatches(n.Text, title)))
                        {
                            var named = new[] { hintPart.Value };
                            hintUsed = true;
                            matchedAny = true;
                            skipped = false;
                            if (named[0].LineId != null) best = named[0];
                            nodes = inside;
                            i--;
                            continue;
                        }
                    }
                    skipped = matchedAny;
                    continue;
                }
                skipped = false;
                matchedAny = true;
                chosenChildren = null;
                if (matches.Count > 1)
                {
                    string clean = ParallelRef.Clean(title);
                    var same = matches.Where(m => string.Equals(ParallelRef.Clean(m.Text), clean, StringComparison.Ordinal)).ToList();
                    if (same.Count > 0) matches = same;
                }
                if (matches.Count > 1 && position is double pos && last > 0)
                    matches = new List<ParallelTocRow> { matches.OrderBy(m => m.LineIndex is int li ? Math.Abs((double)li / last - pos) : double.MaxValue).First() };
                if (matches.Count > 1 && i + 1 < titles.Count)
                {
                    string next = titles[i + 1];
                    var withNext = new List<(ParallelTocRow Row, List<ParallelTocRow> Children)>();
                    foreach (var m in matches)
                        if (reads.ReadTocChildren(m.Id) is var ch && ch.Any(c => TitleMatches(c.Text, next))) withNext.Add((m, ch));
                    matches = withNext.Select(x => x.Row).ToList();
                    if (withNext.Count == 1) chosenChildren = withNext[0].Children;
                }
                if (matches.Count != 1) break;
                var chosen = matches[0];
                if (chosen.LineId != null) best = chosen;
                if (chosenChildren != null) nodes = chosenChildren;
                else pendingParent = chosen;
            }
            return best is { } b
                ? new ParallelPlaceResult { TargetLineId = b.LineId, TargetLineIndex = b.LineIndex, Method = "toc" }
                : None();
        }

        /// <summary>The children of <paramref name="parent"/> whose text is the title's (indexed, the level not
        /// read): exactly one is the entry the level's read would choose (the same text wins its ties). Only
        /// children one level down are looked up; another level falls to the level's read. Not seen: a
        /// sibling whose raw text differs but cleans to the same (or sits at another level) - a tie the
        /// level's read would settle; rare, and accuracy on the parity rig is unchanged.</summary>
        private static List<ParallelTocRow> ExactChild(ParallelReads reads, int bookId, ref (int Min, int Max)? idBounds, ParallelTocRow parent, string title)
        {
            string clean = ParallelRef.Clean(title);
            idBounds ??= reads.ReadTocIdBounds(bookId);
            return reads.ReadTocChildByText(parent.Id, parent.Level + 1, idBounds.Value, title, clean)
                .Where(n => string.Equals(ParallelRef.Clean(n.Text), clean, StringComparison.Ordinal)).ToList();
        }

        /// <summary>A TOC entry named as the part: the same text, or one is the other's first or last words.</summary>
        private static bool PartNamed(string entry, string part)
        {
            string ce = ParallelRef.Clean(entry), cp = ParallelRef.Clean(part);
            return cp.Length > 0 && (string.Equals(ce, cp, StringComparison.Ordinal) || WordsOverlapAtEdge(ce, cp));
        }

        private static bool TitleMatches(string a, string b)
        {
            string ca = ParallelRef.Clean(a), cb = ParallelRef.Clean(b);
            if (string.Equals(ca, cb, StringComparison.Ordinal)) return true;
            int na = LastNumber(ca), nb = LastNumber(cb);
            return na > 0 && na == nb;
        }

        private static int LastNumber(string s)
        {
            int space = s.LastIndexOf(' ');
            return ParallelRef.HebrewNumeral(space < 0 ? s : s[(space + 1)..]);
        }

        // ── The per-book profile ─────────────────────────────────────────────────────────

        private ParallelProfile Profile(ParallelReads reads, int bookId, int depth)
        {
            lock (_parallelLock)
            {
                var stamp = DatabaseFileStamp();
                if (stamp != _parallelStamp) { _parallelStamp = stamp; _parallelVerified.Clear(); }
                string signature = ParallelFormat + ";lib:" + Path.GetFullPath(_databasePath!).ToLowerInvariant();
                bool clearAll = !string.Equals(_parallelWrittenSignature, signature, StringComparison.Ordinal)
                    && !string.Equals(reads.ReadSignature(), signature, StringComparison.Ordinal);
                if (!clearAll) _parallelWrittenSignature = signature;

                var stored = clearAll ? null : reads.ReadProfile(bookId);
                if (stored != null && _parallelVerified.Contains(bookId)) return FromRow(bookId, stored);
                var (fingerprint, lineCount) = Fingerprint(reads, bookId);
                if (stored != null && stored.Fingerprint == fingerprint)
                {
                    _parallelVerified.Add(bookId);
                    return FromRow(bookId, stored);
                }

                var built = Build(reads, bookId, depth, lineCount);
                // Building may have saved the base book's profile (and the signature) meanwhile.
                if (string.Equals(_parallelWrittenSignature, signature, StringComparison.Ordinal)) clearAll = false;
                var row = new ParallelProfileRow(fingerprint, built.HasRefs, built.RefsOrdered, built.N2IsBaseSeif, built.BaseBookId,
                    built.DefaultPart, string.Join(PartSeparator, built.Parts), built.SimanInTitle, FormatNumbers(built.Numbers));
                try
                {
                    string companionPath = CompanionDatabasePath();
                    Directory.CreateDirectory(Path.GetDirectoryName(companionPath)!);
                    WriteParallelProfile(companionPath, clearAll, signature, bookId, row);
                    _parallelWrittenSignature = signature;
                    _parallelVerified.Add(bookId);
                    reads.ForgetTables();
                }
                catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException)
                {
                    // Read-only app folder: the profile is used for this call and built again next time.
                    _parallelWriteError = "ResolveParallelPlace: the book profile could not be saved in the companion DB: " + e;
                }
                return built;
            }
        }

        /// <summary>The book writes its siman inside the first field ("book siman, seif"): that field
        /// changes from line to line while, without its trailing numeral, it stays the book's one title.
        /// A book whose first field is always the same title (Otzaria's "book, siman, seif") never is,
        /// nor a title with a volume number (too few distinct values).</summary>
        private static bool SimanInTitle(List<(int Id, string HeRef)> sample)
        {
            var fields = new HashSet<string>(StringComparer.Ordinal);
            var stems = new HashSet<string>(StringComparer.Ordinal);
            int withTail = 0, total = 0;
            foreach (var (_, heRef) in sample)
            {
                if (ParallelRef.FirstField(heRef) is not { } f) continue;
                total++;
                fields.Add(f.Field);
                if (f.Stem is { } stem) { withTail++; stems.Add(stem); }
            }
            // Many different numbers (simanim run into the hundreds): a multi-volume title ("book vol N,
            // siman, seif") has only a few volumes and keeps its plain parse.
            return fields.Count >= 30 && stems.Count <= 2 && withTail * 2 >= total;
        }

        private static ParallelProfile FromRow(int bookId, ParallelProfileRow r) =>
            new(bookId, r.HasRefs, r.RefsOrdered, r.N2IsBaseSeif, r.BaseBookId, r.DefaultPart, r.Parts.Split(PartSeparator), r.SimanInTitle, ParseNumbers(r.NumberMap));

        /// <summary>"ord>baseOrd:own=base,own=base;ord>baseOrd:..." (ASCII digits; baseOrd -1 = unknown).</summary>
        private static string FormatNumbers(IReadOnlyDictionary<int, ParallelNumberMap> numbers) =>
            string.Join(";", numbers.OrderBy(kv => kv.Key).Select(kv => string.Create(CultureInfo.InvariantCulture, $"{kv.Key}>{kv.Value.BaseOrd}:")
                + string.Join(",", kv.Value.Pairs.Select(x => string.Create(CultureInfo.InvariantCulture, $"{x.Own}={x.Base}")))));

        private static IReadOnlyDictionary<int, ParallelNumberMap> ParseNumbers(string s)
        {
            var map = new Dictionary<int, ParallelNumberMap>();
            foreach (string part in s.Split(';', StringSplitOptions.RemoveEmptyEntries))
            {
                int colon = part.IndexOf(':'), gt = part.IndexOf('>');
                if (gt <= 0 || colon <= gt + 1 || !int.TryParse(part[..gt], NumberStyles.None, CultureInfo.InvariantCulture, out int ord)
                    || !int.TryParse(part[(gt + 1)..colon], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out int baseOrd)) continue;
                var pairs = new List<(int, int)>();
                foreach (string pair in part[(colon + 1)..].Split(',', StringSplitOptions.RemoveEmptyEntries))
                {
                    int eq = pair.IndexOf('=');
                    if (eq > 0 && int.TryParse(pair[..eq], NumberStyles.None, CultureInfo.InvariantCulture, out int own)
                        && int.TryParse(pair[(eq + 1)..], NumberStyles.None, CultureInfo.InvariantCulture, out int b)) pairs.Add((own, b));
                }
                if (pairs.Count > 0) map[ord] = new ParallelNumberMap(baseOrd, pairs.ToArray());
            }
            return map;
        }

        private static (string Fingerprint, long LineCount) Fingerprint(ParallelReads reads, int bookId)
        {
            var (count, total, max) = reads.ReadFingerprint(bookId);
            return (string.Create(CultureInfo.InvariantCulture, $"{count}:{total:R}:{max}"), count);
        }

        /// <summary>About this many sampled lines make a profile: enough to see every part of any
        /// size and the order of the citations, read in a few ms even in the largest book.</summary>
        private const int ProfileSampleLines = 1500;
        /// <summary>Sampled lines whose links decide the base and the n2 check.</summary>
        private const int ProfileLinkSampleLines = 300;

        /// <summary>A sample of the book's citations (every n-th line, by the index: part order, order
        /// check), its base book, and the n2 check against the base over the sampled lines' links.</summary>
        private ParallelProfile Build(ParallelReads reads, int bookId, int depth, long lineCount)
        {
            int step = (int)Math.Max(1, lineCount / ProfileSampleLines);
            var sample = reads.ReadRefSample(bookId, step);
            var refs = new List<ParallelRef>();
            var refLines = new List<int>();
            var ownCounts = new Dictionary<string, int>(StringComparer.Ordinal);
            bool simanInTitle = SimanInTitle(sample);
            foreach (var (id, heRef) in sample)
            {
                if (ParallelRef.Parse(heRef, simanInTitle) is not { } r) continue;
                refs.Add(r);
                refLines.Add(id);
                ownCounts[r.Part] = ownCounts.GetValueOrDefault(r.Part) + 1;
            }
            var linkSample = new List<int>();
            for (int i = 0; i < ProfileLinkSampleLines && refLines.Count > 0; i++)
            {
                int id = refLines[(int)((long)i * refLines.Count / ProfileLinkSampleLines)];
                if (linkSample.Count == 0 || linkSample[^1] != id) linkSample.Add(id);
            }
            bool hasRefs = refs.Count > 0;

            int? commentaryType = reads.ReadConnectionTypeId("COMMENTARY");
            int? baseId = null;
            if (reads.HasBookBaseText) baseId = reads.ReadDeclaredBases(bookId).Cast<int?>().FirstOrDefault();
            if (baseId is null && commentaryType is int ct) baseId = reads.ReadBaseByLinks(bookId, ct, linkSample);
            if (baseId == bookId) baseId = null;

            ParallelProfile? baseProfile = baseId is int b && depth < 3 ? Profile(reads, b, depth + 1) : null;
            // The part most of its citations are in; a book that mostly writes none is in its base's. Its
            // citations with no part are in that default part.
            string ownMain = ownCounts.OrderByDescending(kv => kv.Value).Select(kv => kv.Key).FirstOrDefault() ?? "";
            string defaultPart = ownMain.Length > 0 ? ownMain : baseProfile?.DefaultPart ?? "";

            // The order check runs over the parts as resolved (no part = the default part).
            var parts = new List<string>();
            (int, int, int)? previous = null;
            long ordered = 0, pairs = 0;
            foreach (var r in refs)
            {
                string part = r.Part.Length > 0 ? r.Part : defaultPart;
                if (!parts.Contains(part)) parts.Add(part);
                var k = (parts.IndexOf(part), r.Siman, r.Seif);
                if (previous is { } prev) { pairs++; if (k.CompareTo(prev) >= 0) ordered++; }
                previous = k;
            }

            bool n2IsBaseSeif = true;
            // The sampled lines' links to the base: read once for the n2 check and the own-numbering check.
            var sampleLinkRefs = baseId is int lb && commentaryType is int lt ? reads.ReadBaseLinkRefs(linkSample, lb, lt) : null;
            if (baseId is int baseBook && commentaryType is int type)
            {
                int same = 0, agree = 0;
                foreach (var (baseRef, bookRef) in sampleLinkRefs!)
                {
                    if (ParallelRef.Parse(baseRef, baseProfile?.SimanInTitle ?? false) is not { } x || ParallelRef.Parse(bookRef, simanInTitle) is not { } y) continue;
                    if (x.Siman != y.Siman || x.Seif == 0 || y.Seif == 0) continue;
                    same++;
                    if (x.Seif == y.Seif) agree++;
                }
                n2IsBaseSeif = same >= 10 && agree >= same * 0.9;
            }

            var numbers = baseId is int nb && commentaryType is int nt
                ? OwnNumbering(reads, nb, nt, baseProfile, simanInTitle, defaultPart, parts, refs, refLines, sampleLinkRefs!)
                : new Dictionary<int, ParallelNumberMap>();
            return new ParallelProfile(bookId, hasRefs, pairs == 0 || ordered >= pairs * 0.99, n2IsBaseSeif, baseId,
                defaultPart, parts.Count > 0 ? parts.ToArray() : new[] { "" }, simanInTitle, numbers);
        }

        /// <summary>The longest subsequence whose base numbers do not fall (own numbers already rise), O(n^2) over a few hundred pairs.</summary>
        private static (int Own, int Base)[] LongestRisingRun(List<(int Own, int Base)> pairs)
        {
            var length = new int[pairs.Count];
            var previous = new int[pairs.Count];
            int bestEnd = 0;
            for (int i = 0; i < pairs.Count; i++)
            {
                length[i] = 1; previous[i] = -1;
                for (int j = 0; j < i; j++)
                    if (pairs[j].Base <= pairs[i].Base && length[j] + 1 > length[i]) { length[i] = length[j] + 1; previous[i] = j; }
                if (length[i] > length[bestEnd]) bestEnd = i;
            }
            var run = new List<(int Own, int Base)>();
            for (int i = bestEnd; i >= 0 && pairs.Count > 0; i = previous[i]) run.Insert(0, pairs[i]);
            return run.ToArray();
        }

        /// <summary>Most sampled lines whose links are read for the parts numbering their own comments.</summary>
        private const int OwnNumberingMaxLines = 400;

        /// <summary>The parts whose 1st number is not the base's siman (decided from the links of the
        /// sampled lines: most disagree), and for each the (own number, base number) pairs the links of
        /// all its sampled lines show - pairs in order in both numbers; a pair out of order is dropped.</summary>
        private static Dictionary<int, ParallelNumberMap> OwnNumbering(ParallelReads reads, int baseBook, int type, ParallelProfile? baseProfile,
            bool simanInTitle, string defaultPart, List<string> parts, List<ParallelRef> refs, List<int> refLines, List<(string BaseRef, string BookRef)> sampleLinkRefs)
        {
            var result = new Dictionary<int, ParallelNumberMap>();
            bool baseSplit = baseProfile?.SimanInTitle ?? false;
            int OrdOf(ParallelRef r) => parts.IndexOf(r.Part.Length > 0 ? r.Part : defaultPart);
            var votes = new Dictionary<int, (int Agree, int Total)>();
            foreach (var (baseRef, bookRef) in sampleLinkRefs)
            {
                if (ParallelRef.Parse(baseRef, baseSplit) is not { } x || ParallelRef.Parse(bookRef, simanInTitle) is not { } y) continue;
                int ord = OrdOf(y);
                if (ord < 0) continue;
                var v = votes.GetValueOrDefault(ord);
                votes[ord] = (v.Agree + (x.Siman == y.Siman ? 1 : 0), v.Total + 1);
            }
            // Parts the sample's links do not show agreeing (few or no votes, or most disagree): the links of
            // all their sampled lines (one statement, at most OwnNumberingMaxLines lines) give the pairs.
            bool Unsure(int ord) => votes.GetValueOrDefault(ord) is var v && !(v.Total >= 3 && v.Agree * 2 >= v.Total);
            var unsure = new List<int>();
            for (int i = 0; i < refs.Count; i++)
                if (OrdOf(refs[i]) is int o && o >= 0 && Unsure(o)) unsure.Add(refLines[i]);
            // Spread over them when there are more.
            var lines = unsure.Count <= OwnNumberingMaxLines ? unsure
                : Enumerable.Range(0, OwnNumberingMaxLines).Select(i => unsure[(int)((long)i * unsure.Count / OwnNumberingMaxLines)]).ToList();
            var rowsByPart = new Dictionary<int, List<(int Own, int Base, string BasePart)>>();
            foreach (var (baseRef, bookRef) in reads.ReadBaseLinkRefs(lines, baseBook, type))
                if (ParallelRef.Parse(baseRef, baseSplit) is { } x && ParallelRef.Parse(bookRef, simanInTitle) is { } y && OrdOf(y) is int o && o >= 0 && Unsure(o))
                {
                    if (!rowsByPart.TryGetValue(o, out var list)) rowsByPart[o] = list = new();
                    list.Add((y.Siman, x.Siman, x.Part.Length > 0 ? x.Part : baseProfile?.DefaultPart ?? ""));
                }
            foreach (var (ord, rows) in rowsByPart)
            {
                var v = votes.GetValueOrDefault(ord);
                // A small part (few votes in the sample): the votes of all its sampled lines decide.
                if (v.Total < 3)
                {
                    int agree = rows.Count(r => r.Own == r.Base);
                    if (rows.Count < 3 || agree * 2 >= rows.Count) continue;
                }
                string basePart = rows.GroupBy(r => r.BasePart).OrderByDescending(g => g.Count()).First().Key;
                // One pair per own number (its smallest base number), then the longest run rising in both:
                // a stray link (a comment pointing far away) cannot cut off the pairs after it.
                var byOwn = rows.Where(r => r.BasePart == basePart).GroupBy(r => r.Own).OrderBy(g => g.Key)
                    .Select(g => (Own: g.Key, Base: g.Min(r => r.Base))).ToList();
                result[ord] = new ParallelNumberMap(baseProfile is null ? -1 : Array.IndexOf(baseProfile.Parts, basePart), LongestRisingRun(byOwn));
            }
            return result;
        }
    }
}
