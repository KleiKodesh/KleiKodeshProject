using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using FtsLib;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The main library followed by each extra library (ascending slot), served to the FTS engine
    /// as ONE corpus. Used only when at least one extra library is configured; with none the engine
    /// keeps the plain <see cref="SeforimDbFtsCorpus"/> and nothing here runs.
    ///
    /// Each source is a <see cref="SeforimDbFtsCorpus"/> over its own file (its own schema probe and
    /// zstd dictionary). Ids are lifted at the boundary (<see cref="SeforimDbLibraryId"/>): the main
    /// library's are unchanged, a line of slot N is (N &lt;&lt; 40) + local, a book of slot N is
    /// N * 50,000,000 + local. Every call is routed to the owning source by id band.
    ///
    /// Index order (catalog order): the books of the MERGED catalog tree - the main library's books keep
    /// their relative order exactly, and each extra library's books sit where the merged tree puts them
    /// (<see cref="MergedBlocks"/>); with any other book order the extra libraries follow the main one in
    /// their own catalog order. An extra library's footnotes are not indexed (their virtual ids cannot hold
    /// a lifted line id), and the user's book order applies to the main library only.
    ///
    /// THINKING only: no SQL, no connection; the sources read their files.
    /// </summary>
    internal sealed class SeforimDbFtsCompositeCorpus : ISeforimDbFtsSearchCorpus
    {
        private readonly SeforimDbFtsCorpus _main;
        private readonly string _mainPath;
        /// <summary>The book order is the catalog's: the extra libraries' books then sit where the MERGED catalog
        /// puts them (see <see cref="MergedBlocks"/>). Any other order keeps the extra libraries after the main one.</summary>
        private readonly bool _catalogOrder;
        private readonly IReadOnlyList<SeforimDbAdditionalLibrary> _libraries;
        /// <summary>The extra libraries' corpora, opened on first need (a snippet fetch for main
        /// lines never loads an extra library's dictionary). Index i = _libraries[i].</summary>
        private readonly SeforimDbFtsCorpus?[] _extras;

        /// <summary>Otzaria's layout (<see cref="SeforimDbFtsCorpus"/> <c>otzariaLayout</c>) in every source: Otzaria's
        /// index with the extra libraries' peer index (<see cref="OtzariaExtrasIndex"/>), whose texts are laid out so.</summary>
        private readonly bool _otzariaLayout;
        /// <summary>With Otzaria's layout: the extra libraries' first position (1-based), the main library's
        /// positions being Otzaria's own from 1.</summary>
        private readonly long _otzariaExtrasFirst;

        /// <param name="libraries">The extra libraries, ascending by slot, files present.</param>
        /// <param name="otzariaExtrasBase">Otzaria's index with the extra libraries' peer index built from this
        /// engine position on (<see cref="OtzariaExtrasIndex.BaseFor"/>): every source's texts laid out as
        /// Otzaria's index holds them (its footnotes after each line, no notes books), the main library at
        /// Otzaria's positions, then each extra library in slot order, its books in its catalog order.</param>
        public SeforimDbFtsCompositeCorpus(string mainPath, string? bookOrder, IReadOnlyList<SeforimDbAdditionalLibrary> libraries,
                                           long? otzariaExtrasBase = null)
        {
            _otzariaLayout = otzariaExtrasBase != null;
            _otzariaExtrasFirst = (otzariaExtrasBase ?? 0) + 1;
            _mainPath = mainPath;
            // The set was taken when the service started; a file may have gone or been locked since. A library
            // that does not open is served as absent (its hits are missing), never as a failure of all search.
            var usable = new List<SeforimDbAdditionalLibrary>(libraries.Count);
            foreach (var library in libraries)
                if (SeforimDbQueries.ProbeLibraryFile(library.Path) == null) usable.Add(library);
            _libraries = usable;
            _extras = new SeforimDbFtsCorpus?[usable.Count];
            _main = new SeforimDbFtsCorpus(mainPath, bookOrder, otzariaLayout: _otzariaLayout);
            _catalogOrder = SeforimDbFtsBookOrder.Normalize(bookOrder) == SeforimDbFtsBookOrder.Catalog;
        }

        // ── Routing ──────────────────────────────────────────────────────────────────

        /// <summary>The source index of a global line id: -1 = main, else index into _libraries.
        /// A main footnote id (2^52 and up) is the main library's.</summary>
        private int SourceOfLine(long globalId)
        {
            if (SeforimDbNoteIds.IsVirtual(globalId)) return -1;
            int slot = SeforimDbLibraryId.ResolveLarge(globalId).Slot;
            return slot == 0 ? -1 : IndexOfSlot(slot);
        }

        /// <summary>The source index of a global book (block) id; -1 = main.</summary>
        private int SourceOfBook(long globalBookId)
        {
            if (SeforimDbNoteIds.IsVirtual(globalBookId) || globalBookId < SeforimDbLibraryId.SmallIdBand) return -1;
            return IndexOfSlot((int)(globalBookId / SeforimDbLibraryId.SmallIdBand));
        }

        /// <summary>Index into _libraries of a slot; -2 for a slot not served (its ids match nothing).</summary>
        private int IndexOfSlot(int slot)
        {
            for (int i = 0; i < _libraries.Count; i++) if (_libraries[i].Slot == slot) return i;
            return -2;
        }

        private SeforimDbFtsCorpus Extra(int index) =>
            _extras[index] ??= new SeforimDbFtsCorpus(_libraries[index].Path, SeforimDbFtsBookOrder.Catalog, includeNotes: false,
                                                      otzariaLayout: _otzariaLayout);

        private ISeforimDbFtsSearchCorpus Source(int index) => index == -1 ? _main : Extra(index);

        private long LiftLine(int index, long localId)
        {
            if (index == -1) return localId;
            if (localId < 0 || localId > SeforimDbLibraryId.MaxLargeLocalId)
                throw new InvalidDataException("Line id " + localId + " of " + _libraries[index].Path + " is outside the range a library may use.");
            return SeforimDbLibraryId.ToGlobalLarge(_libraries[index].Slot, localId);
        }

        private long LiftBook(int index, long localId)
        {
            if (index == -1) return localId;
            if (localId < 0 || localId >= SeforimDbLibraryId.SmallIdBand)
                throw new InvalidDataException("Book id " + localId + " of " + _libraries[index].Path + " is outside the range a library may use.");
            return SeforimDbLibraryId.ToGlobalSmall(_libraries[index].Slot, (int)localId);
        }

        private long LocalLine(int index, long globalId) =>
            index == -1 ? globalId : SeforimDbLibraryId.ResolveLarge(globalId).LocalId;

        private long LocalBook(int index, long globalId) =>
            index == -1 ? globalId : SeforimDbLibraryId.ResolveSmall(checked((int)globalId)).LocalId;

        /// <summary>The ids grouped by source in source order (main first), each as LOCAL ids in the
        /// order given. Main footnotes are a group of their own at the very end, so a fetch that
        /// returns groups in this order stays ascending. Ids of a slot not served are dropped.</summary>
        private List<(int Source, List<long> LocalIds)> GroupLines(IEnumerable<long> ids)
        {
            var main = new List<long>();
            List<long>? mainNotes = null;
            var extras = new List<long>?[_libraries.Count];
            foreach (long id in ids)
            {
                if (SeforimDbNoteIds.IsVirtual(id)) { (mainNotes ??= new List<long>()).Add(id); continue; }
                int source = SourceOfLine(id);
                if (source == -1) main.Add(id);
                else if (source >= 0) (extras[source] ??= new List<long>()).Add(LocalLine(source, id));
            }
            var groups = new List<(int, List<long>)>(2 + _libraries.Count);
            if (main.Count > 0) groups.Add((-1, main));
            for (int i = 0; i < extras.Length; i++) if (extras[i] is { } list) groups.Add((i, list));
            if (mainNotes != null) groups.Add((-1, mainNotes));
            return groups;
        }

        // ── Order and blocks ─────────────────────────────────────────────────────────

        private List<(int Source, IReadOnlyList<(long BlockId, long Count)> Blocks)>? _blocksBySource;

        /// <summary>Each source's blocks in result order, LOCAL ids, worked out once per corpus.</summary>
        private List<(int Source, IReadOnlyList<(long BlockId, long Count)> Blocks)> BlocksBySource()
        {
            if (_blocksBySource != null) return _blocksBySource;
            var list = new List<(int, IReadOnlyList<(long, long)>)>(1 + _libraries.Count) { (-1, _main.BlocksInResultOrder()) };
            for (int i = 0; i < _libraries.Count; i++) list.Add((i, Extra(i).BlocksInResultOrder()));
            return _blocksBySource = list;
        }

        public IReadOnlyList<(long BlockId, long Count)> BlocksInResultOrder()
        {
            var all = new List<(long BlockId, long Count)>();
            if (_catalogOrder && !_otzariaLayout)
            {
                foreach (var block in MergedBlocks()) all.Add((block.GlobalId, block.Count));
                return all;
            }
            foreach (var (source, blocks) in BlocksBySource())
                foreach (var (blockId, count) in blocks) all.Add((LiftBook(source, blockId), count));
            return all;
        }

        private List<(int Source, long LocalId, long GlobalId, long Count)>? _mergedBlocks;

        /// <summary>
        /// The blocks of every source in the order of the MERGED catalog (<see cref="SeforimDbQueries.GetMergedBookTreeOrder"/>):
        /// the main library's blocks keep their own order exactly (a book's notes block stays right after
        /// it), and each extra library's block is slotted in before the first main block that comes after it
        /// in the merged tree. Worked out once per corpus.
        /// </summary>
        private List<(int Source, long LocalId, long GlobalId, long Count)> MergedBlocks()
        {
            if (_mergedBlocks != null) return _mergedBlocks;
            var rank = SeforimDbQueries.ForIndexBuild(_mainPath).GetMergedBookTreeOrder();
            int RankOfGlobal(long bookId) => rank.TryGetValue(checked((int)bookId), out int r) ? r : int.MaxValue;

            var main = new List<(int Source, long LocalId, long GlobalId, long Count, int Rank)>();
            var library = new List<(int Source, long LocalId, long GlobalId, long Count, int Rank)>();
            foreach (var (source, blocks) in BlocksBySource())
                foreach (var (blockId, count) in blocks)
                {
                    long global = LiftBook(source, blockId);
                    // A notes block (virtual id) takes its book's place.
                    int r = RankOfGlobal(SeforimDbNoteIds.SourceBookOf(global));
                    (source == -1 ? main : library).Add((source, blockId, global, count, r));
                }
            library.Sort((a, b) => a.Rank != b.Rank ? a.Rank.CompareTo(b.Rank) : a.GlobalId.CompareTo(b.GlobalId));

            var merged = new List<(int, long, long, long)>(main.Count + library.Count);
            int m = 0, l = 0;
            while (m < main.Count || l < library.Count)
            {
                // A library block goes before the next main block when it ranks strictly earlier; a main
                // block and its notes block share a rank, so the notes block is never split from its book.
                bool takeLibrary = l < library.Count && (m >= main.Count || library[l].Rank < main[m].Rank);
                var block = takeLibrary ? library[l++] : main[m++];
                merged.Add((block.Source, block.LocalId, block.GlobalId, block.Count));
            }
            return _mergedBlocks = merged;
        }

        public Dictionary<long, (long First, long Count)> BookPositionRanges()
        {
            var ranges = new Dictionary<long, (long First, long Count)>();
            long next = 1;
            if (_otzariaLayout)
            {
                // Otzaria's positions, then the extra libraries' index from its base (OtzariaExtrasIndex.Build)
                foreach (var entry in _main.BookPositionRanges()) ranges[entry.Key] = entry.Value;
                next = _otzariaExtrasFirst;
                for (int i = 0; i < _libraries.Count; i++)
                    foreach (var (blockId, count) in Extra(i).BlocksInResultOrder())
                    {
                        ranges[LiftBook(i, blockId)] = (next, count);
                        next += count;
                    }
                return ranges;
            }
            foreach (var (blockId, count) in BlocksInResultOrder())
            {
                ranges[blockId] = (next, count);
                next += count;
            }
            return ranges;
        }

        public IEnumerable<(long Id, string Text)> ReadDocumentsInResultOrder(long skip, CancellationToken ct = default)
        {
            if (_catalogOrder)
            {
                _main.EnsureNoteIdsRepresentable();
                foreach (var (source, localId, _, count) in MergedBlocks())
                {
                    if (skip >= count) { skip -= count; continue; }
                    long blockSkip = skip;
                    skip = 0;
                    var corpus = source == -1 ? _main : Extra(source);
                    foreach (var (id, text) in corpus.ReadBlockDocuments(localId, blockSkip, ct))
                        yield return (LiftLine(source, id), text);
                }
                yield break;
            }
            foreach (var (source, blocks) in BlocksBySource())
            {
                long total = 0;
                foreach (var (_, count) in blocks) total += count;
                if (skip >= total) { skip -= total; continue; }
                long sourceSkip = skip;
                skip = 0;
                foreach (var (id, text) in Source(source).ReadDocumentsInResultOrder(sourceSkip, ct))
                    yield return (LiftLine(source, id), text);
            }
        }

        /// <summary>
        /// Each block's scope keys. The main library's are its own (unchanged). An extra library's
        /// book carries its global book key and the key of every folder above it in the MERGED
        /// catalog tree (<see cref="SeforimDbCategoryGraph"/>), so a filter on a main folder that a
        /// library folder joined also takes that library's books.
        /// </summary>
        public IReadOnlyDictionary<long, IReadOnlyList<string>> BlockScopeKeys()
        {
            var keys = new Dictionary<long, IReadOnlyList<string>>();
            foreach (var entry in _main.BlockScopeKeys()) keys[entry.Key] = entry.Value;

            var globalBooks = new List<int>();
            foreach (var (source, blocks) in BlocksBySource())
                if (source >= 0)
                    foreach (var (blockId, _) in blocks) globalBooks.Add(checked((int)LiftBook(source, blockId)));
            if (globalBooks.Count == 0) return keys;

            foreach (var chain in SeforimDbQueries.ForIndexBuild(_mainPath).GetBookCategoryChains(globalBooks))
            {
                var bookKeys = new List<string>(chain.CategoryIds.Count + 1) { SeforimDbFtsSelectionScope.BookKey(chain.BookId) };
                foreach (int categoryId in chain.CategoryIds) bookKeys.Add(SeforimDbFtsSelectionScope.CategoryKey(categoryId));
                keys[chain.BookId] = bookKeys;
            }
            return keys;
        }

        // ── Counts and plain reads ───────────────────────────────────────────────────

        public long CountDocuments()
        {
            long total = _main.CountDocuments();
            for (int i = 0; i < _libraries.Count; i++) total += Extra(i).CountDocuments();
            return total;
        }

        public long CountDocumentsUpTo(long upToId)
        {
            int owner = SourceOfLine(upToId);
            if (owner == -1) return _main.CountDocumentsUpTo(upToId);
            if (owner < -1) return CountDocuments();
            // Libraries are in ascending slot order: every one before the owner is wholly below the id.
            long total = _main.CountDocuments();
            for (int i = 0; i < owner; i++) total += Extra(i).CountDocuments();
            return total + Extra(owner).CountDocumentsUpTo(LocalLine(owner, upToId));
        }

        public string? GetDocumentText(long id)
        {
            int source = SourceOfLine(id);
            return source < -1 ? null : Source(source).GetDocumentText(LocalLine(source, id));
        }

        /// <summary>Every line in id order (the engine's unordered build path; the composite is
        /// ordered, so the engine reads <see cref="ReadDocumentsInResultOrder"/> instead).</summary>
        public IEnumerable<(long Id, string Text)> ReadDocuments(int limit, CancellationToken ct = default)
        {
            int left = limit;
            for (int source = -1; source < _libraries.Count; source++)
            {
                foreach (var (id, text) in Source(source).ReadDocuments(limit == 0 ? 0 : left, ct))
                {
                    yield return (LiftLine(source, id), text);
                    if (limit != 0 && --left == 0) yield break;
                }
            }
        }

        public IEnumerable<(long Id, string Text)> ReadDocumentsAfter(long afterId, int limit = 0, CancellationToken ct = default)
        {
            int owner = SourceOfLine(afterId);
            int afterSlot = SeforimDbNoteIds.IsVirtual(afterId) ? 0 : SeforimDbLibraryId.ResolveLarge(afterId).Slot;
            int left = limit;
            for (int source = -1; source < _libraries.Count; source++)
            {
                if (owner >= 0 && source < owner) continue;
                if (owner == -2 && (source == -1 || _libraries[source].Slot <= afterSlot)) continue;   // slot not served: only later slots follow
                var feed = source == owner
                    ? Source(source).ReadDocumentsAfter(LocalLine(source, afterId), limit == 0 ? 0 : left, ct)
                    : Source(source).ReadDocuments(limit == 0 ? 0 : left, ct);
                foreach (var (id, text) in feed)
                {
                    yield return (LiftLine(source, id), text);
                    if (limit != 0 && --left == 0) yield break;
                }
            }
        }

        // ── Fetches ──────────────────────────────────────────────────────────────────

        public IEnumerable<(long Id, string Text, string Title)> FetchDocuments(IEnumerable<long> ids)
        {
            foreach (var (source, locals) in GroupLines(ids))
                foreach (var (id, text, title) in Source(source).FetchDocuments(locals))
                    yield return (LiftLine(source, id), text, title);
        }

        public IEnumerable<(long Id, string Text, FtsDocumentPlacement Placement)> FetchPlacedDocuments(IEnumerable<long> ids)
        {
            foreach (var (source, locals) in GroupLines(ids))
                foreach (var (id, text, at) in Source(source).FetchPlacedDocuments(locals))
                    yield return (LiftLine(source, id), text, LiftPlacement(source, at));
        }

        public Dictionary<long, FtsDocumentPlacement> FetchPlacements(IReadOnlyList<long> ids)
        {
            var placements = new Dictionary<long, FtsDocumentPlacement>(ids?.Count ?? 0);
            if (ids == null || ids.Count == 0) return placements;
            foreach (var (source, locals) in GroupLines(ids))
                foreach (var entry in Source(source).FetchPlacements(locals))
                    placements[LiftLine(source, entry.Key)] = LiftPlacement(source, entry.Value);
            return placements;
        }

        private FtsDocumentPlacement LiftPlacement(int source, FtsDocumentPlacement at) =>
            source == -1 ? at : new FtsDocumentPlacement(LiftBook(source, at.BookId), at.LineIndex);

        public long? PositionOfLine(long lineId, Dictionary<long, (long First, long Count)> books)
        {
            int source = SourceOfLine(lineId);
            if (source == -1) return _main.PositionOfLine(lineId, books);
            if (source < -1) return null;
            // The source's books under their LOCAL ids, with their global positions.
            var local = new Dictionary<long, (long First, long Count)>();
            foreach (var entry in books)
                if (SourceOfBook(entry.Key) == source) local[LocalBook(source, entry.Key)] = entry.Value;
            return Extra(source).PositionOfLine(LocalLine(source, lineId), local);
        }

        public List<FtsSnippetText> FetchSnippetTexts(IReadOnlyList<long> lineIds, IReadOnlyCollection<long> shortLineIds)
        {
            var plainGroups = GroupLines(lineIds);
            var shortGroups = GroupLines(shortLineIds);
            var result = new List<FtsSnippetText>(lineIds.Count + shortLineIds.Count);
            for (int source = -1; source < _libraries.Count; source++)
            {
                var plain = new List<long>();
                var shorts = new List<long>();
                foreach (var (s, locals) in plainGroups) if (s == source) plain.AddRange(locals);
                foreach (var (s, locals) in shortGroups) if (s == source) shorts.AddRange(locals);
                if (plain.Count == 0 && shorts.Count == 0) continue;
                foreach (var text in Source(source).FetchSnippetTexts(plain, shorts))
                {
                    text.LineId = LiftLine(source, text.LineId);
                    result.Add(text);
                }
            }
            return result;
        }

        public IDictionary<long, (string Previous, string Next)> FetchNeighbourText(IReadOnlyList<long> ids, int radius)
        {
            var neighbours = new Dictionary<long, (string Previous, string Next)>(ids?.Count ?? 0);
            if (ids == null) return neighbours;
            foreach (var (source, locals) in GroupLines(ids))
                foreach (var entry in Source(source).FetchNeighbourText(locals, radius))
                    neighbours[LiftLine(source, entry.Key)] = entry.Value;
            return neighbours;
        }

        public void Dispose()
        {
            _main.Dispose();
            foreach (var extra in _extras) extra?.Dispose();
        }
    }
}
