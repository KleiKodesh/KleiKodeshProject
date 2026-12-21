using FtsLib.Indexing;
using FtsLib.Search;
using FtsLib.SeforimDb;
using FtsLib.Snippets;
using SeforimSearch.Engine;
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

namespace FtsLib.Index
{
    /// <summary>
    /// FtsLib's public entry point over the SeforimLibrarySearchEngine (tantivy) index instead of
    /// SQLite FTS5: the same members, arguments and results. The engine finds the candidate lines
    /// (every query group present, in index order) and each group's matched terms; everything
    /// after that is FtsLib's own code, unchanged: the query parser, the quoted-phrase check on
    /// the text, the scope rules, and the snippet window (LocateSnippetWindow).
    ///
    /// Positions are FtsLib's: 1-based, in the corpus's result order (the engine numbers the
    /// same lines from 0). Blocks (books) are the corpus's BlocksInResultOrder; a scope is
    /// resolved to blocks through the corpus's BlockScopeKeys, the keys FtsLib writes into
    /// its index, so it selects exactly the lines FtsLib's scope tokens select.
    /// </summary>
    public sealed partial class FtsSeforimIndex
    {
        /// <summary>The file whose presence means a searchable index (the engine's meta file).</summary>
        public const string IndexFileName = "meta.json";
        public const int DefaultContextWords = SnippetDescriptorPipeline.DefaultContextWords;

        /// <summary>The block runs the build stored (block id, first position, count).</summary>
        const string BlockPositionsFileName = "block_positions.txt";

        /// <summary>Each block's scope keys as the build read them from the corpus.</summary>
        const string BlockKeysFileName = "block_keys.txt";

        readonly string _indexPath;
        readonly Func<IFtsCorpus> _openCorpus;
        readonly object _lock = new object();
        SeforimIndex _engine;
        string _engineMeta;   // meta.json stamp the open engine was read at
        Dictionary<long, string[]> _blockKeys;   // scope keys per block, read once

        public FtsSeforimIndex(string indexPath, Func<IFtsCorpus> openCorpus)
        {
            _indexPath = indexPath ?? throw new ArgumentNullException(nameof(indexPath));
            _openCorpus = openCorpus ?? throw new ArgumentNullException(nameof(openCorpus));
        }

        bool IsBuilt => File.Exists(Path.Combine(_indexPath, IndexFileName));

        /// <summary>The engine over the index, reopened when the index was rebuilt.</summary>
        SeforimIndex Engine()
        {
            lock (_lock)
            {
                string meta = Path.Combine(_indexPath, IndexFileName);
                string stamp = File.Exists(meta) ? File.GetLastWriteTimeUtc(meta).Ticks.ToString(CultureInfo.InvariantCulture) : "";
                if (_engine == null)
                {
                    _engine = SeforimIndex.Open(_indexPath);
                    _engineMeta = stamp;
                    _generation++;
                    if (_vectorsPath != null) _engine.OpenVectors(_vectorsPath);
                }
                else if (_engineMeta != stamp)
                {
                    _engine.Reload();
                    _engineMeta = stamp;
                    _generation++;
                }
                return _engine;
            }
        }

        // ── Otzaria's semantic search (its vectors, resolved to lines by the index's chunk keys) ──

        string _vectorsPath;   // Otzaria's vector set, reopened with the engine

        /// <summary>
        /// Off by default: the app's Otzaria search resolves vectors through KitveiHakodesh.Semantic's own chunk-key
        /// store, so the full-text build writes no chunk keys. Only the Rust-vs-C# resolver parity check
        /// (SemanticSearchCheck) turns it on, to search the engine's Rust path below beside the C# one; it goes with
        /// that Rust path once the C# resolver is proven.
        /// </summary>
        public static bool BuildOtzariaChunkKeys { get; set; }

        /// <summary>Opens Otzaria's vector set (read-only) on this index unless it is open already.</summary>
        public void EnsureOtzariaVectors(string path)
        {
            var engine = Engine();
            lock (_lock)
            {
                if (string.Equals(_vectorsPath, path, StringComparison.Ordinal) && ReferenceEquals(engine, _engine)) return;
                engine.OpenVectors(path);
                _vectorsPath = path;
            }
        }

        /// <summary>The open vector set's info JSON ("null" when none is open).</summary>
        public string OtzariaVectorsInfo() => Engine().VectorsInfoJson();

        public void CloseOtzariaVectors()
        {
            lock (_lock)
            {
                _vectorsPath = null;
                _engine?.CloseVectors();
            }
        }

        /// <summary>
        /// Otzaria's semantic search: the best <paramref name="k"/> lines for Otzaria's query vector, best
        /// first. The engine asks for the rows it must read the lines from (Otzaria's text check); the
        /// corpus reads them and the search runs again.
        /// </summary>
        public IReadOnlyList<OtzariaSemanticHit> OtzariaSemanticSearch(float[] vector, int k, ICollection<long> books, CancellationToken ct)
        {
            var engine = Engine();
            var options = new OtzariaSemanticOptions { K = k, Books = books };
            var stats = new OtzariaSearchStats();
            LastOtzariaSearchStats = null;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            for (int round = 0; round < 16; round++)
            {
                ct.ThrowIfCancellationRequested();
                long t0 = sw.ElapsedTicks;
                var found = engine.SemanticSearch(vector, options);
                stats.EngineMs += (sw.ElapsedTicks - t0) * 1000.0 / System.Diagnostics.Stopwatch.Frequency;
                stats.Vectors = found.Vectors; stats.Unmapped = found.Unmapped;
                if (found.NeedRows.Count == 0) { LastOtzariaSearchStats = stats; return found.Hits; }
                stats.Rounds++;
                stats.Rows += found.NeedRows.Count;
                t0 = sw.ElapsedTicks;
                using var corpus = _openCorpus();
                var rows = corpus as IFtsSemanticRowsCorpus
                    ?? throw new InvalidOperationException("the corpus gives no semantic rows (IFtsSemanticRowsCorpus)");
                var read = rows.SemanticRows(found.NeedRows);
                stats.ReadMs += (sw.ElapsedTicks - t0) * 1000.0 / System.Diagnostics.Stopwatch.Frequency;
                t0 = sw.ElapsedTicks;
                engine.AddVectorRows(read);
                stats.AddMs += (sw.ElapsedTicks - t0) * 1000.0 / System.Diagnostics.Stopwatch.Frequency;
            }
            throw new InvalidOperationException("Otzaria's semantic search kept asking for rows");
        }

        /// <summary>Where the last Otzaria semantic search spent its time (diagnostics).</summary>
        public sealed class OtzariaSearchStats
        {
            public int Rounds, Rows;
            public long Vectors, Unmapped;
            public double EngineMs, ReadMs, AddMs;
            public override string ToString() =>
                $"rounds {Rounds}, rows {Rows}, engine {EngineMs:F0} ms, read {ReadMs:F0} ms, add {AddMs:F0} ms, vectors {Vectors}, unmapped {Unmapped}";
        }

        /// <summary>Per thread: the search runs on its caller's thread, so concurrent searches never see each other's.</summary>
        [ThreadStatic] private static OtzariaSearchStats _lastOtzariaSearchStats;
        public static OtzariaSearchStats LastOtzariaSearchStats { get => _lastOtzariaSearchStats; private set => _lastOtzariaSearchStats = value; }

        /// <summary>The library changed: rows read for Otzaria's search are dropped.</summary>
        public void OtzariaLibraryChanged()
        {
            lock (_lock) _engine?.VectorsLibraryChanged();
        }

        void CloseEngine()
        {
            lock (_lock) { _engine?.Dispose(); _engine = null; _engineMeta = null; }
        }

        // ── Block positions ──────────────────────────────────────────

        /// <summary>Each block's (a book's) run of positions, as the build stored it. Null for an
        /// index without them.</summary>
        public Dictionary<long, (long First, long Count)> ReadBlockPositions()
        {
            string path = Path.Combine(_indexPath, BlockPositionsFileName);
            if (!IsBuilt || !File.Exists(path)) return null;
            try
            {
                var blocks = new Dictionary<long, (long First, long Count)>();
                foreach (string line in File.ReadLines(path))
                {
                    var parts = line.Split(' ');
                    if (parts.Length != 3) continue;
                    blocks[long.Parse(parts[0], CultureInfo.InvariantCulture)] =
                        (long.Parse(parts[1], CultureInfo.InvariantCulture), long.Parse(parts[2], CultureInfo.InvariantCulture));
                }
                return blocks.Count > 0 ? blocks : null;
            }
            catch (IOException) { return null; }
            catch (FormatException) { return null; }
        }

        /// <summary>Stores the block positions into an index built before the build wrote them.</summary>
        public void StoreBlockPositions(IReadOnlyList<(long BlockId, long Count)> blocks)
        {
            if (IsBuilt) WriteBlockPositions(blocks);
        }

        void WriteBlockPositions(IReadOnlyList<(long BlockId, long Count)> blocks)
        {
            var sb = new StringBuilder();
            long next = 1;   // positions are 1-based, as FtsLib numbers them
            foreach (var (blockId, count) in blocks)
            {
                sb.Append(blockId.ToString(CultureInfo.InvariantCulture)).Append(' ')
                  .Append(next.ToString(CultureInfo.InvariantCulture)).Append(' ')
                  .Append(count.ToString(CultureInfo.InvariantCulture)).Append('\n');
                next += count;
            }
            string path = Path.Combine(_indexPath, BlockPositionsFileName);
            File.WriteAllText(path + ".tmp", sb.ToString());
            if (File.Exists(path)) File.Delete(path);
            File.Move(path + ".tmp", path);
        }

        // ── Search ────────────────────────────────────────────────────

        /// <summary>A parsed query with its groups' terms (FtsLib's QueryPlan).</summary>
        sealed class QueryPlan
        {
            public SearchSession Session;
            public IReadOnlyList<IReadOnlyCollection<string>> MatchedGroups;
            public int OriginalGroupCount;
            public HashSet<long> Filter;
            public List<PreparedQueryGroups> Phrases;
            public SnippetWindowLocator PhraseLocator;
        }

        /// <summary>
        /// FtsLib's Plan: parse, then each group's terms. A plain literal keeps FtsLib's own list
        /// (the word, its '^' spelling variants, the divine-name spellings: FTS5 matches them
        /// whether or not the index holds them); an expansion (wildcard, fuzzy, grammar) takes
        /// the terms the engine's walk matched, which equal FtsLib's expansions (parity). A group
        /// with no term is skipped, or the whole query matches nothing when it had a real
        /// constraint (FtsLib's hardMiss). Null when nothing can match.
        /// </summary>
        QueryPlan Plan(string query, IEnumerable<long> filterIds, CancellationToken ct, Action<string> onStage,
                       FtsScope scope, long afterPosition, bool noHits)
        {
            if (scope != null && scope.IsEmpty) return null;
            onStage?.Invoke("parse");
            var parsed = QueryParser.Parse(query);
            if (parsed.IsEmpty) return null;

            HashSet<long> filter = null;
            if (filterIds != null)
            {
                filter = new HashSet<long>();
                foreach (long id in filterIds) if (id >= 0) filter.Add(id);
                if (filter.Count == 0) return null;
            }

            List<long> books = null;
            if (scope != null && !scope.IsEverything)
            {
                books = BlocksIn(scope);
                if (books.Count == 0) return null;
            }

            onStage?.Invoke("expand");
            // A query with a quoted phrase is sent as FtsLib parsed it: its words as a plain AND
            // (the phrase is checked on each fetched line, CarriesPhrases), with no quote that
            // would turn on the engine's Otzaria literal-phrase mode (adjacency, across lines).
            var request = ToRequest(QueryParser.QuotedPhrases(query).Count > 0 ? FromParsed(parsed) : query);
            if (books != null) request.Books = books;
            if (afterPosition > 0) request.AfterPosition = afterPosition - 1;
            if (noHits) request.PositionRanges = new List<(long First, long Last)>();
            // a search streams its hits in index order as the engine reads them (FtsLib's
            // FTS5 stream): the first batch does not wait for the last hit
            var session = noHits ? Engine().Search(request, ct) : Engine().SearchStreaming(request, ct);
            bool keep = false;
            try
            {
                var engineGroups = session.GetGroupTerms();
                if (engineGroups.Count != parsed.Groups.Count)
                    throw new InvalidOperationException(
                        $"query groups differ: FtsLib parsed {parsed.Groups.Count}, the engine {engineGroups.Count}");

                var groups = new List<IReadOnlyCollection<string>>(parsed.Groups.Count);
                var expandedOf = new List<IReadOnlyCollection<string>>(parsed.Groups.Count);
                for (int g = 0; g < parsed.Groups.Count; g++)
                {
                    ct.ThrowIfCancellationRequested();
                    var terms = GroupTerms(parsed.Groups[g], engineGroups[g], out bool hardMiss);
                    if (hardMiss) return null;
                    expandedOf.Add(terms);
                    if (terms.Count == 0) continue;
                    groups.Add(terms);
                }
                if (groups.Count == 0) return null;

                List<PreparedQueryGroups> phrases = null;
                foreach (var phrase in parsed.Phrases)
                {
                    var phraseGroups = new List<IReadOnlyCollection<string>>(phrase.Count);
                    foreach (int g in phrase)
                    {
                        if (expandedOf[g].Count == 0) return null;
                        phraseGroups.Add(expandedOf[g]);
                    }
                    (phrases ??= new List<PreparedQueryGroups>()).Add(PreparedQueryGroups.FromGroups(phraseGroups));
                }
                keep = true;
                return new QueryPlan
                {
                    Session = session,
                    MatchedGroups = groups,
                    OriginalGroupCount = parsed.Groups.Count,
                    Filter = filter,
                    Phrases = phrases,
                    PhraseLocator = phrases == null ? null : new SnippetWindowLocator(),
                };
            }
            finally
            {
                if (!keep) session.Dispose();
            }
        }

        /// <summary>One group's terms, FtsLib's ExpandGroup rules (see <see cref="Plan"/>).</summary>
        static List<string> GroupTerms(FtsLib.Search.QueryGroup group, List<string> engineTerms, out bool hardMiss)
        {
            hardMiss = false;
            var seen = new HashSet<string>(StringComparer.Ordinal);
            var list = new List<string>();
            void Add(string term) { if (seen.Add(term)) list.Add(term); }

            if (group.IsSingle && !group.IsWildcard && !group.IsFuzzy && !group.IsGrammar && !group.IsUnindexed)
            {
                Add(group.Pattern);
                if (group.Alternatives[0].ExpandKetiv)
                    foreach (var variant in KetivExpander.Expand(group.Pattern)) Add(variant);
                foreach (var alt in DivineNames.Alternatives(group.Pattern)) Add(alt);
                return list;
            }
            bool anyRealConstraint = false, anyExpansion = false;
            foreach (var alt in group.Alternatives)
            {
                if (alt.IsUnindexed) continue;
                if (alt.IsFuzzy || alt.IsGrammar) { anyRealConstraint = true; anyExpansion = true; continue; }
                if (alt.IsWildcard)
                {
                    anyExpansion = true;
                    if (!IsRejectedWildcard(alt.Pattern)) anyRealConstraint = true;
                    continue;
                }
                anyRealConstraint = true;
                Add(alt.Pattern);
                if (alt.ExpandKetiv)
                    foreach (var variant in KetivExpander.Expand(alt.Pattern)) Add(variant);
                foreach (var d in DivineNames.Alternatives(alt.Pattern)) Add(d);
            }
            // FtsLib's dictionary is quote-free: a quoted index term (geresh / gershayim inside)
            // is the same term as its quote-free form, which is what FtsLib's snippet code matches
            if (anyExpansion)
                foreach (var term in engineTerms) Add(QuoteFree(term));
            if (list.Count == 0 && anyRealConstraint) hardMiss = true;
            return list;
        }

        /// <summary>A term without its quotes (FtsLib's HebrewChars.IsQuote: geresh and
        /// gershayim in every form): FtsLib's dictionary form.</summary>
        static string QuoteFree(string term)
        {
            bool any = false;
            foreach (char c in term) if (FtsLib.Tokenization.HebrewChars.IsQuote(c)) { any = true; break; }
            if (!any) return term;
            var sb = new StringBuilder(term.Length);
            foreach (char c in term) if (!FtsLib.Tokenization.HebrewChars.IsQuote(c)) sb.Append(c);
            return sb.ToString();
        }

        /// <summary>FtsLib's wildcard budget rejection (no real constraint): an FM-shaped
        /// leading-star pattern is always answered; anything else is rejected when its anchor or
        /// optional-character budget fails (HebrewWildcardExpander's pattern-only checks).</summary>
        static bool IsRejectedWildcard(string pattern)
        {
            if (pattern.IndexOf('?') < 0 && pattern.StartsWith("*", StringComparison.Ordinal))
            {
                string core = pattern.Trim('*');
                if (core.Length >= HebrewWildcardExpander.MinAnchorLength && core.IndexOf('*') < 0) return false;
            }
            HebrewWildcardExpander.Expand(pattern, Array.Empty<SegmentHandle>(), out bool rejected);
            return rejected;
        }

        /// <summary>The engine request: FtsLib's word rules (quotes ignored, FtsLib's spelling
        /// variants on '^' words), no snippet filter (LocateSnippetWindow applies them).</summary>
        static SearchOptions ToRequest(string query)
        {
            var request = new SearchOptions(FtsQuerySyntax.Terms(query))
            {
                IgnoreQuotes = true,
                KtivRules = KtivRules.FtsLib,
                // FtsLib's expansion cap (its static setting; the default is 2000 like the engine's).
                // FtsLib's fuzzy cap is a separate static (FuzzyExpander), equal by default; the engine
                // has one cap for every kind, so a host setting the two apart is not followed.
                MaxExpandedTerms = HebrewWildcardExpander.MaxExpandedTerms,
            };
            return request;
        }

        /// <summary>FtsLib's parse written back as an engine query, one token per word, '|'
        /// between a group's alternatives: a literal as its pattern (quotes and marks already
        /// gone, a quoted phrase's operators dropped), a wildcard with its '*' / '?', fuzzy with
        /// '~N', grammar with its '%' sides, '^' for spelling variants.</summary>
        static string FromParsed(ParsedQuery parsed)
        {
            var sb = new StringBuilder();
            foreach (var group in parsed.Groups)
            {
                if (sb.Length > 0) sb.Append(' ');
                for (int a = 0; a < group.Alternatives.Count; a++)
                {
                    var alt = group.Alternatives[a];
                    if (a > 0) sb.Append(" | ");
                    if (alt.ExpandKetiv) sb.Append('^');
                    if (alt.GrammarExpandPrefixes) sb.Append('%');
                    sb.Append(alt.Pattern);
                    if (alt.GrammarExpandSuffixes) sb.Append('%');
                    if (alt.IsFuzzy) sb.Append('~').Append(alt.FuzzyDistance.ToString(CultureInfo.InvariantCulture));
                }
            }
            return sb.ToString();
        }

        /// <summary>The blocks (books) a scope takes, by FtsLib's scope rules over the corpus's
        /// BlockScopeKeys: a block is in when any clause takes it (its key, or every block for a
        /// null key, minus the clause's Except keys), it carries one of RequireAny's keys when
        /// that is set, and no Without scope takes it (one level deep).</summary>
        List<long> BlocksIn(FtsScope scope)
        {
            var keysOf = BlockKeys();
            var result = new List<long>();
            foreach (var entry in keysOf)
            {
                var keys = entry.Value;
                if (!Takes(scope, keys)) continue;
                bool without = false;
                foreach (var w in scope.Without)
                    if (w.IsEverything || Takes(w, keys)) { without = true; break; }
                if (!without) result.Add(entry.Key);
            }
            return result;
        }

        static bool Takes(FtsScope scope, string[] keys)
        {
            bool any = false;
            foreach (var clause in scope.AnyOf)
            {
                if (clause.Key != null && Array.IndexOf(keys, clause.Key) < 0) continue;
                bool excepted = false;
                foreach (string e in clause.Except)
                    if (Array.IndexOf(keys, e) >= 0) { excepted = true; break; }
                if (!excepted) { any = true; break; }
            }
            if (!any) return false;
            if (scope.RequireAny == null) return true;
            foreach (string k in scope.RequireAny)
                if (Array.IndexOf(keys, k) >= 0) return true;
            return false;
        }

        /// <summary>Every block in the corpus's result order with its scope keys (a block
        /// without keys carries none), read once.</summary>
        Dictionary<long, string[]> BlockKeys()
        {
            lock (_lock)
            {
                if (_blockKeys != null) return _blockKeys;
                // the keys the build stored (FtsLib bakes them into its index the same way);
                // an index built without them reads them from the corpus
                var map = ReadBlockKeys();
                if (map == null)
                    using (var corpus = _openCorpus()) map = BlockKeysOf(corpus);
                return _blockKeys = map;
            }
        }

        /// <summary>Every block in the corpus's result order with its scope keys (a block
        /// without keys carries none).</summary>
        static Dictionary<long, string[]> BlockKeysOf(IFtsCorpus corpus)
        {
            var map = new Dictionary<long, string[]>();
            var ordered = corpus as IFtsOrderedCorpus;
            var keys = (corpus as IFtsScopedCorpus)?.BlockScopeKeys();
            if (ordered != null)
                foreach (var (blockId, _) in ordered.BlocksInResultOrder())
                    map[blockId] = keys != null && keys.TryGetValue(blockId, out var k) ? k.ToArray() : Array.Empty<string>();
            if (keys != null)
                foreach (var kv in keys)
                    if (!map.ContainsKey(kv.Key)) map[kv.Key] = kv.Value.ToArray();
            return map;
        }

        /// <summary>The block scope keys the build stored, one line per block: its id, then its
        /// keys, space-separated. Null when the index has none.</summary>
        Dictionary<long, string[]> ReadBlockKeys()
        {
            string path = Path.Combine(_indexPath, BlockKeysFileName);
            if (!File.Exists(path)) return null;
            try
            {
                var map = new Dictionary<long, string[]>();
                foreach (string line in File.ReadLines(path))
                {
                    var parts = line.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length == 0) continue;
                    var keys = new string[parts.Length - 1];
                    Array.Copy(parts, 1, keys, 0, keys.Length);
                    map[long.Parse(parts[0], CultureInfo.InvariantCulture)] = keys;
                }
                return map;
            }
            catch (IOException) { return null; }
            catch (FormatException) { return null; }
        }

        void WriteBlockKeys(Dictionary<long, string[]> map)
        {
            var sb = new StringBuilder();
            foreach (var kv in map)
            {
                sb.Append(kv.Key.ToString(CultureInfo.InvariantCulture));
                foreach (string k in kv.Value) sb.Append(' ').Append(k);
                sb.Append('\n');
            }
            string path = Path.Combine(_indexPath, BlockKeysFileName);
            File.WriteAllText(path + ".tmp", sb.ToString());
            if (File.Exists(path)) File.Delete(path);
            File.Move(path + ".tmp", path);
        }

        /// <param name="batchSizeAt">The caller's batch plan: ids fetched as batch number n.</param>
        /// <param name="withPlacement">True: a placed corpus fills each result's placement in the
        /// content read; false: the text only.</param>
        /// <param name="afterPosition">Resume: only positions strictly after this one (0 = all).</param>
        /// <param name="scope">The part of the index to look in. Null = all of it.</param>
        /// <param name="skipPositions">Positions the caller already holds: skipped before any
        /// fetch or check.</param>
        public IEnumerable<SearchResult> Search(string query, int cap = 0,
                                                IEnumerable<long> filterIds = null, CancellationToken ct = default,
                                                Action<string> onStage = null, Func<int, int> batchSizeAt = null,
                                                bool withPlacement = true, long afterPosition = 0, FtsScope scope = null,
                                                FtsPositionSet skipPositions = null)
        {
            if (!IsBuilt) yield break;
            var plan = Plan(query, filterIds, ct, onStage, scope, afterPosition, noHits: false);
            if (plan == null) yield break;
            using var session = plan.Session;
            onStage?.Invoke("lookup");
            var prepared = PreparedQueryGroups.FromGroups(plan.MatchedGroups);

            IFtsCorpus corpus = null;   // opened on the first hit
            try
            {
                int batchIndex = 0;
                int batchSize = Math.Max(1, batchSizeAt?.Invoke(batchIndex) ?? DefaultContentBatch);
                var batch = new List<long>(batchSize);
                var positions = new List<long>(batchSize);
                int taken = 0;
                int page = 256;   // grows as the stream goes: small first, so the first batch comes at once
                for (long offset = 0; ; offset += page, page = Math.Min(page * 2, 65536))
                {
                    ct.ThrowIfCancellationRequested();
                    if (offset + page > session.HitCount) session.Pull(offset + page);
                    if (offset >= session.HitCount) break;
                    foreach (var hit in session.GetHits(offset, page))
                    {
                        long position = hit.Position + 1;
                        if (plan.Filter != null && !plan.Filter.Contains(hit.LineId)) continue;
                        if (skipPositions != null && skipPositions.Contains(position)) continue;
                        batch.Add(hit.LineId);
                        positions.Add(position);
                        bool capReached = cap > 0 && ++taken >= cap;
                        if (batch.Count < batchSize && !capReached) continue;
                        if (corpus == null) onStage?.Invoke("fetch");
                        corpus ??= _openCorpus();
                        foreach (var result in Fetch(corpus, batch, positions, plan, prepared, withPlacement, ct)) yield return result;
                        batch.Clear();
                        positions.Clear();
                        if (capReached) yield break;
                        batchSize = Math.Max(1, batchSizeAt?.Invoke(++batchIndex) ?? DefaultContentBatch);
                    }
                }
                if (batch.Count > 0)
                {
                    if (corpus == null) onStage?.Invoke("fetch");
                    corpus ??= _openCorpus();
                    foreach (var result in Fetch(corpus, batch, positions, plan, prepared, withPlacement, ct)) yield return result;
                }
            }
            finally { corpus?.Dispose(); }
        }

        /// <summary>FtsLib's default content batch (the FTS5 engine's DefaultContentBatchSize).</summary>
        const int DefaultContentBatch = 256;

        /// <summary>The given lines checked against the query as a search checks its matches, no
        /// index walk over lines: their text is fetched and phrases are checked; the caller's
        /// snippet locate decides the rest. Results in the given order; a line the corpus lacks
        /// is absent.</summary>
        public IEnumerable<SearchResult> EvaluateLines(string query, IReadOnlyList<long> lineIds, CancellationToken ct = default)
        {
            if (!IsBuilt) yield break;
            var plan = Plan(query, null, ct, null, null, 0, noHits: true);
            if (plan == null) yield break;
            using var session = plan.Session;
            if (lineIds.Count == 0) yield break;
            var prepared = PreparedQueryGroups.FromGroups(plan.MatchedGroups);
            using var corpus = _openCorpus();
            foreach (var result in Fetch(corpus, new List<long>(lineIds), null, plan, prepared, false, ct))
                yield return result;
        }

        public IEnumerable<long> SearchIds(string query, IEnumerable<long> filterIds = null, CancellationToken ct = default)
        {
            if (!IsBuilt) yield break;
            var plan = Plan(query, filterIds, ct, null, null, 0, noHits: false);
            if (plan == null) yield break;
            using var session = plan.Session;
            foreach (var hit in session.AllHits())
            {
                ct.ThrowIfCancellationRequested();
                if (plan.Filter == null || plan.Filter.Contains(hit.LineId)) yield return hit.LineId;
            }
        }

        static IEnumerable<SearchResult> Fetch(IFtsCorpus corpus, List<long> ids, List<long> positions, QueryPlan plan,
                                               PreparedQueryGroups prepared, bool withPlacement, CancellationToken ct)
        {
            if (ids.Count == 0) yield break;
            var byId = new Dictionary<long, (string Content, string Title, FtsDocumentPlacement Placement)>(ids.Count);
            if (withPlacement && corpus is IFtsPlacedCorpus placed)
                foreach (var (lineId, content, placement) in placed.FetchPlacedDocuments(ids))
                    byId[lineId] = (content, "", placement);
            else
                foreach (var (lineId, content, bookTitle) in corpus.FetchDocuments(ids))
                    byId[lineId] = (content, bookTitle, default);
            for (int i = 0; i < ids.Count; i++)
            {
                ct.ThrowIfCancellationRequested();
                long lineId = ids[i];
                if (byId.TryGetValue(lineId, out var row) && CarriesPhrases(plan, row.Content))
                    yield return new SearchResult(lineId, row.Title, row.Content, plan.MatchedGroups, plan.OriginalGroupCount, prepared, row.Placement)
                    { IndexPosition = positions?[i] ?? 0 };
            }
        }

        static bool CarriesPhrases(QueryPlan plan, string content)
        {
            if (plan.Phrases == null) return true;
            foreach (var phrase in plan.Phrases)
                if (!plan.PhraseLocator.ContainsPhrase(content, phrase)) return false;
            return true;
        }

        /// <summary>
        /// Substring candidates inside blocks of positions (FtsLib's 1-based rowids), as
        /// (range, position, line id): every query word cut into the indexer's terms, each term
        /// the group of EVERY dictionary term containing it; lines holding all groups inside the
        /// ranges, in FtsLib's order (fewer than 16 ranges: range by range, each ascending; more:
        /// one ascending pass, each row given to the first range by start not ending before it).
        /// Null whenever the index cannot answer exactly (incomplete build, no FM sidecar, a
        /// fragment over <paramref name="maxTermsPerFragment"/> terms, or more lines inside the
        /// ranges than <paramref name="maxHits"/> - checked on the engine's hit count before any
        /// hit is read): the caller scans.
        /// </summary>
        public List<(int Range, long Position, long LineId)> FindSubstringCandidates(
            string query, IReadOnlyList<(long First, long Last)> ranges, int maxTermsPerFragment, CancellationToken ct = default,
            long maxHits = long.MaxValue)
        {
            if (!IsBuilt) return null;
            var state = ReadBuildState();
            if (state == null || !state.Complete) return null;
            var engineRanges = new List<(long First, long Last)>(ranges.Count);
            foreach (var (first, last) in ranges)
                if (last >= 1 && last >= first) engineRanges.Add((Math.Max(first, 1) - 1, last - 1));
            // the substring is plain text, no syntax: one literal word per whitespace part
            var words = (query ?? "").Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
            var options = new SearchOptions(words.Select(w => new WordSpec(w)))
            {
                Substring = true,
                DeclineOverCap = true,
                MaxExpandedTerms = maxTermsPerFragment,
                PositionRanges = engineRanges,
            };
            using var session = Engine().Search(options, ct);
            if (session.GetInfo().Declined) return null;
            // Too many candidates: the caller reads the whole range faster - decline before reading them.
            if (session.HitCount > maxHits) return null;
            var positions = new List<(long Position, long LineId)>((int)Math.Min(session.HitCount, int.MaxValue));
            for (long offset = 0; offset < session.HitCount; offset += 65536)
            {
                ct.ThrowIfCancellationRequested();
                foreach (var hit in session.GetHits(offset, 65536)) positions.Add((hit.Position + 1, hit.LineId));
            }
            positions.Sort((a, b) => a.Position.CompareTo(b.Position));
            var found = new List<(int, long, long)>();
            const int ManyRanges = 16;
            if (ranges.Count < ManyRanges)
            {
                for (int range = 0; range < ranges.Count; range++)
                {
                    int at = LowerBound(positions, ranges[range].First);
                    for (int i = at; i < positions.Count && positions[i].Position <= ranges[range].Last; i++)
                        found.Add((range, positions[i].Position, positions[i].LineId));
                }
                return found;
            }
            var order = new int[ranges.Count];
            for (int i = 0; i < order.Length; i++) order[i] = i;
            Array.Sort(order, (a, b) => ranges[a].First.CompareTo(ranges[b].First));
            int cursor = 0;
            foreach (var (position, lineId) in positions)
            {
                while (cursor < order.Length && ranges[order[cursor]].Last < position) cursor++;
                if (cursor == order.Length) break;
                if (ranges[order[cursor]].First <= position) found.Add((order[cursor], position, lineId));
            }
            return found;
        }

        static int LowerBound(List<(long Position, long LineId)> sorted, long value)
        {
            int lo = 0, hi = sorted.Count;
            while (lo < hi)
            {
                int mid = (lo + hi) >> 1;
                if (sorted[mid].Position < value) lo = mid + 1; else hi = mid;
            }
            return lo;
        }

        // ── Snippet windows (FtsLib's own, unchanged) ────────────────

        public SnippetDescriptor LocateSnippetWindow(SearchResult result, bool requireOrdered = false,
                                                     int contextWords = DefaultContextWords,
                                                     int maxWordDistance = int.MaxValue,
                                                     SnippetMatchMode matchMode = SnippetMatchMode.BestWindow)
        {
            if (result == null || result.MatchedGroups.Count == 0) return SnippetDescriptor.NoMatch;
            var prepared = result.Prepared ?? PreparedQueryGroups.FromGroups(result.MatchedGroups);
            return SnippetDescriptorPipeline.Locate(result.Content, prepared, requireOrdered, result.OriginalGroupCount, contextWords, maxWordDistance, matchMode);
        }

        public static int[] FindAllMatches(string text, IReadOnlyList<string> words, bool phrase = false,
                                           bool ignoreQuotes = false, bool matchMarks = false)
            => SnippetDescriptorPipeline.FindAllMatches(text, words, phrase, ignoreQuotes, matchMarks);

        public Dictionary<long, (string Prev, string Next)> FetchNeighborContext(IReadOnlyList<long> lineIds, int radius)
        {
            var neighbours = new Dictionary<long, (string Prev, string Next)>();
            if (lineIds == null || lineIds.Count == 0 || radius <= 0) return neighbours;
            using var corpus = _openCorpus();
            foreach (var entry in corpus.FetchNeighbourText(lineIds, radius))
                neighbours[entry.Key] = (entry.Value.Previous, entry.Value.Next);
            return neighbours;
        }

        // ── Build ─────────────────────────────────────────────────────

        public long CountLines()
        {
            using var corpus = _openCorpus();
            return corpus.CountDocuments();
        }

        /// <summary>The build watermark the engine keeps with every commit.</summary>
        sealed class BuildState
        {
            public long LastLineId, LinesDone, TotalLines;
            public bool Complete;

            public string Serialize() => string.Join(" ",
                "ftslib-build", LastLineId.ToString(CultureInfo.InvariantCulture), LinesDone.ToString(CultureInfo.InvariantCulture),
                TotalLines.ToString(CultureInfo.InvariantCulture), Complete ? "1" : "0");

            public static BuildState Parse(string payload)
            {
                if (string.IsNullOrEmpty(payload)) return null;
                var p = payload.Split(' ');
                if (p.Length != 5 || p[0] != "ftslib-build") return null;
                return new BuildState
                {
                    LastLineId = long.Parse(p[1], CultureInfo.InvariantCulture),
                    LinesDone = long.Parse(p[2], CultureInfo.InvariantCulture),
                    TotalLines = long.Parse(p[3], CultureInfo.InvariantCulture),
                    Complete = p[4] == "1",
                };
            }
        }

        BuildState ReadBuildState()
        {
            if (!IsBuilt) return null;
            try { return BuildState.Parse(Engine().GetInfo().Payload); }
            catch (SeforimEngineException) { return null; }
        }

        /// <summary>Where an interrupted build stopped: last committed line, the corpus size it
        /// recorded, and how many lines were done. All 0 when there is nothing to resume.</summary>
        public void GetResumeState(out long lineId, out long totalLines, out long resumeOffset)
        {
            lineId = 0; totalLines = 0; resumeOffset = 0;
            var state = ReadBuildState();
            if (state == null || state.Complete) return;
            lineId = state.LastLineId;
            totalLines = state.TotalLines;
            resumeOffset = state.LinesDone;
        }

        public void DeleteBuildProgressFile() { }

        public static bool IsBuildInProgress(string indexPath) => IndexWriteLock.IsHeld(indexPath);

        sealed class CorpusChangedException : Exception
        {
            public CorpusChangedException(string message) : base(message) { }
        }

        /// <summary>
        /// Builds (or resumes) the index under FtsLib's write lock, so IsBuildInProgress and
        /// concurrent builders behave as with FtsLib. <paramref name="onProgress"/> counts lines
        /// of THIS session; <paramref name="onFlush"/> fires after every committed batch and every
        /// refresh (new lines searchable, not yet durable). The
        /// final phase (merge into one segment, then the FM sidecar) reports through
        /// <paramref name="onMergeProgress"/> as (0, 2), (1, 2), (2, 2), at normal priority.
        /// <paramref name="resumeOffset"/> and <paramref name="forceMergeOnComplete"/> are accepted
        /// for signature compatibility. True when the index is complete (also when it already was).
        /// </summary>
        public bool BuildIndex(int limit = 0, Action<long> onProgress = null, Action onFlush = null,
                               long totalLines = 0, long resumeOffset = 0, bool forceMergeOnComplete = false,
                               CancellationToken ct = default, bool backgroundPriority = false,
                               Action<int, int> onMergeProgress = null)
        {
            Directory.CreateDirectory(_indexPath);
            using (new IndexWriteLock(_indexPath))
            using (BackgroundPriorityScope.EnterIf(backgroundPriority))
            {
                DeleteFts5Files();
                var state = ReadBuildState();
                if (state != null && state.Complete) return true;   // let the caller stamp it
                try
                {
                    BuildLines(state, limit, onProgress, onFlush, ct);
                }
                catch (CorpusChangedException ex)
                {
                    // Resuming would index some lines twice and skip others. Start over.
                    FtsLog.Write("FtsSeforimIndex", "rebuilding from scratch: " + ex.Message);
                    BuildLines(null, limit, onProgress, onFlush, ct);
                }
                ct.ThrowIfCancellationRequested();
                onMergeProgress?.Invoke(0, 2);
                using (BackgroundPriorityScope.Suspend())
                {
                    using (var writer = Engine().OpenWriter()) writer.MergeAndClose();
                    Engine().Reload();
                    onMergeProgress?.Invoke(1, 2);
                    Engine().BuildFmSidecar();
                }
                var done = ReadBuildState() ?? new BuildState();
                done.Complete = true;
                using (var writer = Engine().OpenWriter()) writer.Commit(done.Serialize());
                Engine().Reload();
                onMergeProgress?.Invoke(2, 2);
            }
            return true;
        }

        /// <summary>The SQLite FTS5 index files of FtsLib's own engine, left in the folder by an
        /// earlier version: deleted before the first build (FtsLib's DeleteIndexFiles list).</summary>
        void DeleteFts5Files()
        {
            foreach (string name in new[] { "lines.fts5.db", "lines.fts5.db-wal", "lines.fts5.db-shm",
                                            "terms.db", "terms.dat", "terms.dat.tri", "terms.fmi" })
            {
                string f = Path.Combine(_indexPath, name);
                if (File.Exists(f)) File.Delete(f);
            }
            string building = Path.Combine(_indexPath, "building");
            if (Directory.Exists(building)) Directory.Delete(building, recursive: true);
        }

        /// <summary>A new empty engine index in the folder. The engine's Create empties the folder
        /// it is given, which would take the host's files with it (Core's stamps, FtsLib's held
        /// write lock): the index is created in an empty subfolder and its files moved up.</summary>
        void CreateEngineIndex()
        {
            string fresh = Path.Combine(_indexPath, "creating.tmp");
            if (Directory.Exists(fresh)) Directory.Delete(fresh, recursive: true);
            Directory.CreateDirectory(fresh);
            using (SeforimIndex.Create(fresh, new IndexOptions { Positions = false })) { }
            if (Directory.GetDirectories(fresh).Length > 0)
                throw new InvalidOperationException("the engine created a subfolder: moving its files up would lose it");
            // meta.json last: the folder is an index or not one at every point of the move
            foreach (string f in Directory.GetFiles(fresh).OrderBy(f => Path.GetFileName(f) == IndexFileName))
            {
                string target = Path.Combine(_indexPath, Path.GetFileName(f));
                if (File.Exists(target)) File.Delete(target);
                File.Move(f, target);
            }
            Directory.Delete(fresh, recursive: true);
        }

        /// <summary>The engine's own files only (its meta files, lock files, segment files named
        /// by a 32-hex segment id, the block runs): the host's files in the folder (Core's stamps,
        /// FtsLib's write lock) stay.</summary>
        void DeleteEngineFiles()
        {
            foreach (string f in Directory.GetFiles(_indexPath))
            {
                string name = Path.GetFileName(f);
                string stem = name.IndexOf('.') is int dot && dot > 0 ? name.Substring(0, dot) : name;
                bool segment = stem.Length == 32 && stem.All(Uri.IsHexDigit);
                if (segment || name == IndexFileName || name == ".managed.json" || name == "engine_options.json" || name == "background_merge.json" || name == "chunk_keys.json" || name.StartsWith(".tantivy", StringComparison.Ordinal)
                    || name == BlockPositionsFileName || name == BlockPositionsFileName + ".tmp"
                    || name == BlockKeysFileName || name == BlockKeysFileName + ".tmp")
                    File.Delete(f);
            }
        }

        /// <summary>Lines per commit: a committed batch is what a resumed build keeps.</summary>
        const int LinesPerCommit = 1_000_000;
        const int ProgressEvery = 1000;
        /// <summary>Refreshes (search before the commit): one early in each run so the first
        /// lines are searchable at once, then every LinesPerRefresh. A quarter of a commit, so
        /// a batch is cut into four equal segments that the build's merge ladder (four
        /// same-level neighbours) folds into one. The early refresh leaves one small segment
        /// (20k lines) that joins no ladder run; the final merge folds it in.</summary>
        const int FirstRefreshAt = 20_000;
        const int LinesPerRefresh = LinesPerCommit / 4;

        void BuildLines(BuildState state, int limit, Action<long> onProgress, Action onFlush, CancellationToken ct)
        {
            bool resume = state != null && !state.Complete && state.LinesDone > 0;
            if (!resume)
            {
                CloseEngine();
                lock (_lock) _blockKeys = null;
                DeleteEngineFiles();
                CreateEngineIndex();
                using var c = _openCorpus();
                state = new BuildState { TotalLines = c.CountDocuments() };
            }

            using var corpus = _openCorpus();
            var ordered = corpus as IFtsOrderedCorpus
                ?? throw new InvalidOperationException("the corpus must give its lines in result order (IFtsOrderedCorpus)");
            var blocks = ordered.BlocksInResultOrder();
            if (!resume)
            {
                WriteBlockPositions(blocks);
                WriteBlockKeys(BlockKeysOf(corpus));
            }

            // The block of each position, walked alongside the line stream.
            int block = -1;
            long left = 0, skipBlocks = resume ? state.LinesDone - 1 : 0;
            long BlockOfNext()
            {
                while (left == 0)
                {
                    block++;
                    if (block >= blocks.Count) return 0;
                    left = blocks[block].Count;
                }
                left--;
                return blocks[block].BlockId;
            }
            for (long i = 0; i < skipBlocks; i++) BlockOfNext();

            using var writer = Engine().OpenWriter();
            long skip = resume ? state.LinesDone - 1 : 0;
            bool verifyFirst = resume, sawFirst = false;
            long session = 0;
            int sinceCommit = 0;
            bool refreshFailed = false;
            var semanticRows = BuildOtzariaChunkKeys ? corpus as IFtsSemanticRowsCorpus : null;
            long keyedBook = long.MinValue;
            foreach (var (id, text) in ordered.ReadDocumentsInResultOrder(skip, ct))
            {
                ct.ThrowIfCancellationRequested();
                if (verifyFirst)
                {
                    verifyFirst = false;
                    sawFirst = true;
                    BlockOfNext();
                    if (id != state.LastLineId)
                        throw new CorpusChangedException($"position {state.LinesDone} was line {state.LastLineId}, now line {id}");
                    continue;
                }
                if (limit > 0 && session >= limit) break;
                long bookId = BlockOfNext();
                if (semanticRows != null && bookId != keyedBook)
                {
                    // Otzaria's chunk keys (its vectors' map to lines): the book's raw rows before
                    // its lines; a resumed build keys its first book again.
                    keyedBook = bookId;
                    var rows = semanticRows.SemanticRowsOfBook(bookId);
                    if (rows != null && rows.Count > 0) writer.BookChunkKeys(rows);
                }
                writer.Add(new LineDocument { LineId = id, Position = state.LinesDone, BookId = bookId, Text = text ?? "" });
                state.LinesDone++;
                state.LastLineId = id;
                session++;
                if (session % ProgressEvery == 0) onProgress?.Invoke(session);
                if (++sinceCommit >= LinesPerCommit)
                {
                    writer.Commit(state.Serialize());
                    sinceCommit = 0;
                    // a commit lets go of the chunk keys of lines not added yet (the engine's
                    // ChunkColumns::after_commit): the book under way is keyed again at its next line
                    keyedBook = long.MinValue;
                    onFlush?.Invoke();
                }
                else if (!refreshFailed && (session == FirstRefreshAt || sinceCommit % LinesPerRefresh == 0))
                {
                    // Near-real-time: the lines added so far become searchable now,
                    // without a commit (a resumed build still keeps only committed batches).
                    // Optional: a failed refresh is logged, refreshing stops for this run and
                    // the build goes on; the commit reports a real write error.
                    bool refreshed = false;
                    try
                    {
                        writer.Refresh();
                        refreshed = true;
                    }
                    catch (Exception e) when (e is not OperationCanceledException)
                    {
                        refreshFailed = true;
                        FtsLog.Write("FtsSeforimIndex", $"refresh at {state.LinesDone:N0} lines failed, build goes on without refreshing: {e}");
                    }
                    if (refreshed) onFlush?.Invoke();
                }
            }
            if (resume && !sawFirst)
                throw new CorpusChangedException($"the corpus has fewer than {state.LinesDone} lines");
            writer.Commit(state.Serialize());
            onFlush?.Invoke();
            onProgress?.Invoke(session);
        }
    }
}
