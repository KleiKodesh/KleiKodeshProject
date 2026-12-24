using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using FtsLib;
using FtsLib.SeforimDb;
using FtsLib.Snippets;
using FtsLib.Index;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// SEARCHES the full-text index and turns the engine's raw matches into finished
    /// <see cref="FtsHit"/>s — snippet windows located once, filtered, short ones flagged.
    /// Feeding the index
    /// is <see cref="SeforimDbFtsIndexer"/>'s job; the match/rank/snippet ALGORITHMS are
    /// FtsLib's, and this class only decides what to do with their output.
    ///
    /// RESULTS ARE NEVER CAPPED. There is deliberately no cap parameter on this class; if a
    /// transport ever needs to stop early, it stops consuming batches — the sequence is lazy,
    /// so unconsumed batches cost nothing.
    ///
    /// The shape is batches, not hits, because the pipeline overlaps two different resources:
    /// content FETCH streams from one SQLite reader (sequential I/O), while SNIPPETING — the
    /// dominant CPU cost — runs per-batch across all cores. Handing finished batches onward is
    /// also what lets a streaming transport write one frame per batch with backpressure: it
    /// simply does not pull the next batch until the previous frame is written.
    /// </summary>
    public sealed class SeforimDbFtsSearcher
    {
        // ── Batch plan ─────────────────────────────────────────────────────────────
        // ONE plan for the whole pipeline: the engine fetches content in batches of exactly
        // the size the searcher snippets, so a batch is fetched, snippeted and
        // handed on as one unit. Small batches first — the first screen is on the wire
        // after one fetch of 256 lines — then larger ones, because a broad query has
        // hundreds of thousands of batches to go and every batch pays fixed costs (a
        // SQLite round-trip, a Parallel.For spin-up, a frame write on the transport).

        /// <summary>Batch size for the first <see cref="FirstBatchCount"/> batches. Large
        /// enough to keep every core busy, small enough that the first results reach the
        /// caller almost immediately.</summary>
        public const int FirstBatchSize = 256;

        /// <summary>How many batches stay at <see cref="FirstBatchSize"/> before growing —
        /// a few screens' worth, so paging through early results feels the same.</summary>
        public const int FirstBatchCount = 16;

        /// <summary>After the first batches the size doubles per batch up to this.</summary>
        public const int GrownBatchSize = 2048;

        /// <summary>A batch goes out once its first hit waited this long, full or not: a query whose hits are sparse shows the
        /// first ones while the index walk goes on (the walk runs on its own thread, feeding the batches through a channel).</summary>
        public const int FlushAfterMs = 150;

        /// <summary>Hard ceiling on any batch the plan can ask for — what the content fetch
        /// and the snippet arrays are sized against.</summary>
        public const int MaxBatchSize = 4096;

        /// <summary>The planned size of batch number <paramref name="batchIndex"/> (0-based).
        /// Shared by the engine's content fetch and this class's snippeting, so both cut the
        /// stream at the same places.</summary>
        public static int BatchSizeAt(int batchIndex)
        {
            if (batchIndex < FirstBatchCount) return FirstBatchSize;
            int size = FirstBatchSize;
            for (int i = FirstBatchCount; i <= batchIndex && size < GrownBatchSize; i++) size *= 2;
            return Math.Min(size, MaxBatchSize);
        }

        /// <summary>
        /// Words of context a snippet shows per side when the caller does not say. The engine's
        /// default, surfaced here so a host can offer it without referencing the engine.
        /// </summary>
        public const int DefaultContextWords = FtsSeforimIndex.DefaultContextWords;

        /// <summary>
        /// How many leading hits of a search get their snippet texts sent along
        /// (<see cref="SeforimDbFtsHitBatch.SnippetTexts"/>, then <see cref="FtsStreamChunk.SnippetTexts"/>
        /// / <see cref="FtsSearchResult.SnippetTexts"/>) so the first screen renders without a
        /// round-trip. About a screenful or two; the rest is fetched on demand by the page for
        /// the rows it renders. A matched line's text is the content the batch already fetched;
        /// only the short ones' neighbour context is read, in one statement per batch.
        /// </summary>
        public const int SeedSnippetTextHitCount = 100;

        /// <summary>
        /// Runs a search and yields each finished batch of hits, in engine order, until the
        /// results run out or <paramref name="cancellationToken"/> stops them.
        ///
        /// Query expansion is the caller's step (see SeforimDbFtsRelatedFormExpander) — by the
        /// time a query reaches here it is final.
        /// </summary>
        /// <param name="engine">Core's engine handle. One instance serves searches and the
        /// background build concurrently — see <see cref="SeforimDbFtsEngine"/>, which owns it
        /// so a host never has to reference the engine library.</param>
        /// <param name="maxWordDistance">Hits whose tightest window is looser than this are
        /// dropped — the "how close must my words be" search setting.</param>
        /// <param name="requireOrdered">Only match windows where the query words appear in
        /// query order.</param>
        /// <param name="contextWords">Words of context requested per side of the match.</param>
        /// <param name="afterPosition">Resume: only lines after this index position
        /// (<see cref="SeforimDbFtsEngine.PositionOfLine"/>); 0 = from the start. A resumed
        /// search seeds no snippet texts — the caller already shows its first screen.</param>
        /// <param name="matchMode">What each hit's snippet holds: the best window (default) or
        /// the whole line with every full occurrence marked (SnippetMatchMode.AllMatches; which
        /// hits pass does not change).</param>
        /// <param name="skipPositions">Index positions the caller already holds: skipped before
        /// any fetch, check or snippet (a search widened from one whose results it keeps).</param>
        /// <param name="scope">The book selection to look in, run inside the index
        /// (<see cref="SeforimDbFtsSelectionScope"/>). Null = the whole library.</param>
        public IEnumerable<SeforimDbFtsHitBatch> SearchInBatches(
            SeforimDbFtsEngine engine,
            string query,
            int maxWordDistance,
            bool requireOrdered,
            int contextWords,
            FtsTermTable terms,
            CancellationToken cancellationToken = default,
            Action<string>? onStage = null,
            long afterPosition = 0,
            SeforimDbFtsUnreadableRows? unreadable = null,
            SnippetMatchMode matchMode = SnippetMatchMode.BestWindow,
            IReadOnlySet<int>? hiddenBookIds = null,
            FtsScope? scope = null,
            FtsPositionSet? skipPositions = null)
        {
            if (hiddenBookIds is { Count: 0 }) hiddenBookIds = null;
            if (engine == null) throw new ArgumentNullException(nameof(engine));
            if (terms == null) throw new ArgumentNullException(nameof(terms));
            var index = engine.Index;
            if (string.IsNullOrWhiteSpace(query)) yield break;
            // An index with positions (Otzaria's): the engine's hits are verified already; their windows come
            // from the positions, for the rows shown only (the first screen here, the rest by EvaluateLines).
            // All-matches marks every occurrence of the whole line: located on the text, as without positions.
            bool positions = index.HasPositions;

            // Only stage CHANGES are reported: the label follows the stream back to
            // fetch/snippets/enrich per batch without re-sending a stage twice in a row.
            string? last = null;
            Action<string>? stage = onStage == null ? null : s => { if (s != last) { last = s; onStage(s); } };

            int batchIndex = 0;
            int seedLeft = afterPosition > 0 ? 0 : SeedSnippetTextHitCount;
            var batch = new List<SearchResult>(FirstBatchSize);

            // The verification fetch reads the matched lines' text only (withPlacement: false):
            // the book id is read afterwards, for the hits that pass, over this one corpus kept
            // for the whole search (opened on first need).
            ISeforimDbFtsSearchCorpus? corpus = null;
            ISeforimDbFtsSearchCorpus Corpus() => corpus ??= engine.OpenCorpus();
            // Undecodable rows are skipped as empty and counted, never abort the search (issue
            // #13). The scope is entered around each pull only, never across a yield.
            unreadable ??= new SeforimDbFtsUnreadableRows();
            // The index walk runs on its own thread and hands each hit over a channel, so a batch can go out on time
            // (FlushAfterMs) while the walk is still looking for the next hit. The walk's stage reports ride the same
            // channel and are raised here, on the enumerating thread, in order - as before.
            var channel = System.Threading.Channels.Channel.CreateBounded<(SearchResult? Hit, string? Stage)>(
                new System.Threading.Channels.BoundedChannelOptions(MaxBatchSize) { SingleReader = true, SingleWriter = true });
            using var walkStop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            Task walk = Task.Run(() =>
            {
                IEnumerator<SearchResult>? hits = null;
                try
                {
                    void Put((SearchResult?, string?) item) => channel.Writer.WriteAsync(item, walkStop.Token).AsTask().GetAwaiter().GetResult();
                    Action<string>? walkStage = stage == null ? null : s => Put((null, s));
                    using (unreadable.Enter())
                        hits = index.Search(query, cap: 0, ct: walkStop.Token,
                                            onStage: walkStage, batchSizeAt: BatchSizeAt, withPlacement: false,
                                            afterPosition: afterPosition, scope: scope, skipPositions: skipPositions,
                                            maxWordDistance: maxWordDistance, requireOrdered: requireOrdered).GetEnumerator();
                    while (true)
                    {
                        bool more;
                        using (unreadable.Enter()) more = hits.MoveNext();
                        if (!more) break;
                        Put((hits.Current, null));
                    }
                    channel.Writer.TryComplete();
                }
                catch (Exception exception)
                {
                    channel.Writer.TryComplete(exception);
                }
                finally
                {
                    hits?.Dispose();
                }
            });
            var batchAge = new System.Diagnostics.Stopwatch();
            try
            {
                var reader = channel.Reader;
                while (true)
                {
                    bool flush = false;
                    if (reader.TryRead(out (SearchResult? Hit, string? Stage) item))
                    {
                        if (item.Stage != null) { stage?.Invoke(item.Stage); continue; }
                        if (batch.Count == 0) batchAge.Restart();
                        batch.Add(item.Hit!);
                        flush = batch.Count >= BatchSizeAt(batchIndex);
                    }
                    else
                    {
                        // nothing ready: wait for the next hit, but no longer than the waiting batch may wait
                        int wait = batch.Count == 0 ? Timeout.Infinite : (int)Math.Max(0, FlushAfterMs - batchAge.ElapsedMilliseconds);
                        Task<bool> ready = reader.WaitToReadAsync(cancellationToken).AsTask();
                        // WaitAny: a cancel throws OperationCanceledException and a failed walk does not throw here;
                        // GetResult then raises the walk's own exception unwrapped
                        if (wait != 0 && Task.WaitAny(new Task[] { ready }, wait, cancellationToken) == 0)
                        {
                            if (!ready.GetAwaiter().GetResult()) break;   // the walk ended
                            continue;
                        }
                        flush = batch.Count > 0;     // the batch waited long enough
                        if (!flush) continue;
                    }
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!flush) continue;

                    SeforimDbFtsHitBatch built;
                    using (unreadable.Enter())
                        built = positions
                            ? BuildPositionsBatch(index, Corpus, query, batch, requireOrdered, contextWords, maxWordDistance, terms, seedLeft, cancellationToken, stage, matchMode, hiddenBookIds)
                            : BuildBatch(index, Corpus, batch, requireOrdered, contextWords, maxWordDistance, terms, seedLeft, cancellationToken, stage, matchMode, hiddenBookIds);
                    built.UnreadableLineIds = unreadable.TakeNew();
                    batch.Clear();
                    batchIndex++;
                    seedLeft = Math.Max(0, seedLeft - built.Hits.Count);
                    if (built.Hits.Count > 0 || built.UnreadableLineIds.Count > 0) yield return built;
                    stage?.Invoke("fetch");   // engine only reports its first fetch
                }
                // the walk's error, if it failed (rethrown as it was)
                walk.GetAwaiter().GetResult();

                {
                    SeforimDbFtsHitBatch built;
                    using (unreadable.Enter())
                        built = batch.Count > 0
                            ? positions
                                ? BuildPositionsBatch(index, Corpus, query, batch, requireOrdered, contextWords, maxWordDistance, terms, seedLeft, cancellationToken, stage, matchMode, hiddenBookIds)
                                : BuildBatch(index, Corpus, batch, requireOrdered, contextWords, maxWordDistance, terms, seedLeft, cancellationToken, stage, matchMode, hiddenBookIds)
                            : new SeforimDbFtsHitBatch(new List<FtsHit>(), new List<FtsSnippetText>());
                    built.UnreadableLineIds = unreadable.TakeNew();
                    if (built.Hits.Count > 0 || built.UnreadableLineIds.Count > 0) yield return built;
                }
            }
            finally
            {
                // a consumer that stops early (cancelled, client gone) stops the walk and waits for it to let go of the index
                walkStop.Cancel();
                try { walk.Wait(); } catch (AggregateException) { /* its error was raised above, or it was stopped here */ }
                corpus?.Dispose();
            }
        }

        /// <summary>
        /// The given lines' hits as a search with these settings would build them - no index walk.
        /// For held results whose snippets were located under other settings (context size, word
        /// distance): a line that no longer passes is absent. Snippet texts are not seeded.
        /// </summary>
        public List<FtsHit> EvaluateLines(
            SeforimDbFtsEngine engine, string query, IReadOnlyList<long> lineIds,
            int maxWordDistance, bool requireOrdered, int contextWords, FtsTermTable terms,
            CancellationToken cancellationToken = default, IReadOnlyList<long>? positions = null, bool relevanceOnly = false)
        {
            if (relevanceOnly) return RelevanceInputs(engine.Index, query, lineIds, positions, maxWordDistance, requireOrdered, contextWords, terms, cancellationToken);
            if (engine.Index.HasPositions)
                return WindowsFromPositions(engine.Index, query, lineIds, positions, maxWordDistance, requireOrdered, contextWords, terms, out _, cancellationToken);
            var results = new List<SearchResult>(engine.Index.EvaluateLines(query, lineIds, cancellationToken));
            if (results.Count == 0) return new List<FtsHit>();
            ISeforimDbFtsSearchCorpus? corpus = null;
            try
            {
                return BuildBatch(engine.Index, () => corpus ??= engine.OpenCorpus(), results, requireOrdered, contextWords,
                                  maxWordDistance, terms, 0, cancellationToken).Hits;
            }
            finally { corpus?.Dispose(); }
        }

        /// <summary>
        /// One batch, engine matches → finished hits: snippet windows located across all cores
        /// (thread-safe — the engine's window locator is per-thread), order preserved, the
        /// word-distance filter applied. The located window IS the hit's snippet descriptor,
        /// kept for every hit — nothing is located twice. The engine match carries the line's
        /// text only (all the locate reads); the book id is read after the locate, in one query
        /// for the hits that PASSED, so a line the filters drop costs no read.
        /// The first <paramref name="seedSnippetTextHitCount"/> passing hits also get their
        /// snippet texts attached (<see cref="SeedSnippetTexts"/>).
        /// </summary>
        private static SeforimDbFtsHitBatch BuildBatch(
            FtsSeforimIndex index,
            Func<ISeforimDbFtsSearchCorpus> corpus,
            IReadOnlyList<SearchResult> results,
            bool requireOrdered,
            int contextWords,
            int maxWordDistance,
            FtsTermTable terms,
            int seedSnippetTextHitCount,
            CancellationToken cancellationToken,
            Action<string>? onStage = null,
            SnippetMatchMode matchMode = SnippetMatchMode.BestWindow,
            IReadOnlySet<int>? hiddenBookIds = null)
        {
            onStage?.Invoke("snippets");   // before Parallel.For: never call onStage from a worker
            var built = new FtsHit?[results.Count];

            Parallel.For(0, results.Count, new ParallelOptions { CancellationToken = cancellationToken }, i =>
            {
                if (TryBuildHit(index, results[i], requireOrdered, contextWords, maxWordDistance, terms, out FtsHit? hit, matchMode))
                    built[i] = hit;
            });

            onStage?.Invoke("enrich");
            FetchPassingBookIds(corpus, results, built);
            // The hidden shelf (SeforimDbHiddenShelf.cs): a hit in one of its books, or in the
            // notes of one, is dropped here, before anything is counted, seeded or sent.
            if (hiddenBookIds != null)
                for (int i = 0; i < built.Length; i++)
                    if (built[i] is { } h && hiddenBookIds.Contains((int)h.SourceBookId)) built[i] = null;

            var passing = new List<FtsHit>(results.Count);
            var seeded = new List<int>();   // indexes into results of the hits to seed
            for (int i = 0; i < built.Length; i++)
            {
                if (built[i] is not { } hit) continue;
                passing.Add(hit);
                if (passing.Count <= seedSnippetTextHitCount) seeded.Add(i);
            }
            var snippetTexts = seeded.Count == 0
                ? new List<FtsSnippetText>()
                : SeedSnippetTexts(corpus, results, built, seeded);
            return new SeforimDbFtsHitBatch(passing, snippetTexts);
        }

        /// <summary>
        /// One batch on an index with positions: the engine decided every hit (distance, order, phrases) and gave
        /// its book, so nothing is read to verify it. Each hit goes out flagged <see cref="FtsHit.SnippetFlagPending"/>:
        /// its window is computed from its positions when its row is shown (<see cref="EvaluateLines"/> with its
        /// index position). Only the first <paramref name="seedSnippetTextHitCount"/> hits - the first screen - get
        /// their windows and texts now. All matches: the lines are read and located on the text
        /// (<see cref="BuildBatch"/>), every hit.
        /// </summary>
        private static SeforimDbFtsHitBatch BuildPositionsBatch(
            FtsSeforimIndex index, Func<ISeforimDbFtsSearchCorpus> corpus, string query, IReadOnlyList<SearchResult> results,
            bool requireOrdered, int contextWords, int maxWordDistance, FtsTermTable terms, int seedSnippetTextHitCount,
            CancellationToken cancellationToken, Action<string>? onStage, SnippetMatchMode matchMode, IReadOnlySet<int>? hiddenBookIds)
        {
            if (matchMode == SnippetMatchMode.AllMatches)
            {
                var ids = new List<long>(results.Count);
                foreach (var r in results) ids.Add(r.LineId);
                var withText = new List<SearchResult>(index.EvaluateLines(query, ids, cancellationToken));
                return BuildBatch(index, corpus, withText, requireOrdered, contextWords, maxWordDistance, terms, seedSnippetTextHitCount,
                                  cancellationToken, onStage, matchMode, hiddenBookIds);
            }
            var passing = new List<FtsHit>(results.Count);
            foreach (var r in results)
            {
                var hit = new FtsHit
                {
                    LineId = r.LineId, BookId = r.Placement.BookId, IndexPosition = r.IndexPosition,
                    SnippetFlags = FtsHit.SnippetFlagPending | FtsHit.SnippetFlagPositions,
                };
                if (hiddenBookIds != null && hiddenBookIds.Contains((int)hit.SourceBookId)) continue;
                passing.Add(hit);
            }
            var snippetTexts = new List<FtsSnippetText>();
            int seed = Math.Min(seedSnippetTextHitCount, passing.Count);
            if (seed > 0)
            {
                onStage?.Invoke("snippets");
                var seeded = passing.GetRange(0, seed);
                var located = WindowsFromPositions(index, query, seeded.ConvertAll(h => h.LineId), seeded.ConvertAll(h => h.IndexPosition),
                    maxWordDistance, requireOrdered, contextWords, terms, out var texts, cancellationToken);
                var byLine = new Dictionary<long, FtsHit>(located.Count);
                foreach (var h in located) byLine[h.LineId] = h;
                List<long>? shortIds = null;
                foreach (var hit in seeded)
                {
                    if (!byLine.TryGetValue(hit.LineId, out var w)) continue;
                    hit.SnippetStart = w.SnippetStart;
                    hit.SnippetEnd = w.SnippetEnd;
                    hit.SnippetMarks = w.SnippetMarks;
                    hit.SnippetFlags = w.SnippetFlags;
                    hit.Score = w.Score;
                    hit.WordDistance = w.WordDistance;
                    if ((hit.SnippetFlags & FtsHit.SnippetFlagShort) != 0) (shortIds ??= new List<long>()).Add(hit.LineId);
                    else snippetTexts.Add(new FtsSnippetText { LineId = hit.LineId, Text = texts[hit.LineId] });
                }
                if (shortIds != null) snippetTexts.AddRange(corpus().FetchSnippetTexts(Array.Empty<long>(), shortIds));
            }
            return new SeforimDbFtsHitBatch(passing, snippetTexts);
        }

        /// <summary>
        /// The windows of the given lines from their index positions (<see cref="FtsSeforimIndex.WindowsFromPositions"/>)
        /// as finished hits: descriptor, word distance, marks in the search's term table, short flag. A line that is
        /// gone or no longer passes is absent. <paramref name="texts"/>: each located line's text as shown.
        /// </summary>
        private static List<FtsHit> WindowsFromPositions(FtsSeforimIndex index, string query, IReadOnlyList<long> lineIds,
            IReadOnlyList<long>? positions, int maxWordDistance, bool requireOrdered, int contextWords, FtsTermTable terms,
            out Dictionary<long, string> texts, CancellationToken cancellationToken)
        {
            texts = new Dictionary<long, string>();
            var hits = new List<FtsHit>();
            var located = index.WindowsFromPositions(query, lineIds, positions ?? Array.Empty<long>(), maxWordDistance, requireOrdered,
                contextWords, out var sessionTerms, cancellationToken);
            foreach (var (lineId, bookId, text, s) in located)
            {
                var marks = new int[s.Marks.Length];
                for (int m = 0; m + 2 < marks.Length; m += 3)
                {
                    marks[m] = s.Marks[m];
                    marks[m + 1] = s.Marks[m + 1];
                    int term = s.Marks[m + 2];
                    marks[m + 2] = terms.IdOf(term >= 0 && term < sessionTerms.Count ? sessionTerms[term] : "");
                }
                hits.Add(new FtsHit
                {
                    LineId = lineId,
                    BookId = bookId,
                    SnippetStart = s.Start,
                    SnippetEnd = s.End,
                    Score = s.Score,
                    WordDistance = s.WordDistance,
                    SnippetMarks = marks,
                    SnippetFlags = FtsHit.SnippetFlagPositions
                                 | (s.LeadingEllipsis ? FtsHit.SnippetFlagLeadingEllipsis : 0)
                                 | (s.TrailingEllipsis ? FtsHit.SnippetFlagTrailingEllipsis : 0)
                                 | (s.IsShort(contextWords) ? FtsHit.SnippetFlagShort : 0),
                });
                texts[lineId] = ShownText(text);
            }
            return hits;
        }

        /// <summary>
        /// What the relevance sort reads of each hit, with no text: on an index with positions its word distance and
        /// the term ids of its snippet marks in document order (<see cref="FtsSeforimIndex.RelevanceInputs"/>), as
        /// hits whose <see cref="FtsHit.SnippetMarks"/> hold (0, 0, term id) triples and no window
        /// (<see cref="FtsHit.SnippetFlagPositions"/>). Without positions: every hit was located during the search
        /// and carries its marks already, so nothing is returned.
        /// </summary>
        private static List<FtsHit> RelevanceInputs(FtsSeforimIndex index, string query, IReadOnlyList<long> lineIds,
            IReadOnlyList<long>? positions, int maxWordDistance, bool requireOrdered, int contextWords, FtsTermTable terms,
            CancellationToken cancellationToken)
        {
            var hits = new List<FtsHit>();
            if (!index.HasPositions) return hits;
            var found = index.RelevanceInputs(query, lineIds, positions ?? Array.Empty<long>(), maxWordDistance, requireOrdered,
                contextWords, out var sessionTerms, cancellationToken);
            foreach (var (lineId, distance, termIds) in found)
            {
                var marks = new int[termIds.Length * 3];
                for (int m = 0; m < termIds.Length; m++)
                {
                    int t = termIds[m];
                    marks[m * 3 + 2] = terms.IdOf(t >= 0 && t < sessionTerms.Count ? sessionTerms[t] : "");
                }
                hits.Add(new FtsHit { LineId = lineId, WordDistance = distance, SnippetMarks = marks, SnippetFlags = FtsHit.SnippetFlagPositions });
            }
            return hits;
        }

        /// <summary>A line's text as the index holds it, shown: Otzaria's part breaks (U+001F between the line and
        /// its footnotes) as spaces - the same length, so the window's offsets hold.</summary>
        internal static string ShownText(string text) => text.Replace('\u001F', ' ');

        /// <summary>
        /// The book id of every hit of the batch that passed the locate, read in one query
        /// (<see cref="SeforimDbFtsCorpus.FetchPlacements"/>) and set on the hits. A line with
        /// no `line` row keeps book id 0.
        /// </summary>
        private static void FetchPassingBookIds(
            Func<ISeforimDbFtsSearchCorpus> corpus, IReadOnlyList<SearchResult> results, FtsHit?[] built)
        {
            var passingIds = new List<long>(results.Count);
            for (int i = 0; i < built.Length; i++)
                if (built[i] != null) passingIds.Add(results[i].LineId);
            if (passingIds.Count == 0) return;

            var byId = corpus().FetchPlacements(passingIds);
            foreach (var hit in built)
                if (hit != null && byId.TryGetValue(hit.LineId, out var at)) hit.BookId = at.BookId;
        }

        /// <summary>
        /// Snippet texts for the seeded hits: a plain hit's text is the content the batch
        /// already fetched (no read); the SHORT ones are read with their neighbour context in
        /// one statement (<see cref="SeforimDbFtsCorpus.FetchSnippetTexts"/>) — the same read
        /// the page makes for every later row.
        /// </summary>
        private static List<FtsSnippetText> SeedSnippetTexts(
            Func<ISeforimDbFtsSearchCorpus> corpus, IReadOnlyList<SearchResult> results, FtsHit?[] built, List<int> seeded)
        {
            var texts = new List<FtsSnippetText>(seeded.Count);
            List<long>? shortIds = null;
            foreach (int i in seeded)
            {
                var hit = built[i]!;
                if ((hit.SnippetFlags & FtsHit.SnippetFlagShort) != 0) (shortIds ??= new List<long>()).Add(hit.LineId);
                else texts.Add(new FtsSnippetText { LineId = hit.LineId, Text = results[i].Content });
            }
            if (shortIds != null) texts.AddRange(corpus().FetchSnippetTexts(Array.Empty<long>(), shortIds));
            return texts;
        }

        /// <summary>
        /// One engine match → one finished hit with its snippet descriptor, or false when it
        /// does not pass the match and word-distance filters. A window holding fewer words than
        /// the requested context is flagged <see cref="FtsHit.SnippetFlagShort"/>: the page shows
        /// it with its neighbour lines as plain context.
        /// </summary>
        private static bool TryBuildHit(
            FtsSeforimIndex index,
            SearchResult hit,
            bool requireOrdered,
            int contextWords,
            int maxWordDistance,
            FtsTermTable terms,
            out FtsHit? built,
            SnippetMatchMode matchMode = SnippetMatchMode.BestWindow)
        {
            built = null;

            var window = index.LocateSnippetWindow(hit, requireOrdered, contextWords, maxWordDistance, matchMode);
            if (!window.IsMatch) return false;
            if (window.WordDistance > maxWordDistance) return false;

            built = new FtsHit
            {
                LineId = hit.LineId,   // BookId: set once the placements are read
                IndexPosition = hit.IndexPosition,
                Score = window.Score,
                WordDistance = window.WordDistance,
            };
            CopySnippetDescriptor(built, in window, terms);
            if (window.WindowWordCount < contextWords) built.SnippetFlags |= FtsHit.SnippetFlagShort;
            return true;
        }

        /// <summary>
        /// Copies the located window onto the hit — offsets and highlight ranges over the
        /// matched line's text. The page rebuilds the HTML from that text only for the rows it
        /// renders. Copied, not referenced: the engine's mark ranges view per-thread scratch
        /// that the next locate overwrites. One exactly-sized array per hit.
        ///
        /// The engine's marks name their term by the query's own ordinal; here that becomes
        /// the search-wide <see cref="FtsTermTable"/> id (the page's term table) — so the
        /// marks also say which 1-3 concrete terms occur in this line, and nothing else
        /// has to.
        /// </summary>
        private static void CopySnippetDescriptor(FtsHit hit, in SnippetDescriptor window, FtsTermTable terms)
        {
            hit.SnippetStart = window.SnapStart;
            hit.SnippetEnd = window.SnapEnd;
            var marks = window.MarkRanges;
            int tripleCount = marks.Count / SnippetDescriptor.MarkStride;
            var copied = tripleCount == 0 ? Array.Empty<int>() : new int[tripleCount * SnippetDescriptor.MarkStride];
            for (int t = 0; t < tripleCount; t++)
            {
                int i = t * SnippetDescriptor.MarkStride;
                copied[i] = marks[i];
                copied[i + 1] = marks[i + 1];
                copied[i + 2] = terms.IdOf(window.MatchedTermAt(marks[i + 2]));
            }
            hit.SnippetMarks = copied;
            hit.SnippetFlags = (window.LeadingEllipsis ? FtsHit.SnippetFlagLeadingEllipsis : 0)
                             | (window.TrailingEllipsis ? FtsHit.SnippetFlagTrailingEllipsis : 0);
        }
    }
}
