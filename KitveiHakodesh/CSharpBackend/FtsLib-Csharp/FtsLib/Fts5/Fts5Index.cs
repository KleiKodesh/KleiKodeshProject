#if NET6_0_OR_GREATER
using FtsLib;
using FtsLib.Search;
using FtsLib.Tokenization;
using Microsoft.Data.Sqlite;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

namespace FtsLib.Fts5
{
    /// <summary>
    /// PROTOTYPE: the FtsLib index storage replaced by SQLite FTS5. Everything else — tokenizer,
    /// query parser, expanders, snippets — is FtsLib's own code.
    ///
    /// Files in the index directory:
    ///   lines.fts5.db — contentless, detail=none FTS5 table: term → rowid lists and nothing
    ///                   else. The rowid is the line's POSITION in result order — the corpus's
    ///                   own order when it is an IFtsOrderedCorpus (the catalog tree order),
    ///                   else line-id order — so FTS5 streams matches already in that order.
    ///                   line_position maps position → line id. Each row is the line's distinct normalized terms joined by
    ///                   spaces (FtsLib's Tokenizer.Extract), split again by FTS5's 'ascii'
    ///                   tokenizer, which only breaks on the spaces. Built IN PLACE in WAL mode
    ///                   and committed in batches, so searches see the index grow during a build.
    ///                   Also holds:
    ///                     build_state — the resume watermark (last line id committed, lines
    ///                                   done, corpus size, complete flag), written in the
    ///                                   same transaction as the lines it describes;
    ///   dict_*.db/.dat/.fmi + dictionaries.txt — per-batch term dictionaries the build writes
    ///                   after every commit and merges as it goes (<see cref="Fts5TermDictionaries"/>):
    ///                   what wildcard and fuzzy expand against while the build runs.
    ///   terms.db      — the finished term dictionary, in FtsLib's term_index shape so the
    ///                   PRODUCTION expanders run on it unchanged: term + count (document
    ///                   frequency); chunk-location columns 0; rows in ordinal term order.
    ///   terms.dat     — empty; SegmentHandle needs the file to exist.
    ///   terms.tgm     — the production trigram sidecar, built from terms.db.
    ///   terms.fmi     — FM-index over terms.db: exact infix / suffix / fuzzy candidates.
    /// terms.db, .tgm and .fmi are written once the lines are complete, into a "building"
    /// folder, and published with terms.db LAST — its presence means the dictionary is ready.
    /// </summary>
    internal static class Fts5Index
    {
        public const string LinesDbName = "lines.fts5.db", TermsDbName = "terms.db",
                            TermsDatName = "terms.dat";

        public static string LinesDb(string dir) => Path.Combine(dir, LinesDbName);
        public static string TermsDb(string dir) => Path.Combine(dir, TermsDbName);
        public static string TermsDat(string dir) => Path.Combine(dir, TermsDatName);
        public static string TermsFmi(string dir) => Path.Combine(dir, "terms.fmi");

        const string DictionaryBuildFolderName = "building";

        /// <summary>
        /// Lines per committed batch. Small at first, so a fresh build becomes searchable
        /// within seconds; large later, because every commit flushes FTS5 segments and queues
        /// a term dictionary.
        /// </summary>
        static int CommitInterval(long linesDone) => linesDone < 100_000 ? 20_000 : 500_000;

        /// <summary>Lines between two build-time term dictionaries (after the first 100,000,
        /// which get one per commit so wildcard works early). CI fts-build-speed: one per
        /// commit cost ~45% of the insert time.</summary>
        const long DictionaryInterval = 1_000_000;

        /// <summary>Lines the reader hands the tokenizer, and the tokenizer the inserter, at a time.</summary>
        const int ChunkLines = 1000;

        /// <summary>Tokenized lines on their way to the inserter. A chunk ends at a commit point:
        /// CommitAfter, with the term-dictionary counts that commit covers when it gets one.</summary>
        sealed class TokenizedChunk
        {
            public readonly List<long> Ids;
            public readonly List<string> Terms;
            public bool CommitAfter;
            public Dictionary<string, int> DictionaryCounts;
            public TokenizedChunk(int capacity) { Ids = new List<long>(capacity); Terms = new List<string>(capacity); }
        }

        /// <summary>
        /// Insert-time FTS5 tuning, applied at every build start (the values are stored in the
        /// table, so a resumed build has them too). No merging while lines go in: automerge off
        /// and crisis merging pushed out of reach, so each segment is written once and merged
        /// once, by the 'optimize' in <see cref="CompactLines"/>. A 32 MB pending-terms buffer
        /// (default 1 MB) means far fewer, larger segments; 64 MB was ~6% faster but costs RAM.
        /// </summary>
        const string BuildTuning =
            "INSERT INTO line_fts(line_fts, rank) VALUES('automerge', 0);" +
            "INSERT INTO line_fts(line_fts, rank) VALUES('crisismerge', 1000);" +
            "INSERT INTO line_fts(line_fts, rank) VALUES('hashsize', 33554432);";

        /// <summary>FTS5's defaults, restored once the build is over (see BuildTuning).</summary>
        const string DefaultTuning =
            "INSERT INTO line_fts(line_fts, rank) VALUES('automerge', 4);" +
            "INSERT INTO line_fts(line_fts, rank) VALUES('crisismerge', 16);" +
            "INSERT INTO line_fts(line_fts, rank) VALUES('hashsize', 1048576);";

        /// <summary>
        /// Per-connection write PRAGMAs. page_size only takes effect on a new file (before the
        /// first table, and before WAL). 16 MB cache: the build doesn't re-read pages, and a
        /// larger cache only shows up as idle-looking RAM during the build.
        /// </summary>
        const string WritePragmas =
            "PRAGMA synchronous=NORMAL; PRAGMA cache_size=-16384; PRAGMA temp_store=MEMORY;";

        // ── Resume state ──────────────────────────────────────────────

        /// <summary>
        /// The line table cannot be resumed against this corpus: its positions no longer name the
        /// lines they named when they were written (the catalog order changed), or it predates
        /// positions altogether. The caller deletes the index and builds from scratch.
        /// </summary>
        internal sealed class IndexNoLongerMatchesCorpusException : Exception
        {
            public IndexNoLongerMatchesCorpusException(string message) : base(message) { }
        }

        internal readonly struct BuildState
        {
            public readonly long LastLineId;
            public readonly long LinesDone, TotalLines;
            public readonly bool Complete;
            public BuildState(long lastLineId, long linesDone, long totalLines, bool complete)
            { LastLineId = lastLineId; LinesDone = linesDone; TotalLines = totalLines; Complete = complete; }
        }

        /// <summary>The build watermark, or null when no line table exists yet.</summary>
        public static BuildState? ReadBuildState(string dir)
        {
            if (!File.Exists(LinesDb(dir))) return null;
            try
            {
                using var conn = Open(LinesDb(dir), SqliteOpenMode.ReadWrite);
                using var cmd = conn.CreateCommand();
                cmd.CommandText = "SELECT last_line_id, lines_done, total_lines, complete FROM build_state WHERE id = 1";
                using var r = cmd.ExecuteReader();
                if (!r.Read()) return null;
                return new BuildState((int)r.GetInt64(0), r.GetInt64(1), r.GetInt64(2), r.GetInt64(3) != 0);
            }
            catch (SqliteException) { return null; }
        }

        // ── Block positions ───────────────────────────────────────────

        // Each block's (a book's) run of positions: block_position(block_id, first_position,
        // count). Written by the build from the corpus's own BlocksInResultOrder - the order it is
        // streaming the lines in, so no extra pass - and read by a search confined to one block,
        // which then needs one lookup instead of working the positions out from the whole corpus.
        const string CreateBlockPositionTable =
            "CREATE TABLE IF NOT EXISTS block_position(block_id INTEGER PRIMARY KEY, first_position INTEGER NOT NULL, count INTEGER NOT NULL)";

        /// <param name="batch">The build's open batch, to write in and be committed with it - or
        /// null for a transaction of its own.</param>
        static void WriteBlockPositions(SqliteConnection conn, IReadOnlyList<(long BlockId, long Count)> blocks, SqliteTransaction batch)
        {
            var tx = batch ?? conn.BeginTransaction();
            using (var create = conn.CreateCommand()) { create.Transaction = tx; create.CommandText = CreateBlockPositionTable; create.ExecuteNonQuery(); }
            using (var clear = conn.CreateCommand()) { clear.Transaction = tx; clear.CommandText = "DELETE FROM block_position"; clear.ExecuteNonQuery(); }
            using var insert = conn.CreateCommand();
            insert.Transaction = tx;
            insert.CommandText = "INSERT INTO block_position(block_id, first_position, count) VALUES ($b, $f, $c)";
            var pBlock = insert.Parameters.Add("$b", SqliteType.Integer);
            var pFirst = insert.Parameters.Add("$f", SqliteType.Integer);
            var pCount = insert.Parameters.Add("$c", SqliteType.Integer);
            long next = 1;   // positions are 1-based, as the build numbers them
            foreach (var (blockId, count) in blocks)
            {
                pBlock.Value = blockId; pFirst.Value = next; pCount.Value = count;
                insert.ExecuteNonQuery();
                next += count;
            }
            if (batch == null) { tx.Commit(); tx.Dispose(); }
        }

        /// <summary>
        /// Stores the block positions into an index built before the build wrote them (an
        /// upgrade). <paramref name="blocks"/> must be the corpus's BlocksInResultOrder for the
        /// library the index was built from.
        /// </summary>
        public static void StoreBlockPositions(string dir, IReadOnlyList<(long BlockId, long Count)> blocks)
        {
            using var conn = Open(LinesDb(dir), SqliteOpenMode.ReadWrite);
            WriteBlockPositions(conn, blocks, null);
        }

        /// <summary>
        /// Walks the blocks in result order alongside the build's line stream, handing each line
        /// its block's scope tokens (one space-separated string per block, built once).
        /// </summary>
        sealed class BlockScopeCursor
        {
            readonly IReadOnlyList<(long BlockId, long Count)> _blocks;
            readonly IReadOnlyDictionary<long, IReadOnlyList<string>> _keys;
            int _block = -1;
            long _left;
            string _tokens = "";

            /// <param name="linesDone">Lines already in the index (a resumed build starts after them).</param>
            public BlockScopeCursor(IFtsScopedCorpus corpus, long linesDone)
            {
                _blocks = corpus.BlocksInResultOrder();
                _keys = corpus.BlockScopeKeys();
                long skip = linesDone;
                while (_block + 1 < _blocks.Count && skip >= _blocks[_block + 1].Count) skip -= _blocks[++_block].Count;
                NextBlock();
                _left -= skip;
            }

            void NextBlock()
            {
                _block++;
                if (_block >= _blocks.Count) { _left = long.MaxValue; _tokens = ""; return; }
                _left = _blocks[_block].Count;
                var sb = new StringBuilder();
                if (_keys.TryGetValue(_blocks[_block].BlockId, out var keys))
                    foreach (string key in keys) sb.Append(' ').Append(FtsScopeTokens.Token(key));
                _tokens = sb.ToString();
            }

            /// <summary>Appends the next line's scope tokens to its terms.</summary>
            public void AppendNext(StringBuilder terms)
            {
                while (_left <= 0) NextBlock();
                _left--;
                if (_tokens.Length == 0) return;
                if (terms.Length == 0) terms.Append(_tokens, 1, _tokens.Length - 1);
                else terms.Append(_tokens);
            }
        }

        /// <summary>Each block's (first position, count), or null when the index has none stored.</summary>
        public static Dictionary<long, (long First, long Count)> ReadBlockPositions(string dir)
        {
            if (!File.Exists(LinesDb(dir))) return null;
            try
            {
                using var conn = Open(LinesDb(dir), SqliteOpenMode.ReadOnly);
                using var cmd = conn.CreateCommand();
                cmd.CommandText = "SELECT block_id, first_position, count FROM block_position";
                using var r = cmd.ExecuteReader();
                var blocks = new Dictionary<long, (long First, long Count)>();
                while (r.Read()) blocks[r.GetInt64(0)] = (r.GetInt64(1), r.GetInt64(2));
                return blocks.Count > 0 ? blocks : null;
            }
            catch (SqliteException) { return null; }   // no such table: an index from before it
        }

        // ── Build ─────────────────────────────────────────────────────

        /// <summary>Fresh build from scratch (benchmarks).</summary>
        public static void Build(Func<IFtsCorpus> openCorpus, string dir, int limit = 0,
                                 Action<long> onProgress = null, CancellationToken ct = default)
        {
            Directory.CreateDirectory(dir);
            DeleteIndexFiles(dir);
            BuildLines(openCorpus, dir, limit, 0, onProgress, null, ct);
            CompactLines(dir, ct);
            BuildDictionary(dir);
            MarkComplete(dir);
        }

        public static void DeleteIndexFiles(string dir)
        {
            foreach (string f in new[] { LinesDb(dir), LinesDb(dir) + "-wal", LinesDb(dir) + "-shm",
                                         TermsDb(dir), TermsDat(dir), TrigramIndex.SidecarPath(TermsDat(dir)), TermsFmi(dir) })
                if (File.Exists(f)) File.Delete(f);
            string building = Path.Combine(dir, DictionaryBuildFolderName);
            if (Directory.Exists(building)) Directory.Delete(building, recursive: true);
            if (Directory.Exists(dir)) Fts5TermDictionaries.Clear(dir);
        }

        /// <summary>
        /// Inserts the corpus into the line table in place, resuming after the last committed
        /// line when an earlier build was interrupted. Each batch is committed together with the
        /// watermark, so the table and the watermark never disagree.
        /// </summary>
        /// <param name="onProgress">Lines indexed in THIS session, after every line.</param>
        /// <param name="onCommitted">After every committed batch: from the first one on, the
        /// new lines are searchable.</param>
        public static void BuildLines(Func<IFtsCorpus> openCorpus, string dir, int limit, long totalLines,
                                      Action<long> onProgress, Action onCommitted, CancellationToken ct,
                                      bool backgroundPriority = false)
        {
            Directory.CreateDirectory(dir);
            var total = Stopwatch.StartNew();
            long session = 0;
            using (var conn = Open(LinesDb(dir), SqliteOpenMode.ReadWriteCreate))
            {
                // auto_vacuum, like page_size, only takes effect on a new file (before the first table).
                Execute(conn, "PRAGMA page_size=65536; PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; " + WritePragmas);
                Execute(conn, "CREATE VIRTUAL TABLE IF NOT EXISTS line_fts USING fts5(terms, content='', detail=none, columnsize=0, tokenize='ascii')");
                Execute(conn, "CREATE TABLE IF NOT EXISTS build_state(id INTEGER PRIMARY KEY CHECK (id = 1), " +
                              "last_line_id INTEGER NOT NULL, lines_done INTEGER NOT NULL, total_lines INTEGER NOT NULL, complete INTEGER NOT NULL)");
                Execute(conn, "INSERT OR IGNORE INTO build_state VALUES (1, 0, 0, 0, 0)");
                Execute(conn, "CREATE TABLE IF NOT EXISTS line_position(position INTEGER PRIMARY KEY, line_id INTEGER NOT NULL)");
                var state = ReadState(conn);
                if (state.Complete) return;
                Execute(conn, BuildTuning);   // after the check: a finished index keeps its defaults
                long lastLineId = state.LastLineId;
                long linesDone = state.LinesDone;
                if (linesDone > 0 && !HasPositions(conn))
                    throw new IndexNoLongerMatchesCorpusException("line table predates line_position");

                var tokenizer = new Tokenizer();
                CatchUpDictionaries(openCorpus, conn, dir, linesDone, tokenizer, ct);
                if (totalLines > 0) Execute(conn, $"UPDATE build_state SET total_lines = {totalLines}");

                // A limit is the size of the whole index, so a resumed build only adds the rest.
                int remaining = 0;
                if (limit > 0)
                {
                    remaining = (int)Math.Max(0, limit - linesDone);
                    if (remaining == 0) limit = -1;   // nothing left to add
                }

                using var insert = conn.CreateCommand();
                insert.CommandText = "INSERT INTO line_fts(rowid, terms) VALUES ($position, $terms)";
                var pPosition = insert.Parameters.Add("$position", SqliteType.Integer);
                var pTerms = insert.Parameters.Add("$terms", SqliteType.Text);
                using var insertPosition = conn.CreateCommand();
                insertPosition.CommandText = "INSERT INTO line_position(position, line_id) VALUES ($position, $id)";
                var pPositionKey = insertPosition.Parameters.Add("$position", SqliteType.Integer);
                var pLineId = insertPosition.Parameters.Add("$id", SqliteType.Integer);
                using var watermark = conn.CreateCommand();
                watermark.CommandText = "UPDATE build_state SET last_line_id = $id, lines_done = $done";
                var pLastId = watermark.Parameters.Add("$id", SqliteType.Integer);
                var pDone = watermark.Parameters.Add("$done", SqliteType.Integer);

                // THREE THREADS, so the inserter (the one SQLite writer, which sets the pace) does
                // nothing but insert: a READER streams the corpus, a TOKENIZER turns lines into
                // terms, counts them for the term dictionaries and decides where each commit
                // falls, and the inserter writes. Bounded queues, so memory stays flat.
                // Term dictionaries are written and merged on a fourth worker. Its queue is NOT
                // bounded: it gets an item only every DictionaryInterval lines, and a full queue
                // would make the inserter wait for it. Handled in commit order, so the manifest's
                // covered position only moves forward (a crash in between is repaired by
                // CatchUpDictionaries).
                using var pipeline = CancellationTokenSource.CreateLinkedTokenSource(ct);
                var pipe = pipeline.Token;
                using var rawChunks = new System.Collections.Concurrent.BlockingCollection<List<(long Id, string Text)>>(boundedCapacity: 8);
                using var tokenized = new System.Collections.Concurrent.BlockingCollection<TokenizedChunk>(boundedCapacity: 8);
                using var dictionaryQueue = new System.Collections.Concurrent.BlockingCollection<
                    (System.Collections.Generic.Dictionary<string, int> Counts, long CoveredPosition)>();
                var dictionaryWorker = System.Threading.Tasks.Task.Factory.StartNew(() =>
                {
                    try
                    {
                        // Priority is per thread: each worker takes the build's policy itself.
                        using (FtsLib.Indexing.BackgroundPriorityScope.EnterIf(backgroundPriority))
                            foreach (var (counts, covered) in dictionaryQueue.GetConsumingEnumerable())
                                Fts5TermDictionaries.AddBatch(dir, counts, covered);
                    }
                    catch
                    {
                        pipeline.Cancel();   // stops the build instead of finishing without dictionaries
                        throw;
                    }
                }, System.Threading.Tasks.TaskCreationOptions.LongRunning);

                IFtsCorpus corpus = limit >= 0 ? openCorpus() : null;
                System.Threading.Tasks.Task reader = System.Threading.Tasks.Task.CompletedTask;
                System.Threading.Tasks.Task tokenizerStage = System.Threading.Tasks.Task.CompletedTask;
                var tx = conn.BeginTransaction();
                long inBatch = 0;
                bool insertFailed = false;
                void Commit(System.Collections.Generic.Dictionary<string, int> dictionaryCounts)
                {
                    pLastId.Value = lastLineId; pDone.Value = linesDone;
                    watermark.Transaction = tx;
                    watermark.ExecuteNonQuery();
                    tx.Commit(); tx.Dispose();
                    inBatch = 0;
                    if (dictionaryCounts != null) dictionaryQueue.Add((dictionaryCounts, linesDone));
                    // The lines just committed are garbage now (their texts and term strings):
                    // handed back to the OS every commit, so the build stays flat instead of
                    // growing until GC pressure (CI fts-build-speed: 436 MB of .NET heap).
                    Fts5TermDictionaries.ReleaseMemory();
                    onCommitted?.Invoke();
                }
                try
                {
                    if (corpus != null)
                    {
                        // The blocks of the order the lines are about to be streamed in - the corpus
                        // has just worked them out for that - kept for searches confined to one block.
                        // Rewritten by a resumed build too: the order is stable for an unchanged corpus.
                        if (corpus is IFtsOrderedCorpus orderedBlocks) WriteBlockPositions(conn, orderedBlocks.BlocksInResultOrder(), tx);
                        // Each line's scope tokens (its block's keys), written after its words so FTS5
                        // can confine a search to any set of keys itself (FtsScope). Not counted in
                        // the term dictionaries: wildcard and fuzzy never offer them.
                        var scopes = corpus is IFtsScopedCorpus scoped ? new BlockScopeCursor(scoped, linesDone) : null;
                        // Result order: the corpus's own when it has one; else ascending ids.
                        IEnumerable<(long Id, string Text)> source =
                            corpus is IFtsOrderedCorpus ordered
                                ? ResumeInResultOrder(ordered, linesDone, lastLineId, pipe)
                                : lastLineId > 0 ? corpus.ReadDocumentsAfter(lastLineId, 0, pipe)
                                                 : corpus.ReadDocuments(0, pipe);

                        reader = System.Threading.Tasks.Task.Factory.StartNew(() =>
                        {
                            try
                            {
                                using (FtsLib.Indexing.BackgroundPriorityScope.EnterIf(backgroundPriority))
                                {
                                    var chunk = new List<(long Id, string Text)>(ChunkLines);
                                    long added = 0;
                                    foreach (var line in source)
                                    {
                                        if (remaining > 0 && added++ >= remaining) break;
                                        chunk.Add(line);
                                        if (chunk.Count == ChunkLines)
                                        {
                                            rawChunks.Add(chunk, pipe);
                                            chunk = new List<(long Id, string Text)>(ChunkLines);
                                        }
                                    }
                                    if (chunk.Count > 0) rawChunks.Add(chunk, pipe);
                                }
                            }
                            finally { rawChunks.CompleteAdding(); }
                        }, System.Threading.Tasks.TaskCreationOptions.LongRunning);

                        long startPosition = linesDone;
                        tokenizerStage = System.Threading.Tasks.Task.Factory.StartNew(() =>
                        {
                            try
                            {
                                using (FtsLib.Indexing.BackgroundPriorityScope.EnterIf(backgroundPriority))
                                {
                                    var tokenizer = new Tokenizer();
                                    var text = new StringBuilder(4096);
                                    var counts = new System.Collections.Generic.Dictionary<string, int>(1 << 16, StringComparer.Ordinal);
                                    long position = startPosition, lastCommit = startPosition, dictionaryCovered = startPosition;
                                    var output = new TokenizedChunk(ChunkLines);
                                    foreach (var chunk in rawChunks.GetConsumingEnumerable(pipe))
                                        foreach (var (id, content) in chunk)
                                        {
                                            text.Clear();
                                            foreach (string term in tokenizer.Extract(content))
                                            {
                                                if (text.Length > 0) text.Append(' ');
                                                text.Append(term);
                                                // One hash lookup per term (not TryGetValue + set).
                                                System.Runtime.InteropServices.CollectionsMarshal.GetValueRefOrAddDefault(counts, term, out _)++;
                                            }
                                            // The line's scope tokens (f02759ef), after its words and after the counting:
                                            // not in the term dictionaries. Here, on the one tokenizer thread, lines arrive in order.
                                            scopes?.AppendNext(text);
                                            output.Ids.Add(id); output.Terms.Add(text.ToString());
                                            position++;
                                            if (position - lastCommit >= CommitInterval(position))
                                            {
                                                // A commit after this line. The term dictionary of the lines
                                                // since the last one goes with it only every DictionaryInterval
                                                // lines (one per commit nearly doubled the build); until then
                                                // those lines answer plain words, not wildcard / fuzzy.
                                                lastCommit = position;
                                                output.CommitAfter = true;
                                                if (position < 100_000 || position - dictionaryCovered >= DictionaryInterval)
                                                {
                                                    output.DictionaryCounts = counts;
                                                    dictionaryCovered = position;
                                                    counts = new System.Collections.Generic.Dictionary<string, int>(1 << 16, StringComparer.Ordinal);
                                                }
                                            }
                                            if (output.CommitAfter || output.Ids.Count == ChunkLines)
                                            {
                                                tokenized.Add(output, pipe);
                                                output = new TokenizedChunk(ChunkLines);
                                            }
                                        }
                                    if (output.Ids.Count > 0) tokenized.Add(output, pipe);
                                }
                            }
                            finally { tokenized.CompleteAdding(); }
                        }, System.Threading.Tasks.TaskCreationOptions.LongRunning);

                        foreach (var chunk in tokenized.GetConsumingEnumerable(pipe))
                        {
                            for (int k = 0; k < chunk.Ids.Count; k++)
                            {
                                linesDone++;
                                pPosition.Value = linesDone; pTerms.Value = chunk.Terms[k];
                                insert.Transaction = tx;
                                insert.ExecuteNonQuery();
                                pPositionKey.Value = linesDone; pLineId.Value = chunk.Ids[k];
                                insertPosition.Transaction = tx;
                                insertPosition.ExecuteNonQuery();
                                lastLineId = chunk.Ids[k]; inBatch++; session++;
                                onProgress?.Invoke(session);
                            }
                            if (chunk.CommitAfter)
                            {
                                Commit(chunk.DictionaryCounts);
                                ct.ThrowIfCancellationRequested();
                                tx = conn.BeginTransaction();
                            }
                        }
                        // A stage that failed ended its queue early: its exception, not a commit of
                        // what got through, is the outcome.
                        reader.GetAwaiter().GetResult();
                        tokenizerStage.GetAwaiter().GetResult();
                    }
                    if (inBatch > 0) Commit(null); else { tx.Commit(); tx.Dispose(); }
                }
                catch
                {
                    tx.Dispose();   // rolls back the open batch; committed batches stay
                    insertFailed = true;
                    // A failed dictionary worker cancelled the pipeline: its error is the real one.
                    if (dictionaryWorker.IsFaulted) dictionaryWorker.GetAwaiter().GetResult();
                    throw;
                }
                finally
                {
                    pipeline.Cancel();   // a no-op after success; otherwise stops the reader and tokenizer
                    try { System.Threading.Tasks.Task.WaitAll(reader, tokenizerStage); } catch (Exception) { /* reported above */ }
                    corpus?.Dispose();
                    // Every committed batch gets its dictionary before the build moves on (or
                    // gives up): the final dictionary step clears them, and a later resume
                    // relies on the manifest.
                    dictionaryQueue.CompleteAdding();
                    // A worker failure surfaces here, unless the insert already failed: then
                    // that original exception is the one to report.
                    try { dictionaryWorker.GetAwaiter().GetResult(); }
                    catch (Exception) when (insertFailed) { }
                }
                Log($"inserted {session:N0} lines ({linesDone:N0} total) in {total.Elapsed.TotalSeconds:F0}s");
            }
            SqliteConnection.ClearAllPools();
        }

        /// <summary>
        /// After the last line: merges FTS5's batch segments into one ('optimize') and gives
        /// the pages that frees back to the file system (VACUUM; without it the file stays
        /// about twice the size). Readers keep working throughout (WAL). Safe to repeat: a
        /// build killed in here simply does it again on resume.
        /// </summary>
        public static void CompactLines(string dir, CancellationToken ct)
        {
            using var conn = Open(LinesDb(dir), SqliteOpenMode.ReadWrite);
            // Per-connection, so set again here: the same cache and sync policy as the inserts
            // (journal_mode=WAL is stored in the file). A 2 MB default cache makes the full
            // segment merge and the whole-file VACUUM far slower.
            Execute(conn, WritePragmas);
            ct.ThrowIfCancellationRequested();
            Execute(conn, DefaultTuning);
            var sw = Stopwatch.StartNew();
            Execute(conn, "INSERT INTO line_fts(line_fts) VALUES('optimize')");
            Log($"optimize {sw.Elapsed.TotalSeconds:F0}s");
            ct.ThrowIfCancellationRequested();
            sw.Restart();
            // INCREMENTAL vacuum (the file is created with auto_vacuum=INCREMENTAL): moves pages
            // into the free slots and truncates, without the whole-file copy a full VACUUM makes -
            // which, with temp_store=MEMORY, held the entire index in RAM (CI fts-build-speed:
            // the build's peak, ~1.7-2 GB). An index made before that setting has no free-page map:
            // the pragma is a no-op there and the file stays larger until its next rebuild.
            Execute(conn, "PRAGMA incremental_vacuum");
            Execute(conn, "PRAGMA wal_checkpoint(TRUNCATE)");
            Log($"vacuum {sw.Elapsed.TotalSeconds:F0}s");
        }

        /// <summary>
        /// Builds terms.db, the trigram and the FM sidecars from the finished line table into a
        /// "building" folder, then publishes them with terms.db last.
        /// </summary>
        public static void BuildDictionary(string dir)
        {
            var sw = Stopwatch.StartNew();
            string building = Path.Combine(dir, DictionaryBuildFolderName);
            if (Directory.Exists(building)) Directory.Delete(building, recursive: true);
            Directory.CreateDirectory(building);

            using (var terms = Open(TermsDb(building), SqliteOpenMode.ReadWriteCreate))
            {
                Execute(terms, "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=65536;");
                Execute(terms, "CREATE TABLE term_index(term TEXT NOT NULL, skip_offset INTEGER NOT NULL DEFAULT 0, " +
                               "skip_count INTEGER NOT NULL DEFAULT 0, offset INTEGER NOT NULL DEFAULT 0, " +
                               "length INTEGER NOT NULL DEFAULT 0, count INTEGER NOT NULL)");
                Execute(terms, $"ATTACH DATABASE '{LinesDb(dir).Replace("'", "''")}' AS lines");
                Execute(terms, "CREATE VIRTUAL TABLE temp.dictionary_vocab USING fts5vocab(lines, line_fts, row)");
                // BINARY (UTF-8 memcmp) order = ordinal for BMP text, so rowid order is ordinal
                // term order, like a force-merged FtsLib segment.
                // Scope tokens (FtsScopeTokens: a line's book and categories) are in line_fts but
                // are not words: left out, as the build-time dictionaries leave them out, so
                // wildcard and fuzzy never offer them.
                using (var insertTerms = terms.CreateCommand())
                {
                    insertTerms.CommandText = "INSERT INTO term_index(term, count) SELECT term, doc FROM temp.dictionary_vocab " +
                                              "WHERE substr(term, 1, 1) <> $scopePrefix ORDER BY term";
                    insertTerms.Parameters.AddWithValue("$scopePrefix", FtsScopeTokens.Token(""));
                    insertTerms.CommandTimeout = 0;
                    insertTerms.ExecuteNonQuery();
                }
                Execute(terms, "CREATE UNIQUE INDEX idx_term ON term_index(term)");
                Execute(terms, "ANALYZE");
            }
            SqliteConnection.ClearAllPools();
            File.WriteAllBytes(TermsDat(building), Array.Empty<byte>());
            TrigramIndex.BuildFromDb(TermsDb(building), TrigramIndex.SidecarPath(TermsDat(building)));
            BuildFmSidecar(building);

            // terms.dat is empty and identical either way, and searches running on the build-time
            // view hold the existing one open, so it is never replaced.
            foreach (string name in new[] { Path.GetFileName(TrigramIndex.SidecarPath(TermsDat(building))),
                                            Path.GetFileName(TermsFmi(building)), TermsDbName })
                MoveWithRetry(Path.Combine(building, name), Path.Combine(dir, name));
            if (!File.Exists(TermsDat(dir))) MoveWithRetry(TermsDat(building), TermsDat(dir));
            Directory.Delete(building, recursive: true);
            // Searches use terms.db from here on; the build-time dictionaries are done.
            Fts5TermDictionaries.Clear(dir);
            Log($"term dictionary + trigram + FM sidecars {sw.Elapsed.TotalSeconds:F0}s");
        }

        /// <summary>A search opening its files at this instant can block a replace briefly.</summary>
        static void MoveWithRetry(string from, string to)
        {
            for (int attempt = 0; ; attempt++)
            {
                try { File.Move(from, to, overwrite: true); return; }
                catch (Exception ex) when ((ex is IOException || ex is UnauthorizedAccessException) && attempt < 20)
                {
                    Thread.Sleep(250);
                }
            }
        }

        /// <summary>
        /// A crash between a batch commit and its dictionary leaves lines no dictionary covers.
        /// Re-tokenizes exactly those lines (positions after the manifest's covered position, up
        /// to the last committed one — line_position names them) into one more dictionary, so
        /// the term set matches the line table. Counts do not depend on order.
        /// </summary>
        static void CatchUpDictionaries(Func<IFtsCorpus> openCorpus, SqliteConnection conn, string dir,
                                        long committedPosition, Tokenizer tokenizer, CancellationToken ct)
        {
            long covered = Fts5TermDictionaries.Read(dir).CoveredPosition;
            if (covered >= committedPosition) return;
            var ids = new System.Collections.Generic.List<long>();
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = "SELECT line_id FROM line_position WHERE position > $covered ORDER BY position";
                cmd.Parameters.AddWithValue("$covered", covered);
                using var r = cmd.ExecuteReader();
                while (r.Read()) ids.Add(r.GetInt64(0));
            }
            var counts = new System.Collections.Generic.Dictionary<string, int>(StringComparer.Ordinal);
            using (var corpus = openCorpus())
                foreach (var (_, content, _) in corpus.FetchDocuments(ids))
                {
                    ct.ThrowIfCancellationRequested();
                    foreach (string term in tokenizer.Extract(content))
                    {
                        counts.TryGetValue(term, out int n);
                        counts[term] = n + 1;
                    }
                }
            Fts5TermDictionaries.AddBatch(dir, counts, committedPosition);
            Log($"dictionary catch-up: positions after {covered} up to {committedPosition}");
        }

        public static void MarkComplete(string dir)
        {
            using var conn = Open(LinesDb(dir), SqliteOpenMode.ReadWrite);
            Execute(conn, "UPDATE build_state SET complete = 1");
        }

        /// <summary>FM-index over the term dictionary, rowid = terms.db rowid.</summary>
        public static void BuildFmSidecar(string dir)
        {
            var terms = new System.Collections.Generic.List<string>();
            var rowIds = new System.Collections.Generic.List<int>();
            using (var conn = Open(TermsDb(dir), SqliteOpenMode.ReadOnly))
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = "SELECT rowid, term FROM term_index ORDER BY rowid";
                using var r = cmd.ExecuteReader();
                while (r.Read()) { rowIds.Add((int)r.GetInt64(0)); terms.Add(r.GetString(1)); }
            }
            FmIndex.Build(TermsFmi(dir), terms, rowIds);
        }

        /// <summary>
        /// The ordered feed from position <paramref name="linesDone"/> on. Resuming by position
        /// is only right while the order is unchanged, and the database stamp does not cover
        /// everything the order depends on (category and book order, lineIndex). So the last
        /// committed position is read again first: it must still be the line it was.
        /// </summary>
        static IEnumerable<(long Id, string Text)> ResumeInResultOrder(
            IFtsOrderedCorpus corpus, long linesDone, long lastLineId, CancellationToken ct)
        {
            if (linesDone == 0)
            {
                foreach (var doc in corpus.ReadDocumentsInResultOrder(0, ct)) yield return doc;
                yield break;
            }
            bool first = true;
            foreach (var doc in corpus.ReadDocumentsInResultOrder(linesDone - 1, ct))
            {
                if (first)
                {
                    first = false;
                    if (doc.Id != lastLineId)
                        throw new IndexNoLongerMatchesCorpusException(
                            $"position {linesDone} was line {lastLineId}, now line {doc.Id}");
                    continue;
                }
                yield return doc;
            }
            if (first)
                throw new IndexNoLongerMatchesCorpusException($"the corpus has fewer than {linesDone} lines now");
        }

        static bool HasPositions(SqliteConnection conn)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT EXISTS(SELECT 1 FROM line_position)";
            return Convert.ToInt64(cmd.ExecuteScalar()) != 0;
        }

        static BuildState ReadState(SqliteConnection conn)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT last_line_id, lines_done, total_lines, complete FROM build_state WHERE id = 1";
            using var r = cmd.ExecuteReader();
            r.Read();
            return new BuildState((int)r.GetInt64(0), r.GetInt64(1), r.GetInt64(2), r.GetInt64(3) != 0);
        }

        static void Log(string message) => FtsLib.Indexing.FtsLog.Write("Fts5Index", message);

        internal static SqliteConnection Open(string path, SqliteOpenMode mode)
        {
            var c = new SqliteConnection(new SqliteConnectionStringBuilder
            { DataSource = path, Mode = mode, Pooling = false }.ConnectionString);
            c.Open();
            return c;
        }

        static void Execute(SqliteConnection conn, string sql)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            cmd.CommandTimeout = 0;
            cmd.ExecuteNonQuery();
        }
    }
}
#endif
