using FtsLib.Indexing;
using FtsLib.Search;
using FtsLib.SeforimDb;
using FtsLib.Snippets;
using KitveiHakodesh.Search;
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
    public sealed partial class FtsSeforimIndex : IDisposable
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
        readonly bool _readOnly;
        readonly string _updateOwner;
        readonly object _lock = new object();
        SeforimIndex _engine;
        string _engineMeta;   // meta.json stamp the open engine last saw
        readonly System.Diagnostics.Stopwatch _sinceChangeCheck = new System.Diagnostics.Stopwatch();
        Dictionary<long, string[]> _blockKeys;   // scope keys per block, read once
        int _blockKeysGeneration;   // bumped when they are dropped: a read begun before is not kept
        readonly object _blockKeysLock = new object();

        /// <summary>How often <see cref="Engine"/> asks the engine whether another handle or process
        /// committed (the engine's ReloadIfChanged: a cheap compare of meta.json with the snapshot).
        /// A meta.json write seen sooner reloads at once.</summary>
        static readonly TimeSpan ChangeCheckEvery = TimeSpan.FromSeconds(2);

        /// <param name="indexPath">The index directory.</param>
        /// <param name="openCorpus">Opens the corpus the index is built from (one per operation).</param>
        /// <param name="readOnly">The folder belongs to another program: opened read-only (the
        /// engine's OpenReadOnly: no writer, no merge, no sidecar build, no lock file); building
        /// and resetting throw.</param>
        /// <param name="updateOwner">This program's name, shown to another program that finds the
        /// folder's update lock held by this one (the engine's UpdateLock owner).</param>
        public FtsSeforimIndex(string indexPath, Func<IFtsCorpus> openCorpus, bool readOnly = false, string updateOwner = "FtsLib")
        {
            _indexPath = indexPath ?? throw new ArgumentNullException(nameof(indexPath));
            _openCorpus = openCorpus ?? throw new ArgumentNullException(nameof(openCorpus));
            _readOnly = readOnly;
            _updateOwner = updateOwner ?? "";
        }

        bool IsBuilt => File.Exists(Path.Combine(_indexPath, IndexFileName));

        /// <summary>The folder is built by another program's builder (Otzaria's index): its commit payload is not
        /// FtsLib's build state, and a finished build is taken as given (the host checks it before searching).</summary>
        public bool ExternalFormat { get; set; }

        /// <summary>Indexes searched with this one as ONE index (the engine's peers, <c>SeforimIndex.AttachPeers</c>):
        /// opened read-only with it, closed after it. Each has this index's options and fields, and ids and
        /// positions of its own. Set before the first use.</summary>
        public IReadOnlyList<string> PeerFolders { get; set; }
        List<SharedSeforimIndex> _peers;

        bool _positions;   // the open engine's index stores word positions

        /// <summary>The index stores word positions (Otzaria's format). Then the engine decides each hit's word
        /// distance, order and phrases from the positions (no line text is read to check them) and a hit's
        /// snippet window comes from its positions (<see cref="WindowsFromPositions"/>); without positions
        /// FtsLib checks the fetched text, as always.</summary>
        public bool HasPositions
        {
            get
            {
                if (!IsBuilt) return false;
                Engine();
                lock (_lock) return _positions;
            }
        }

        /// <summary>The host's provenance of the corpus (for Kitvei HaKodesh: the library's content
        /// fingerprint, which names its version). Every commit of a build carries it in its payload,
        /// so whoever opens the index - this program later, or another program sharing the folder -
        /// can compare it with its own before trusting the index (<see cref="CommittedRecord"/>). A
        /// resume continues only a build of the same source; null = not recorded, not compared.</summary>
        public string SourceStamp { get; set; }

        /// <summary>Raised after a reload that brought a commit made through another handle or another
        /// process (never this handle's own commits), with that commit's record. Called outside every
        /// lock. A commit that changes only the payload (a build's last, completing one) moves no
        /// segment and raises nothing.</summary>
        public event Action<CommitRecord> CommittedElsewhere;

        /// <summary>The engine over the index, opened on first use. Before handing it out, follows
        /// other handles' and processes' commits: at once when meta.json was written, else every
        /// <see cref="ChangeCheckEvery"/> (the engine's ReloadIfChanged).</summary>
        SeforimIndex Engine()
        {
            SeforimIndex engine;
            bool elsewhere = false;
            lock (_lock)
            {
                string meta = Path.Combine(_indexPath, IndexFileName);
                string stamp = File.Exists(meta) ? File.GetLastWriteTimeUtc(meta).Ticks.ToString(CultureInfo.InvariantCulture) : "";
                if (_engine == null)
                {
                    _engine = _readOnly ? SeforimIndex.OpenReadOnly(_indexPath) : SeforimIndex.Open(_indexPath);
                    _positions = _engine.GetInfo().Positions;
                    if (PeerFolders != null && PeerFolders.Count > 0)
                    {
                        // one search over the index and its peers (one union of segments)
                        _peers = new List<SharedSeforimIndex>(PeerFolders.Count);
                        foreach (string folder in PeerFolders) _peers.Add(SharedSeforimIndex.OpenReadOnly(folder));
                        _engine.AttachPeers(_peers);
                    }
                    _engineMeta = stamp;
                    _sinceChangeCheck.Restart();
                    _generation++;
                }
                else if (_engineMeta != stamp || _sinceChangeCheck.Elapsed >= ChangeCheckEvery)
                {
                    _sinceChangeCheck.Restart();
                    // This handle's own commits reloaded its reader already: a change here is
                    // another handle's or process's.
                    try
                    {
                        elsewhere = _engine.ReloadIfChanged();
                        if (elsewhere) { DropBlockKeys(); _positions = _engine.GetInfo().Positions; }   // another build: its block table, read again
                        if (elsewhere || _engineMeta != stamp) _generation++;
                        _engineMeta = stamp;
                    }
                    catch (SeforimEngineException e)
                    {
                        // The snapshot in hand still answers; the next search asks again.
                        FtsLog.Write("FtsSeforimIndex", "checking for other programs' commits failed, keeping the current snapshot: " + e.Message);
                    }
                }
                engine = _engine;
            }
            if (elsewhere)
            {
                var handlers = CommittedElsewhere;
                if (handlers != null) handlers(RecordOf(engine));
            }
            return engine;
        }

        void CloseEngine()
        {
            lock (_lock)
            {
                _engine?.Dispose();
                _engine = null;
                _engineMeta = null;
                // after the index they are attached to
                if (_peers != null) foreach (var peer in _peers) peer.Dispose();
                _peers = null;
            }
        }

        /// <summary>Closes the engine (its files and the engine's shared open lock). Call it once
        /// nothing searches through this object any more; a later use opens it again.</summary>
        public void Dispose() => CloseEngine();

        /// <summary>The index's last commit as this handle sees it (<see cref="CommitRecord"/>); null
        /// when there is no index.</summary>
        public CommitRecord CommittedRecord() => IsBuilt ? RecordOf(Engine()) : null;

        static CommitRecord RecordOf(SeforimIndex engine)
        {
            IndexInfo info = engine.GetInfo();
            var state = BuildState.Parse(info.Payload);
            return new CommitRecord(state != null, state?.Complete == true, state?.Source, info.NumLines);
        }

        /// <summary>Whether the index as this handle sees it holds any line (a commit): what
        /// "searchable" means. An index just emptied for a rebuild holds none.</summary>
        public bool HasLines()
        {
            if (!IsBuilt) return false;
            try { return Engine().GetInfo().NumLines > 0; }
            catch (SeforimEngineException) { return false; }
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

        /// <summary>Stores the block positions into an index built before the build wrote them.
        /// Under the update lock, and only into a finished build (another program sharing the folder
        /// may have emptied it, or be building it, meanwhile); skipped when the folder is busy: the
        /// next engine works them out again.</summary>
        public void StoreBlockPositions(IReadOnlyList<(long BlockId, long Count)> blocks)
        {
            if (!IsBuilt || _readOnly) return;
            try
            {
                using (new UpdateHold(_indexPath, _updateOwner))
                    if (!File.Exists(Path.Combine(_indexPath, BlockPositionsFileName))   // a newer build wrote its own
                        && CommittedRecord() is { IsBuild: true, Complete: true }) WriteBlockPositions(blocks);
            }
            catch (IndexWriteLockException) { }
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
            /// <summary>The matched groups, ready for the snippet locate: shared by every result.</summary>
            public PreparedQueryGroups Prepared;
            /// <summary>Each group's index terms as the engine's walks matched them.</summary>
            public List<List<string>> EngineGroups;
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
                       FtsScope scope, long afterPosition, bool noHits,
                       int maxWordDistance = int.MaxValue, bool requireOrdered = false, int contextWords = DefaultContextWords,
                       List<(long First, long Last)> positionRanges = null)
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
            var engine = Engine();
            bool positions;
            lock (_lock) positions = _positions;
            var request = positions ? PositionsRequest(query, maxWordDistance, requireOrdered, contextWords)
                : ToRequest(QueryParser.QuotedPhrases(query).Count > 0 ? FromParsed(parsed) : query);
            if (books != null) request.Books = books;
            if (afterPosition > 0) request.AfterPosition = afterPosition - 1;
            if (noHits) request.PositionRanges = new List<(long First, long Last)>();
            else if (positionRanges != null) request.PositionRanges = positionRanges;
            // a search streams its hits in index order as the engine reads them (FtsLib's
            // FTS5 stream): the first batch does not wait for the last hit
            var session = noHits || positionRanges != null ? engine.Search(request, ct) : engine.SearchStreaming(request, ct);
            bool keep = false;
            try
            {
                var engineGroups = session.GetGroupTerms();
                if (engineGroups.Count != parsed.Groups.Count)
                    throw new InvalidOperationException(
                        $"query groups differ: FtsLib parsed {parsed.Groups.Count}, the engine {engineGroups.Count}");

                var groups = new List<IReadOnlyCollection<string>>(parsed.Groups.Count);
                var typedWords = new List<IReadOnlyCollection<string>>(parsed.Groups.Count);   // beside groups
                var expandedOf = new List<IReadOnlyCollection<string>>(parsed.Groups.Count);
                for (int g = 0; g < parsed.Groups.Count; g++)
                {
                    ct.ThrowIfCancellationRequested();
                    var terms = GroupTerms(parsed.Groups[g], engineGroups[g], out bool hardMiss);
                    if (hardMiss) return null;
                    expandedOf.Add(terms);
                    if (terms.Count == 0) continue;
                    groups.Add(terms);
                    typedWords.Add(TypedWords(parsed.Groups[g]));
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
                    Prepared = PreparedQueryGroups.FromGroups(groups, typedWords, parsed.IsWholePhrase),
                    OriginalGroupCount = parsed.Groups.Count,
                    EngineGroups = engineGroups,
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

        /// <summary>A group's words as typed, without their signs: a line's word equal to one is the typed word
        /// itself, any other term of the group came from an expansion or a spelling variant (the page's
        /// typedWordsOf, fullTextSearchRelevance.ts).</summary>
        static List<string> TypedWords(FtsLib.Search.QueryGroup group)
        {
            var words = new List<string>(group.Alternatives.Count);
            foreach (var alt in group.Alternatives) words.Add(alt.Pattern.Trim('*'));
            return words;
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

        /// <summary>
        /// The engine request on an index with positions: FtsLib's word rules (<see cref="ToRequest"/>) plus the
        /// search's word distance and order, and its quoted phrases, all decided by the engine from the positions.
        /// A query that is one quoted phrase stays inside one line, as FtsLib's phrase check on the line's text:
        /// sent as the same words adjacent, in order (Otzaria's proximity with no gaps), not as the engine's
        /// literal phrase.
        /// </summary>
        static SearchOptions PositionsRequest(string query, int maxWordDistance, bool requireOrdered, int contextWords)
        {
            var request = ToRequest(query);
            var words = request.Terms;
            if (words.Count > 1 && words[0].Options.Phrase is int id && words.TrueForAll(w => w.Options.Phrase == id && w.Options.Exclude != true))
            {
                foreach (var w in words) w.Options.Phrase = null;
                request.Proximity = Proximity.Ordered(new int[words.Count - 1]);
            }
            if (maxWordDistance != int.MaxValue) request.MaxWordDistance = maxWordDistance;
            request.RequireOrdered = requireOrdered;
            request.ContextWords = contextWords;
            request.WordWindows = true;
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

        /// <summary>The blocks (books) <paramref name="scope"/> takes, by the same rules as a search over this
        /// index type (see <see cref="BlocksIn(FtsScope)"/>), over the block scope keys of <paramref name="keysOf"/>
        /// (<see cref="BlockKeysOf"/>): for a host searching another index of the same library.</summary>
        public static List<long> BlocksIn(FtsScope scope, IReadOnlyDictionary<long, string[]> keysOf)
        {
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

        /// <summary>Every block with its scope keys (a block without keys carries none), read once. Its own lock,
        /// not the engine's: a search that needs no keys does not wait for the read.</summary>
        Dictionary<long, string[]> BlockKeys()
        {
            lock (_lock) { if (_blockKeys != null) return _blockKeys; }
            lock (_blockKeysLock)
            {
                int generation;
                lock (_lock) { if (_blockKeys != null) return _blockKeys; generation = _blockKeysGeneration; }
                // the keys the build stored (FtsLib bakes them into its index the same way);
                // an index built without them reads them from the corpus
                var map = ReadBlockKeys();
                if (map == null)
                    using (var corpus = _openCorpus()) map = BlockKeysOf(corpus);
                lock (_lock) { if (generation == _blockKeysGeneration) _blockKeys = map; }
                return map;
            }
        }

        /// <summary>The next search reads the block keys again. Under <c>_lock</c>.</summary>
        void DropBlockKeys() { _blockKeys = null; _blockKeysGeneration++; }

        /// <summary>Reads the blocks' scope keys ahead of the first filtered search.</summary>
        public void WarmBlockKeys() { if (IsBuilt) BlockKeys(); }

        /// <summary>Every block with its scope keys (<see cref="IFtsScopedCorpus.BlockScopeKeys"/>); a corpus
        /// without scopes: its blocks, with none. The scoped corpus is not asked for its blocks' line counts (a
        /// pass over every line), which no scope needs.</summary>
        public static Dictionary<long, string[]> BlockKeysOf(IFtsCorpus corpus)
        {
            var map = new Dictionary<long, string[]>();
            if (corpus is IFtsScopedCorpus scoped)
                foreach (var kv in scoped.BlockScopeKeys()) map[kv.Key] = kv.Value.ToArray();
            else if (corpus is IFtsOrderedCorpus ordered)
                foreach (var (blockId, _) in ordered.BlocksInResultOrder()) map[blockId] = Array.Empty<string>();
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
        /// <param name="sortInputs">On an index with positions: each result carries its word distance and
        /// its best window's terms (<see cref="SearchResult.WordDistance"/>, <see cref="SearchResult.WindowTerms"/>).</param>
        /// <param name="heldStamp">The <see cref="FtsSnapshot.Stamp"/> the caller's held results came from
        /// (<paramref name="afterPosition"/>, <paramref name="skipPositions"/>, a scope without the searched
        /// books): positions name lines within one stamp only. When the index changed since, the search runs from
        /// the start, skips nothing and looks in the searched books too. Null = not compared.</param>
        /// <param name="onSnapshot">Called once, before the first result, with the snapshot searched.</param>
        public IEnumerable<SearchResult> Search(string query, int cap = 0,
                                                IEnumerable<long> filterIds = null, CancellationToken ct = default,
                                                Action<string> onStage = null, Func<int, int> batchSizeAt = null,
                                                bool withPlacement = true, long afterPosition = 0, FtsScope scope = null,
                                                FtsPositionSet skipPositions = null,
                                                int maxWordDistance = int.MaxValue, bool requireOrdered = false,
                                                bool sortInputs = false,
                                                string heldStamp = null, Action<FtsSnapshot> onSnapshot = null)
        {
            if (!IsBuilt) yield break;
            // No context: nothing is shown from this session, and its window terms (SortInputReader) are then the
            // best window's words alone, whatever context the user shows.
            var plan = PlanOnSnapshot(
                (after, again) => Plan(query, filterIds, ct, onStage, again ? scope?.WithNothingSearched() : scope, after, noHits: false, maxWordDistance, requireOrdered, contextWords: 0),
                afterPosition, heldStamp, onSnapshot, out bool restarted);
            if (plan == null) yield break;
            if (restarted) skipPositions = null;
            using var session = plan.Session;
            onStage?.Invoke("lookup");
            var prepared = plan.Prepared;
            bool fromPositions;
            lock (_lock) fromPositions = _positions;
            var inputs = fromPositions && sortInputs ? new SortInputReader(plan) : null;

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
                    var hits = session.GetHits(offset, page);
                    if (fromPositions)
                    {
                        // decided by the engine from the positions: no text read, the book from the index. The sort
                        // inputs are read a slice at a time, so a big page never holds back its first hits.
                        for (int start = 0; start < hits.Length; start += SortInputSlice)
                        {
                            ct.ThrowIfCancellationRequested();
                            var kept = new List<int>(Math.Min(SortInputSlice, hits.Length - start));
                            for (int k = start; k < hits.Length && k < start + SortInputSlice; k++)
                            {
                                if (plan.Filter != null && !plan.Filter.Contains(hits[k].LineId)) continue;
                                if (skipPositions != null && skipPositions.Contains(hits[k].Position + 1)) continue;
                                kept.Add(k);
                                if (cap > 0 && ++taken >= cap) break;
                            }
                            var read = inputs?.Read(offset, hits, kept);
                            for (int i = 0; i < kept.Count; i++)
                            {
                                var hit = hits[kept[i]];
                                yield return new SearchResult(hit.LineId, "", "", plan.MatchedGroups, plan.OriginalGroupCount, prepared,
                                    new FtsDocumentPlacement(hit.BookId, 0))
                                {
                                    IndexPosition = hit.Position + 1,
                                    WordDistance = read == null ? 0 : read[i].Distance,
                                    WindowTerms = read == null ? Array.Empty<string>() : read[i].Terms,
                                };
                            }
                            if (cap > 0 && taken >= cap) yield break;
                        }
                        continue;
                    }
                    foreach (var hit in hits)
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

        /// <summary>Hits whose sort inputs are read in one call (<see cref="SortInputReader"/>): from 1024 up the
        /// engine reads their positions across the cores.</summary>
        const int SortInputSlice = 4096;

        /// <summary>
        /// An index with positions: what the relevance sort and the distance filter read of each hit, from the search's
        /// OWN open session as its hits arrive - no second query, no text. The word distance is the best window's
        /// (<c>SearchSession.GetWordWindows</c>: decided during the search when a rule needs the positions, as a word
        /// distance does); the terms are its matched words' in document order (<c>SearchSession.WindowTerms</c> of a
        /// session with no context, a positions read of the asked lines) - the words <see cref="SnippetDescriptor.WindowTerms"/>
        /// holds on an index without positions.
        /// One word that matched one index term: the window is that term and no words lie between, so nothing is read.
        /// </summary>
        sealed class SortInputReader
        {
            readonly SearchSession _session;
            readonly int _slots;
            readonly string[] _onlyTerm;
            readonly List<string> _terms = new List<string>();   // the session's term table

            public SortInputReader(QueryPlan plan)
            {
                _session = plan.Session;
                _slots = Math.Max(1, plan.OriginalGroupCount);
                if (plan.EngineGroups.Count == 1 && plan.EngineGroups[0].Count == 1) _onlyTerm = new[] { plan.EngineGroups[0][0] };
            }

            /// <param name="offset">The hit index of <paramref name="page"/>'s first hit.</param>
            /// <param name="asked">The hits to read: ascending indexes into <paramref name="page"/>.</param>
            public (int Distance, string[] Terms)[] Read(long offset, PlacedHit[] page, List<int> asked)
            {
                var read = new (int Distance, string[] Terms)[asked.Count];
                if (asked.Count == 0) return read;
                if (_onlyTerm != null)
                {
                    for (int i = 0; i < read.Length; i++) read[i] = (0, _onlyTerm);
                    return read;
                }
                if (_slots > 1)
                {
                    int first = asked[0];
                    var spans = _session.GetWordWindows(offset + first, asked[asked.Count - 1] - first + 1);
                    // the engine's word distance: the window's span in words less the slots it holds (snippets.rs word_dist)
                    for (int i = 0; i < read.Length; i++)
                    {
                        var w = asked[i] - first < spans.Length ? spans[asked[i] - first] : WordWindow.None;
                        read[i].Distance = w.IsNone ? 0 : (int)Math.Max(0L, (long)w.Right - w.Left - (_slots - 1));
                    }
                }
                var lines = new long[read.Length];
                for (int i = 0; i < lines.Length; i++) lines[i] = page[asked[i]].LineId;
                var windows = _session.WindowTerms(lines);
                _terms.AddRange(_session.TakeNewTerms());
                for (int i = 0; i < read.Length; i++)
                {
                    var ids = windows[i] ?? Array.Empty<int>();
                    var terms = new string[ids.Length];
                    for (int m = 0; m < ids.Length; m++) terms[m] = _terms[ids[m]];
                    read[i].Terms = terms;
                }
                return read;
            }
        }

        /// <summary>The search's plan on a snapshot whose positions are the caller's (<paramref name="heldStamp"/>),
        /// or from the start (<paramref name="planAfter"/>'s second argument true) when the index changed since;
        /// reports the snapshot.</summary>
        QueryPlan PlanOnSnapshot(Func<long, bool, QueryPlan> planAfter, long afterPosition, string heldStamp,
                                 Action<FtsSnapshot> onSnapshot, out bool restarted)
        {
            restarted = false;
            var plan = planAfter(afterPosition, false);
            if (heldStamp == null && onSnapshot == null) return plan;
            try
            {
                string stamp = StampOf(plan);
                if (heldStamp != null && heldStamp != stamp)
                {
                    restarted = true;
                    plan?.Session.Dispose();
                    plan = null;
                    plan = planAfter(0, true);
                    stamp = StampOf(plan);
                }
                onSnapshot?.Invoke(new FtsSnapshot(stamp, restarted));
                return plan;
            }
            catch
            {
                plan?.Session.Dispose();
                throw;
            }
        }

        /// <summary>The identity of the snapshot a search reads: it changes with every commit or merge of the
        /// index or a peer, and positions are comparable only within one (the engine's SearchInfo.OrderStamp).
        /// A query that can match nothing opened no session: the index's own (<see cref="CurrentStamp"/>).</summary>
        string StampOf(QueryPlan plan) => plan != null ? plan.Session.GetInfo().OrderStamp : CurrentStamp();

        /// <summary>The stamp a search started now would read (<see cref="FtsSnapshot.Stamp"/>); null when there is
        /// no index. No line is searched (no position is asked for).</summary>
        public string CurrentStamp()
        {
            if (!IsBuilt) return null;
            using var session = Engine().Search(new SearchOptions(FtsQuerySyntax.Terms("א"))
            {
                PositionRanges = new List<(long First, long Last)>(),
            }, default);
            return session.GetInfo().OrderStamp;
        }

        /// <summary>The payload of the index's last commit, as its builder wrote it; null when there is none.</summary>
        public string CommittedPayload() => IsBuilt ? Engine().GetInfo().Payload : null;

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
            var prepared = plan.Prepared;
            using var corpus = _openCorpus();
            foreach (var result in Fetch(corpus, new List<long>(lineIds), null, plan, prepared, false, ct))
                yield return result;
        }

        /// <summary>
        /// On an index with positions (<see cref="HasPositions"/>): the snippet windows of the given lines under a
        /// search's settings, from their index positions - the engine reads each line's matched words from the
        /// postings of a search confined to these positions (<see cref="SearchSession.LocateLines"/>), the text
        /// (read for exactly these lines) only to give the window its offsets. <paramref name="positions"/>: each
        /// line's 1-based index position (0 = unknown: that line is located on its text). A line that is gone, or
        /// no longer passes, is absent. Each result's snippet marks index <c>Terms</c>. <paramref name="heldStamp"/>:
        /// the <see cref="FtsSnapshot.Stamp"/> the positions are of; null is returned when the index is another one
        /// now (they name other lines in it). Null = not compared.
        /// </summary>
        public List<(long LineId, long BookId, string Text, Snippet Snippet)> WindowsFromPositions(
            string query, IReadOnlyList<long> lineIds, IReadOnlyList<long> positions, int maxWordDistance, bool requireOrdered,
            int contextWords, out List<string> terms, CancellationToken ct = default, string heldStamp = null)
        {
            terms = new List<string>();
            var found = new List<(long, long, string, Snippet)>();
            if (!IsBuilt || lineIds.Count == 0) return found;
            var ranges = new List<(long First, long Last)>(lineIds.Count);
            for (int i = 0; i < lineIds.Count; i++)
            {
                long p = positions != null && i < positions.Count ? positions[i] : 0;
                if (p > 0) ranges.Add((p - 1, p - 1));
            }
            var plan = Plan(query, null, ct, null, null, 0, noHits: false, maxWordDistance, requireOrdered, contextWords, ranges);
            if (plan == null) return heldStamp == null || heldStamp == StampOf(null) ? found : null;
            using var session = plan.Session;
            if (heldStamp != null && heldStamp != StampOf(plan)) return null;
            var hitOf = new Dictionary<long, (long Index, long BookId)>();
            long n = session.HitCount;
            for (long offset = 0; offset < n; offset += 4096)
            {
                var hits = session.GetHits(offset, (int)Math.Min(4096, n - offset));
                for (int k = 0; k < hits.Length; k++) hitOf[hits[k].LineId] = (offset + k, hits[k].BookId);
            }
            var texts = new Dictionary<long, string>(lineIds.Count);
            using (var corpus = _openCorpus())
                foreach (var (id, text, _) in corpus.FetchDocuments(lineIds.Distinct().OrderBy(id => id)))
                    texts[id] = text;
            var asked = new List<HitLines>(lineIds.Count);
            var lines = new List<(long LineId, long BookId, string Text)>(lineIds.Count);
            foreach (long id in lineIds)
            {
                if (!texts.TryGetValue(id, out string text)) continue;
                var at = hitOf.TryGetValue(id, out var h) ? h : (-1, 0);
                asked.Add(new HitLines(at.Item1, new[] { (id, text) }));
                lines.Add((id, at.Item2, text));
            }
            var snippets = session.LocateLines(asked);
            terms.AddRange(session.TakeNewTerms());
            for (int i = 0; i < lines.Count; i++)
                if (snippets[i] != null) found.Add((lines[i].LineId, lines[i].BookId, lines[i].Text, snippets[i]));
            return found;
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
            BuildState state;
            try { state = ExternalFormat ? null : ReadBuildState(); }
            catch (SeforimEngineException) { return null; }   // cannot be read now: the caller scans
            if (!ExternalFormat && (state == null || !state.Complete)) return null;
            var engineRanges = new List<(long First, long Last)>(ranges.Count);
            foreach (var (first, last) in ranges)
                if (last >= 1 && last >= first) engineRanges.Add((Math.Max(first, 1) - 1, last - 1));
            var options = SubstringOptions(query, maxTermsPerFragment);
            options.PositionRanges = engineRanges;
            var hits = SubstringHits(options, maxHits, ct);
            if (hits == null) return null;
            var positions = new List<(long Position, long LineId)>(hits.Count);
            foreach (var hit in hits) positions.Add((hit.Position + 1, hit.LineId));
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

        /// <summary>
        /// <see cref="FindSubstringCandidates"/> over whole books, for an index another program lays out
        /// (<see cref="ExternalFormat"/>: where a book's positions lie is that program's business): the engine
        /// confines the search to <paramref name="books"/> by the book id each line carries. As (book id, line id),
        /// in no promised order. Null when the index cannot answer exactly, or holds more than
        /// <paramref name="maxHits"/> such lines.
        /// </summary>
        public List<(long BookId, long LineId)> FindSubstringCandidatesInBooks(
            string query, IEnumerable<long> books, int maxTermsPerFragment, CancellationToken ct = default, long maxHits = long.MaxValue)
        {
            if (!IsBuilt) return null;
            var options = SubstringOptions(query, maxTermsPerFragment);
            options.Books = books.ToList();
            return SubstringHits(options, maxHits, ct)?.ConvertAll(hit => (hit.BookId, hit.LineId));
        }

        /// <summary>The substring is plain text, no syntax: one literal word per whitespace part.</summary>
        static SearchOptions SubstringOptions(string query, int maxTermsPerFragment) =>
            new SearchOptions((query ?? "").Split((char[])null, StringSplitOptions.RemoveEmptyEntries).Select(w => new WordSpec(w)))
            {
                Substring = true,
                DeclineOverCap = true,
                MaxExpandedTerms = maxTermsPerFragment,
            };

        /// <summary>The request's hits; null when the engine declined, or too many match: the caller then reads the
        /// lines faster itself (checked on the count, before any hit is read).</summary>
        List<PlacedHit> SubstringHits(SearchOptions options, long maxHits, CancellationToken ct)
        {
            using var session = Engine().Search(options, ct);
            if (session.GetInfo().Declined || session.HitCount > maxHits) return null;
            var hits = new List<PlacedHit>((int)Math.Min(session.HitCount, int.MaxValue));
            for (long offset = 0; offset < session.HitCount; offset += 65536)
            {
                ct.ThrowIfCancellationRequested();
                hits.AddRange(session.GetHits(offset, 65536));
            }
            return hits;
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
                                                     int maxWordDistance = int.MaxValue)
        {
            if (result == null || result.MatchedGroups.Count == 0) return SnippetDescriptor.NoMatch;
            var prepared = result.Prepared ?? PreparedQueryGroups.FromGroups(result.MatchedGroups);
            return SnippetDescriptorPipeline.Locate(result.Content, prepared, requireOrdered, result.OriginalGroupCount, contextWords, maxWordDistance);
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

        /// <summary>The build watermark the engine keeps with every commit, and the corpus's source
        /// (<see cref="SourceStamp"/>, base64 of its UTF-8, so spaces in it cannot split the fields).</summary>
        sealed class BuildState
        {
            public long LastLineId, LinesDone, TotalLines;
            public bool Complete;
            public string Source;

            public string Serialize()
            {
                string fields = string.Join(" ",
                    "ftslib-build", LastLineId.ToString(CultureInfo.InvariantCulture), LinesDone.ToString(CultureInfo.InvariantCulture),
                    TotalLines.ToString(CultureInfo.InvariantCulture), Complete ? "1" : "0");
                return Source == null ? fields : fields + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(Source));
            }

            public static BuildState Parse(string payload)
            {
                if (string.IsNullOrEmpty(payload)) return null;
                var p = payload.Split(' ');
                if ((p.Length != 5 && p.Length != 6) || p[0] != "ftslib-build") return null;
                try
                {
                    return new BuildState
                    {
                        LastLineId = long.Parse(p[1], CultureInfo.InvariantCulture),
                        LinesDone = long.Parse(p[2], CultureInfo.InvariantCulture),
                        TotalLines = long.Parse(p[3], CultureInfo.InvariantCulture),
                        Complete = p[4] == "1",
                        // an index built before the source was recorded has 5 fields
                        Source = p.Length == 6 ? Encoding.UTF8.GetString(Convert.FromBase64String(p[5])) : null,
                    };
                }
                catch (FormatException) { return null; }
            }
        }

        /// <summary>The last commit's build state; null when there is none or the index is damaged (a
        /// build then starts over). A failure that may pass (<see cref="EngineErrorKind.Passing"/>: a
        /// file in use) is thrown: it says nothing about the index, which must not be emptied for it.</summary>
        BuildState ReadBuildState()
        {
            if (!IsBuilt) return null;
            try { return BuildState.Parse(Engine().GetInfo().Payload); }
            catch (SeforimEngineException e) when (e.Kind != EngineErrorKind.Passing) { return null; }
        }

        /// <summary>Where an interrupted build stopped: last committed line, the corpus size it
        /// recorded, and how many lines were done. All 0 when there is nothing to resume (also when
        /// it was a build of another source than <see cref="SourceStamp"/>).</summary>
        public void GetResumeState(out long lineId, out long totalLines, out long resumeOffset)
        {
            lineId = 0; totalLines = 0; resumeOffset = 0;
            var state = ResumableState();
            if (state == null || state.Complete) return;
            lineId = state.LastLineId;
            totalLines = state.TotalLines;
            resumeOffset = state.LinesDone;
        }

        /// <summary>The last commit's build state, or null when it belongs to another source than
        /// <see cref="SourceStamp"/> (both recorded and different): nothing of it may be kept.</summary>
        BuildState ResumableState()
        {
            var state = ReadBuildState();
            if (state?.Source != null && SourceStamp != null && !string.Equals(state.Source, SourceStamp, StringComparison.Ordinal))
                return null;
            return state;
        }

        public void DeleteBuildProgressFile() { }

        /// <summary>Paths with a build or reset running in this process (the engine's update lock
        /// is shared within a process: it cannot keep two of this process's builds apart).</summary>
        static readonly HashSet<string> s_updating = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        static string KeyOf(string indexPath) => Path.GetFullPath(indexPath).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

        /// <summary>Whether a build or update is running on <paramref name="indexPath"/>: in this
        /// process, or in another one holding the engine's update lock for writing. Advisory (it can
        /// change the moment after): use it to decide what to show, never whether to build.</summary>
        public static bool IsBuildInProgress(string indexPath)
        {
            lock (s_updating) if (s_updating.Contains(KeyOf(indexPath))) return true;
            if (!Directory.Exists(indexPath)) return false;
            try { return UpdateLock.Owner(indexPath) is UpdateLockOwner owner && owner.Phase == "writing"; }
            catch (SeforimEngineException) { return false; }
        }

        /// <summary>This process's exclusive hold on <paramref name="indexPath"/> for a build or
        /// reset, plus the engine's update lock (one updater across processes: another program
        /// sharing the folder, such as a second copy of the app, waits for it). Busy: throws
        /// <see cref="IndexWriteLockException"/>, nothing changed.</summary>
        sealed class UpdateHold : IDisposable
        {
            readonly string _key;
            readonly UpdateLock _lock;

            public UpdateHold(string indexPath, string owner)
            {
                _key = KeyOf(indexPath);
                lock (s_updating)
                    if (!s_updating.Add(_key)) throw new IndexWriteLockException(indexPath, "another build of this process");
                try
                {
                    Directory.CreateDirectory(indexPath);
                    _lock = UpdateLock.Take(indexPath, owner);
                }
                catch (SeforimEngineException e) when (e.IsBusy)
                {
                    lock (s_updating) s_updating.Remove(_key);
                    throw new IndexWriteLockException(indexPath, e.Message, e);
                }
                catch
                {
                    lock (s_updating) s_updating.Remove(_key);
                    throw;
                }
            }

            public void Dispose()
            {
                _lock.Dispose();
                lock (s_updating) s_updating.Remove(_key);
            }
        }

        sealed class CorpusChangedException : Exception
        {
            public CorpusChangedException(string message) : base(message) { }
        }

        /// <summary>
        /// Builds (or resumes) the index under the engine's update lock, so another program sharing
        /// the folder waits and <see cref="IsBuildInProgress"/> sees it. <paramref name="onProgress"/>
        /// gets the lines the index holds so far (a resumed build's earlier lines too), every
        /// <see cref="ProgressEvery"/> lines and at the end; <paramref name="onFlush"/> gets them after
        /// every committed batch (searchable and durable: what a resumed build keeps). The final phase (merge into one
        /// segment, then the FM sidecar) reports through <paramref name="onMergeProgress"/> as (0, 2),
        /// (1, 2), (2, 2), at normal priority. <paramref name="onFreshIndex"/> runs right after the
        /// folder was emptied for a build from the start (the engine's create wipes the host's own
        /// files in it: write them again there). <paramref name="onUpdateLockHeld"/> runs first, once
        /// the update lock is held, before anything changes. <paramref name="onComplete"/> runs once the index is
        /// complete, still under the update lock (so no other program can have emptied it in between):
        /// the place for the host's own record that it is complete.
        /// <paramref name="forceMergeOnComplete"/> is accepted for signature compatibility. True when
        /// the index is complete (also when it already was). Another program updating the folder:
        /// <see cref="IndexWriteLockException"/>, nothing changed.
        /// </summary>
        public bool BuildIndex(int limit = 0, Action<long> onProgress = null, Action<long> onFlush = null,
                               long totalLines = 0, bool forceMergeOnComplete = false,
                               CancellationToken ct = default, bool backgroundPriority = false,
                               Action<int, int> onMergeProgress = null, Action onFreshIndex = null, Action onComplete = null,
                               Action onUpdateLockHeld = null)
        {
            if (_readOnly) throw new InvalidOperationException("the index is open read-only: " + _indexPath);
            try
            {
                using (new UpdateHold(_indexPath, _updateOwner))
                using (BackgroundPriorityScope.EnterIf(backgroundPriority))
                {
                    onUpdateLockHeld?.Invoke();
                    DeleteFts5Files();
                    var state = ResumableState();
                    if (state != null && state.Complete)
                    {
                        onComplete?.Invoke();   // let the caller stamp it
                        return true;
                    }
                    try
                    {
                        BuildLines(state, limit, onProgress, onFlush, onFreshIndex, ct);
                    }
                    catch (CorpusChangedException ex)
                    {
                        // Resuming would index some lines twice and skip others. Start over.
                        FtsLog.Write("FtsSeforimIndex", "rebuilding from scratch: " + ex.Message);
                        BuildLines(null, limit, onProgress, onFlush, onFreshIndex, ct);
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
                    done.Source = SourceStamp;
                    using (var writer = Engine().OpenWriter()) writer.Commit(done.Serialize());
                    Engine().Reload();
                    onMergeProgress?.Invoke(2, 2);
                    onComplete?.Invoke();
                }
            }
            catch (SeforimEngineException e) when (e.IsBusy)
            {
                // a create or writer refused while another program holds the folder (a replace it is running)
                throw new IndexWriteLockException(_indexPath, e.Message, e);
            }
            return true;
        }

        /// <summary>
        /// Empties the index (a reset; the rebuild follows), through the engine's create: with no
        /// other handle open the folder is wiped (the host's own files in it too; the engine's lock
        /// files stay); while another handle or program has it open, the index is replaced in place
        /// (every line deleted and committed; their snapshots stay until they reload) instead of
        /// deleting files under them. <paramref name="beforeEmptying"/> runs once the update lock is
        /// held, before anything changes: false leaves the index as it is (Reset returns false); the
        /// place for the host's own files that say what the index is. Another program updating the
        /// folder: <see cref="IndexWriteLockException"/>, nothing changed.
        /// </summary>
        public bool Reset(Func<bool> beforeEmptying = null)
        {
            if (_readOnly) throw new InvalidOperationException("the index is open read-only: " + _indexPath);
            try
            {
                using (new UpdateHold(_indexPath, _updateOwner))
                {
                    if (beforeEmptying != null && !beforeEmptying()) return false;
                    DeleteFts5Files();
                    CreateFresh();
                    return true;
                }
            }
            catch (SeforimEngineException e) when (e.IsBusy)
            {
                throw new IndexWriteLockException(_indexPath, e.Message, e);
            }
        }

        /// <summary><see cref="Reset"/> for a folder with no index object open in this program (before
        /// one is constructed over it). Same exceptions.</summary>
        public static bool ResetFolder(string indexPath, string updateOwner = "FtsLib", Func<bool> beforeEmptying = null)
        {
            var index = new FtsSeforimIndex(indexPath, () => throw new InvalidOperationException("a reset reads no corpus"), updateOwner: updateOwner);
            try { return index.Reset(beforeEmptying); }
            finally { index.CloseEngine(); }
        }

        /// <summary>The last commit of the index in <paramref name="indexPath"/>, read through a
        /// read-only open (no lock file, nothing changed); null when there is no index. Being
        /// replaced by another program right now: <see cref="IndexWriteLockException"/>. Unreadable
        /// (damaged, not an index): <see cref="SeforimEngineException"/>.</summary>
        public static CommitRecord ReadCommittedRecord(string indexPath)
        {
            if (!File.Exists(Path.Combine(indexPath, IndexFileName))) return null;
            try
            {
                using (var engine = SeforimIndex.OpenReadOnly(indexPath)) return RecordOf(engine);
            }
            catch (SeforimEngineException e) when (e.IsBusy)
            {
                throw new IndexWriteLockException(indexPath, e.Message, e);
            }
        }

        /// <summary>The SQLite FTS5 index files of FtsLib's own engine, left in the folder by an
        /// earlier version, and the write lock FtsLib took before the engine's update lock:
        /// deleted before the first build (FtsLib's DeleteIndexFiles list).</summary>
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
            // the earlier write lock; an old copy of the app still holding it keeps it (not ours to take)
            try { File.Delete(Path.Combine(_indexPath, "write.lock")); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        /// <summary>A new empty index in the folder (under the update lock), kept open as this
        /// handle's engine: the engine's create, then one commit. Wiped (no other handle open): the
        /// empty commit makes it an index from the start. Replaced in place (open elsewhere, same
        /// schema): that writer deletes every line and the commit publishes the empty index. FtsLib's
        /// own files in the folder (block runs) go too; the build writes them again.</summary>
        void CreateFresh()
        {
            CloseEngine();
            lock (_lock) DropBlockKeys();
            var created = SeforimIndex.Create(_indexPath, new IndexOptions { Positions = false });
            try
            {
                using (var writer = created.OpenWriter()) writer.Commit(new BuildState { Source = SourceStamp }.Serialize());
                foreach (string name in new[] { BlockPositionsFileName, BlockPositionsFileName + ".tmp", BlockKeysFileName, BlockKeysFileName + ".tmp" })
                {
                    string f = Path.Combine(_indexPath, name);
                    try { if (File.Exists(f)) File.Delete(f); }
                    catch (IOException e)
                    {
                        // another program reading it right now: the next try empties it
                        throw new IndexWriteLockException(_indexPath, name + " is in use: " + e.Message, e);
                    }
                }
            }
            catch
            {
                created.Dispose();
                throw;
            }
            lock (_lock)
            {
                _engine = created;
                string meta = Path.Combine(_indexPath, IndexFileName);
                _engineMeta = File.Exists(meta) ? File.GetLastWriteTimeUtc(meta).Ticks.ToString(CultureInfo.InvariantCulture) : "";
                _sinceChangeCheck.Restart();
                _generation++;
            }
        }

        /// <summary>Commits: a committed batch is searchable and is what a resumed build keeps.
        /// One early in each run (<see cref="FirstCommitAt"/>) so the first lines are searchable at
        /// once, then every LinesPerCommit: four equal segments that the build's merge ladder (four
        /// same-level neighbours) folds into one. The early commit leaves one small segment (20k
        /// lines) that joins no ladder run; the final merge folds it in. No slower than refreshing
        /// between rarer commits (KleiKodeshProject run 51666502228: full library, one runner).
        /// A commit that fails ends the run, never retried on the same writer: tantivy's prepare_commit
        /// returns a failed indexing thread's error with that thread's lines lost and no thread left in
        /// its place (IndexWriter::prepare_commit), so a later commit could leave lines out. A new run
        /// goes on from the last commit. An indexing thread's own I/O error between commits comes back
        /// as tantivy's ErrorInThread, whose cause is lost: <see cref="EngineErrorKind.Other"/>, never
        /// Passing, so the host's retry of a passing failure does not cover it.</summary>
        const int LinesPerCommit = 250_000;
        const int FirstCommitAt = 20_000;
        const int ProgressEvery = 5000;

        void BuildLines(BuildState state, int limit, Action<long> onProgress, Action<long> onFlush, Action onFreshIndex, CancellationToken ct)
        {
            bool resume = state != null && !state.Complete && state.LinesDone > 0;
            if (!resume)
            {
                CreateFresh();
                onFreshIndex?.Invoke();
                using var c = _openCorpus();
                state = new BuildState { TotalLines = c.CountDocuments() };
            }
            else if (Engine().GetInfo().NumLines != state.LinesDone)
            {
                // The snapshot may be older than the last commit: reloaded before it is believed. Still
                // different: a merge that ended right after a failed commit saved that commit's segments
                // under the old payload (tantivy SegmentUpdater::end_merge); going on would index them twice.
                Engine().Reload();
                long lines = Engine().GetInfo().NumLines;
                if (lines != state.LinesDone)
                    throw new CorpusChangedException($"the index holds {lines} lines, its last commit says {state.LinesDone}");
            }
            state.Source = SourceStamp;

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
            // same-section scopes: Otzaria's rule (a new section at each heading line), continued from the last commit
            // on a resume; the writer stores the key it is given (engine 4338336)
            var scopes = new SectionScopeKeys(writer.ScopeOf, writer.ScopeBefore);
            long skip = resume ? state.LinesDone - 1 : 0;
            bool verifyFirst = resume, sawFirst = false;
            long session = 0;
            int sinceCommit = 0;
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
                var line = new LineDocument { LineId = id, Position = state.LinesDone, BookId = bookId, Text = text ?? "" };
                line.ScopeKey = scopes.Next(line.LineId, line.BookId, line.Position, line.Text, anchor: null);
                writer.Add(line);
                scopes.Accept();
                state.LinesDone++;
                state.LastLineId = id;
                session++;
                if (session % ProgressEvery == 0) onProgress?.Invoke(state.LinesDone);
                if (++sinceCommit >= LinesPerCommit || session == FirstCommitAt)
                {
                    writer.Commit(state.Serialize());
                    sinceCommit = 0;
                    onFlush?.Invoke(state.LinesDone);
                }
            }
            if (resume && !sawFirst)
                throw new CorpusChangedException($"the corpus has fewer than {state.LinesDone} lines");
            writer.Commit(state.Serialize());
            onFlush?.Invoke(state.LinesDone);
            onProgress?.Invoke(state.LinesDone);
        }
    }

    /// <summary>What an index's last commit recorded (<see cref="FtsSeforimIndex.CommittedRecord"/>).</summary>
    public sealed class CommitRecord
    {
        public CommitRecord(bool isBuild, bool complete, string source, long lines)
        {
            IsBuild = isBuild;
            Complete = complete;
            Source = source;
            Lines = lines;
        }

        /// <summary>The payload is a build's watermark (FtsLib's); false for an index committed by
        /// something else, or created and never committed.</summary>
        public bool IsBuild { get; }

        /// <summary>The build finished (merged, sidecar built).</summary>
        public bool Complete { get; }

        /// <summary>The build's source (<see cref="FtsSeforimIndex.SourceStamp"/>); null when it
        /// recorded none (a build before sources were recorded).</summary>
        public string Source { get; }

        /// <summary>Lines in the index as the reader sees it.</summary>
        public long Lines { get; }
    }
}
