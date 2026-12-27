using System;
using FtsLib.SeforimDb;
using FtsLib.Index;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// Owns the search engine instance, so a host never has to.
    ///
    /// Both apps used to construct FtsLib's <c>SeforimIndex</c> themselves and pass it into every
    /// Core call — which meant both had to REFERENCE FtsLib, and both hand-rolled the same
    /// lock-guarded lazy singleton to hold it. Core is the layer that knows the engine; a host
    /// should only know that full-text search exists.
    ///
    /// ONE instance per index directory is the rule, not an optimisation: a build and the
    /// searches running beside it must share the engine, because the build publishes new
    /// segments through it and a second instance would not see them. That is why this hands out
    /// the same object until <see cref="Invalidate"/> is called.
    ///
    /// <see cref="Invalidate"/> is what a wipe needs. Deleting the index directory under a live
    /// engine leaves an object answering over files that no longer exist, so the owner drops the
    /// instance first and the next caller gets a fresh one over the rebuilt directory.
    ///
    /// Thread-safe. Callers may be the UI thread, a background build, and several concurrent
    /// searches at once.
    /// </summary>
    public sealed class SeforimDbFtsEngine : IDisposable
    {
        private readonly object _lock = new object();
        private readonly string _indexPath;
        private readonly string _seforimDbPath;
        private readonly string _bookOrder;
        private readonly IReadOnlyList<SeforimDbAdditionalLibrary> _libraries;

        private readonly bool _readOnly;
        private readonly bool _otzariaFormat;
        private readonly string? _otzariaExtrasFolder;

        private FtsSeforimIndex? _index;
        private bool _disposed;

        /// <summary>The name this app gives the index folder's update lock, shown to another program
        /// (another copy of the app, Otzaria) that finds the folder being updated.</summary>
        public const string UpdateOwner = "Kitvei HaKodesh";

        /// <param name="indexPath">The index directory.</param>
        /// <param name="seforimDbPath">The library the index is built from.</param>
        /// <param name="bookOrder">The order the index stores its books in
        /// (<see cref="SeforimDbFtsBookOrder"/>); null = catalog order.</param>
        /// <param name="additionalLibraries">The extra libraries the index covers after the main one
        /// (<see cref="SeforimDbFtsLibrarySet.Current"/>), ascending by slot; null or empty = the
        /// main library alone, exactly as before extra libraries existed.</param>
        /// <param name="readOnly">The index is not this app's (an index handed to it to use as built):
        /// opened read-only, never built into or reset.</param>
        /// <param name="otzariaFormat">The index is Otzaria's (<see cref="OtzariaSharedIndex"/>): built and updated
        /// by Otzaria's feed, searched read-only here through the same code as this app's own index; its corpus is
        /// the library as that feed lays it out (<see cref="SeforimDbFtsCorpus"/> otzariaLayout).</param>
        /// <param name="otzariaExtrasFolder">With <paramref name="otzariaFormat"/> and extra libraries: their own index
        /// (<see cref="OtzariaExtrasIndex"/>), attached to Otzaria's as a peer: one search over both.</param>
        public SeforimDbFtsEngine(string indexPath, string seforimDbPath, string? bookOrder = null,
                                  IReadOnlyList<SeforimDbAdditionalLibrary>? additionalLibraries = null,
                                  bool readOnly = false, bool otzariaFormat = false, string? otzariaExtrasFolder = null)
        {
            _otzariaExtrasFolder = otzariaFormat ? otzariaExtrasFolder : null;
            if (string.IsNullOrWhiteSpace(indexPath))
                throw new ArgumentException("indexPath is required", nameof(indexPath));
            if (string.IsNullOrWhiteSpace(seforimDbPath))
                throw new ArgumentException("seforimDbPath is required", nameof(seforimDbPath));

            _indexPath = indexPath;
            _seforimDbPath = seforimDbPath;
            _bookOrder = SeforimDbFtsBookOrder.Normalize(bookOrder);
            _libraries = additionalLibraries ?? Array.Empty<SeforimDbAdditionalLibrary>();
            _readOnly = readOnly || otzariaFormat;
            _otzariaFormat = otzariaFormat;
        }

        public string BookOrder => _bookOrder;

        /// <summary>The index is not this app's: read-only, never built into or reset.</summary>
        public bool IsReadOnly => _readOnly;

        /// <summary>Raised when a search found that another handle or program committed to the
        /// index (a build, a reset), with that commit's record (whether it is a finished build, and
        /// the library fingerprint <see cref="SeforimDbFtsIndexer"/> stamps). Called on the searching
        /// thread, outside every lock.</summary>
        internal event Action<FtsLib.Index.CommitRecord>? CommittedElsewhere;

        /// <summary>Whether the index holds any line as the engine sees it now (a commit):
        /// "searchable". An index just emptied for a rebuild holds none.</summary>
        public bool HasSearchableLines() => Index.HasLines();

        /// <summary>The extra libraries this engine's corpus covers (empty = the main library alone).</summary>
        public IReadOnlyList<SeforimDbAdditionalLibrary> AdditionalLibraries => _libraries;

        public string IndexPath => _indexPath;

        /// <summary>
        /// The engine, opened on first use.
        ///
        /// Internal: this is the seam between Core and FtsLib, and it stays on Core's side of it.
        /// A host that could reach the engine would be back to passing it around, which is the
        /// coupling this type exists to remove.
        /// </summary>
        internal FtsSeforimIndex Index
        {
            get
            {
                lock (_lock)
                {
                    if (_disposed) throw new ObjectDisposedException(nameof(SeforimDbFtsEngine));
                    // Core supplies the corpus; the engine opens no database of its own. The
                    // factory (not an instance) is what IFtsCorpus requires: a search returns a
                    // LAZY sequence that must outlive this call, and concurrent searches cannot
                    // share one connection — so the engine opens one per operation and disposes it.
                    if (_index == null)
                    {
                        _index = new FtsSeforimIndex(_indexPath, () => OpenCorpus(), _readOnly, UpdateOwner) 
                        {
                            ExternalFormat = _otzariaFormat,
                            PeerFolders = ExtrasAttached ? new[] { _otzariaExtrasFolder! } : null,
                        };
                        var opened = _index;
                        opened.CommittedElsewhere += record =>
                        {
                            // another build: its book positions, read again
                            lock (_lock) { if (ReferenceEquals(_index, opened)) { _bookPositions = null; _bookPositionsGeneration++; } }
                            CommittedElsewhere?.Invoke(record);
                        };
                    }
                    return _index;
                }
            }
        }

        /// <summary>The extra libraries' own index is attached to Otzaria's: it held a finished build when this
        /// engine opened. Decided once per open engine (the build drops the engine before and after,
        /// <see cref="OtzariaSharedIndex"/>), so a search opens that index once, not for every corpus.</summary>
        private bool ExtrasAttached
        {
            get
            {
                lock (_lock)
                    return _extrasAttached ??= _otzariaExtrasFolder != null && _libraries.Count > 0 && OtzariaExtrasIndex.IsBuilt(_otzariaExtrasFolder);
            }
        }
        private bool? _extrasAttached;

        /// <summary>
        /// A fresh corpus over the same library the index reads — for Core-side reads the
        /// engine's own API does not carry (snippet descriptors need neighbour line IDS, not
        /// just their text). One per operation; the caller disposes it.
        /// </summary>
        internal ISeforimDbFtsSearchCorpus OpenCorpus() => _otzariaFormat
            ? ExtrasAttached
                ? new SeforimDbFtsCompositeCorpus(_seforimDbPath, SeforimDbFtsBookOrder.Catalog, _libraries, otzariaLayout: true)
                : new SeforimDbFtsCorpus(_seforimDbPath, otzariaLayout: true)
            : SeforimDbFtsLibrarySet.OpenCorpus(_seforimDbPath, _bookOrder, _libraries);

        /// <summary>
        /// Whether an engine is currently open. False before the first use and after a
        /// <see cref="Invalidate"/>; asking does not open one.
        /// </summary>
        public bool IsOpen { get { lock (_lock) return _index != null; } }

        /// <summary>
        /// A fragment contained in more dictionary terms than this is too common for the
        /// index to be the cheap answer: the caller reads the book instead.
        /// </summary>
        public const int MaxTermsPerSubstringFragment = 4000;

        // Each book's block of index positions. The build stores them in the index (the block
        // table, written from the order it streams the lines in), so they are one small table
        // read in milliseconds. An index built before that has none: they are worked out once -
        // a pass over the whole line table and the notes table, seconds - and stored into it.
        // Kept in memory per engine; dropped with it (an idle release, a wipe) and read back.
        private Dictionary<long, (long First, long Count)>? _bookPositions;
        private int _bookPositionsGeneration;   // bumped when they are dropped: a read begun before stores nothing
        private readonly object _bookPositionsLock = new object();

        /// <summary>
        /// Each book's block of index positions: from memory, else as stored in the index, else
        /// worked out and stored. Its own lock, not the engine's: the slow path (an index from
        /// before the block table, once) must not hold up a search that does not need them.
        /// </summary>
        internal Dictionary<long, (long First, long Count)> BookPositions()
        {
            lock (_lock) { if (_bookPositions != null) return _bookPositions; }
            lock (_bookPositionsLock)
            {
                int generation;
                lock (_lock) { if (_bookPositions != null) return _bookPositions; generation = _bookPositionsGeneration; }
                var index = Index;
                var positions = index.ReadBlockPositions();
                if (positions == null)
                {
                    using var corpus = OpenCorpus();
                    var blocks = corpus.BlocksInResultOrder();
                    positions = corpus.BookPositionRanges();
                    // Best effort: a failure only means the next engine works them out again.
                    try { index.StoreBlockPositions(blocks); }
                    catch (Microsoft.Data.Sqlite.SqliteException) { }
                    catch (System.IO.IOException) { }
                }
                lock (_lock)
                {
                    if (generation != _bookPositionsGeneration) return positions;   // dropped meanwhile: not kept
                    _bookPositions ??= positions;
                    return _bookPositions;
                }
            }
        }

        /// <summary>
        /// Gets the book positions into memory ahead of the first search that needs them (the
        /// in-book and commentary searches, a resumed result stream) - and, for an index built
        /// before the block table, works them out and stores them. On Otzaria's index, whose books are asked by
        /// id, only the books' scope keys (a filtered search needs them). Safe from any thread.
        /// </summary>
        public void Warm()
        {
            if (_otzariaFormat) Index.WarmBlockKeys();
            else BookPositions();
        }

        /// <summary>The identity of the index as a search now would read it (<see cref="FtsLib.FtsSnapshot.Stamp"/>);
        /// null when there is none.</summary>
        public string? CurrentStamp() => Index.CurrentStamp();

        /// <summary>
        /// The lines inside the given (book, first lineIndex, last lineIndex) ranges whose
        /// text may hold <paramref name="query"/> as a substring (a superset — the caller
        /// confirms on the text): as (book, lineIndex, line id), in range order then reading
        /// order. Null when the index cannot answer exactly (still building, a fragment
        /// too common, or a requested book the index does not hold, or more than <paramref name="maxHits"/>
        /// lines inside the books' spans): the caller reads the lines itself.
        /// </summary>
        public List<(int BookId, int LineIndex, long LineId)>? SubstringCandidates(
            string query, IReadOnlyList<(int BookId, int FirstLineIndex, int LastLineIndex)> lineRanges, CancellationToken ct = default,
            long maxHits = long.MaxValue)
        {
            if (_otzariaFormat) return OtzariaSubstringCandidates(query, lineRanges, ct, maxHits);
            var books = BookPositions();
            // One index query per BOOK, over the span of that book's ranges, and the rows
            // filtered back to the exact ranges afterwards. Each FTS5 MATCH execution costs
            // ~2 ms of planning however small its rowid range, and a commentary panel on a
            // large section asked with tens of thousands of one-line ranges (42 s measured);
            // per book the same set is a few hundred queries.
            var spans = new Dictionary<int, (long First, long Last)>();
            var wanted = new Dictionary<int, List<(long First, long Last)>>();
            foreach (var (bookId, firstLine, lastLine) in lineRanges)
            {
                // A book the index does not hold (an extra library added after the index was built, an index
                // still catching up) is NOT "no matches": the caller must read its lines itself.
                if (!books.TryGetValue(bookId, out var book)) return null;
                if (book.Count == 0) continue;
                long from = Math.Max(0, firstLine), to = Math.Min(book.Count - 1, lastLine);
                if (to < from) continue;
                long first = book.First + from, last = book.First + to;
                if (spans.TryGetValue(bookId, out var span))
                    spans[bookId] = (Math.Min(span.First, first), Math.Max(span.Last, last));
                else
                {
                    spans[bookId] = (first, last);
                    wanted[bookId] = new List<(long, long)>();
                }
                wanted[bookId].Add((first, last));
            }
            if (spans.Count == 0) return new List<(int, int, long)>();
            var ranges = new List<(long First, long Last)>(spans.Count);
            var owners = new List<(int BookId, long First, List<(long First, long Last)> Wanted)>(spans.Count);
            foreach (var (bookId, span) in spans)
            {
                ranges.Add(span);
                var list = wanted[bookId];
                list.Sort((a, b) => a.First.CompareTo(b.First));
                owners.Add((bookId, books[bookId].First, list));
            }
            var found = Index.FindSubstringCandidates(query, ranges, MaxTermsPerSubstringFragment, ct, maxHits);
            if (found == null) return null;
            var result = new List<(int, int, long)>(found.Count);
            foreach (var (range, position, lineId) in found)
            {
                var owner = owners[range];
                if (!InsideAny(owner.Wanted, position)) continue;
                result.Add((owner.BookId, (int)(position - owner.First), lineId));
            }
            return result;
        }

        /// <summary>
        /// <see cref="SubstringCandidates"/> on Otzaria's index: where its books lie is Otzaria's own order, so the
        /// index is asked by book, and each found line's place in its book is read from the database by line id.
        /// Null also while the index was built from another state of the database (Otzaria's update still to come),
        /// for an extra library's book not indexed, and when more lines are found than asked about (reading those
        /// is less work).
        /// </summary>
        private List<(int BookId, int LineIndex, long LineId)>? OtzariaSubstringCandidates(
            string query, IReadOnlyList<(int BookId, int FirstLineIndex, int LastLineIndex)> lineRanges, CancellationToken ct, long maxHits)
        {
            var wanted = new Dictionary<long, List<(long First, long Last)>>();
            var bookOrder = new Dictionary<long, int>();
            long wantedLines = 0;
            foreach (var (bookId, firstLine, lastLine) in lineRanges)
            {
                if (bookId >= SeforimDb.SeforimDbLibraryId.SmallIdBand && !ExtrasAttached) return null;
                long first = Math.Max(0, firstLine), last = lastLine;
                if (last < first) continue;
                if (!wanted.TryGetValue(bookId, out var list))
                {
                    wanted[bookId] = list = new List<(long, long)>();
                    bookOrder[bookId] = bookOrder.Count;
                }
                list.Add((first, last));
                wantedLines += last - first + 1;
            }
            if (wanted.Count == 0) return new List<(int, int, long)>();
            var index = Index;
            if (DatabaseOf(index.CommittedPayload()) != KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaSeforimSource.Fingerprint(_seforimDbPath))
                return null;
            var found = index.FindSubstringCandidatesInBooks(query, wanted.Keys, MaxTermsPerSubstringFragment, ct, Math.Min(maxHits, wantedLines));
            if (found == null) return null;
            foreach (var list in wanted.Values) list.Sort((a, b) => a.First.CompareTo(b.First));
            var result = new List<(int BookId, int LineIndex, long LineId)>(found.Count);
            if (found.Count == 0) return result;
            ct.ThrowIfCancellationRequested();
            using (var corpus = OpenCorpus())
                foreach (var entry in corpus.FetchPlacements(found.ConvertAll(hit => hit.LineId)))
                    if (wanted.TryGetValue(entry.Value.BookId, out var ranges) && InsideAny(ranges, entry.Value.LineIndex))
                        result.Add(((int)entry.Value.BookId, (int)entry.Value.LineIndex, entry.Key));
            result.Sort((a, b) => a.BookId != b.BookId ? bookOrder[a.BookId].CompareTo(bookOrder[b.BookId])
                                : a.LineIndex != b.LineIndex ? a.LineIndex.CompareTo(b.LineIndex) : a.LineId.CompareTo(b.LineId));
            return result;
        }

        /// <summary>The database state Otzaria's index covers, as its builder stamps it into the payload once every
        /// book is written (<c>OtzariaIndexBuilder</c>: <c>{"lines":N,"db":"..."}</c>); null when it has none.</summary>
        private static string? DatabaseOf(string? payload)
        {
            if (string.IsNullOrEmpty(payload)) return null;
            try
            {
                using var json = System.Text.Json.JsonDocument.Parse(payload);
                return json.RootElement.ValueKind == System.Text.Json.JsonValueKind.Object
                    && json.RootElement.TryGetProperty("db", out var db) && db.ValueKind == System.Text.Json.JsonValueKind.String ? db.GetString() : null;
            }
            catch (System.Text.Json.JsonException) { return null; }
        }

        /// <summary>Whether <paramref name="position"/> falls inside one of the sorted,
        /// non-overlapping-or-not ranges (binary search on the starts, then a short walk back
        /// for a range that started earlier but reaches this far).</summary>
        private static bool InsideAny(List<(long First, long Last)> sorted, long position)
        {
            int lo = 0, hi = sorted.Count - 1, at = -1;
            while (lo <= hi)
            {
                int mid = (lo + hi) >> 1;
                if (sorted[mid].First <= position) { at = mid; lo = mid + 1; } else hi = mid - 1;
            }
            for (int i = at; i >= 0; i--)
            {
                if (sorted[i].Last >= position) return true;
                // Ranges come from runs of consecutive lines; a run that started earlier and
                // ends before this position cannot reach it, and the same holds for all before
                // it once their extents are below the one just checked. One step back covers
                // an overlap from a duplicated range; stop after a few to stay O(log n).
                if (at - i >= 4) break;
            }
            return false;
        }

        /// <summary>
        /// Where an interrupted build left off, read from the index's own progress file.
        ///
        /// <paramref name="totalLines"/> is the corpus size cached by the previous session, so
        /// resuming never rescans the library just to size a progress bar; it is 0 when nothing
        /// has been built yet.
        /// </summary>
        public void GetResumeState(out long lineId, out long totalLines, out long resumeOffset)
            => Index.GetResumeState(out lineId, out totalLines, out resumeOffset);

        /// <summary>
        /// Clears the resume watermark. Called once a build has completed, so the next launch
        /// does not try to resume past the end of a finished index.
        /// </summary>
        public void DeleteBuildProgressFile() => Index.DeleteBuildProgressFile();

        /// <summary>
        /// Whether a build is running against this index directory — in THIS process or any
        /// other.
        ///
        /// Asks the lock every builder actually takes, which is the only answer that holds
        /// across processes. A host that tracks its own builds knows nothing about the other
        /// leg's, and a host that keeps a named mutex only learns about hosts that agreed to
        /// use the same mutex — the hosted app had one the service never took, so a service
        /// build looked like no build at all.
        ///
        /// ADVISORY. The lock can change hands the instant after this returns, so use it to
        /// decide what to SHOW — a progress bar for someone else's build — never whether it is
        /// safe to start one. For that, start it and let the lock refuse.
        /// </summary>
        public bool IsBuildInProgress() => IsBuildInProgress(_indexPath);

        /// <summary>
        /// As <see cref="IsBuildInProgress()"/>, for an index directory with no engine open.
        ///
        /// Static because asking must never CONSTRUCT one: opening an engine runs crash
        /// recovery and self-heals sidecars, which is a great deal of work for a caller that
        /// only wants to decide whether to show a progress bar.
        /// </summary>
        public static bool IsBuildInProgress(string indexPath) =>
            FtsSeforimIndex.IsBuildInProgress(indexPath);

        /// <summary>
        /// Drops the open engine so the next caller opens a fresh one.
        ///
        /// Call this BEFORE emptying the index (a reset): the next caller then opens the index
        /// as the reset left it, instead of answering from the old snapshot.
        /// </summary>
        /// <param name="close">Also close the dropped engine's files now (and its shared open lock,
        /// so this app's own reset wipes the folder instead of replacing the index in place). Only
        /// once nothing searches through it any more; otherwise they close when it is collected.</param>
        public void Invalidate(bool close = false)
        {
            FtsSeforimIndex? dropped;
            lock (_lock) { dropped = _index; _index = null; _extrasAttached = null; _bookPositions = null; _bookPositionsGeneration++; }
            if (close) dropped?.Dispose();
        }

        /// <summary>Closes the engine's files. Only once nothing searches through it any more.</summary>
        public void Dispose()
        {
            FtsSeforimIndex? index;
            lock (_lock)
            {
                index = _index;
                _index = null;
                _disposed = true;
            }
            index?.Dispose();
        }
    }
}
