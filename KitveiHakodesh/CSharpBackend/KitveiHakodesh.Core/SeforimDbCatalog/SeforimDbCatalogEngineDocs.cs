using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// The catalog index on the search engine's generic documents API: the schema this host
/// declares, and the documents it feeds. The engine knows no catalog: every field, its role
/// and every token come from here (the host tokenizes with SeforimDbCatalogTextNormalizer,
/// as the Lucene analyzer did). Same field names and values as the Lucene index, plus
/// <c>docSeq</c>: the order the documents were added in, which replaces Lucene's doc id
/// where the title search breaks ties by it, so its results do not depend on segment layout.
/// </summary>
public sealed partial class SeforimDbCatalogIndex
{
    private const string FieldDocSeq = "docSeq";

    /// <summary>The schema the host declares at index creation.</summary>
    internal const string EngineSchemaSpec =
        "{\"fields\":[" +
        "{\"name\":\"fullTocPath\",\"type\":\"text\",\"indexed\":true,\"positions\":true,\"stored\":true}," +
        "{\"name\":\"catalogPath\",\"type\":\"text\",\"indexed\":true,\"stored\":true}," +
        "{\"name\":\"authors\",\"type\":\"text\",\"indexed\":true,\"stored\":true}," +
        "{\"name\":\"variantSkeleton\",\"type\":\"text\",\"indexed\":true}," +
        "{\"name\":\"bookTitleWords\",\"type\":\"text\",\"indexed\":true}," +
        "{\"name\":\"leafWords\",\"type\":\"text\",\"indexed\":true}," +
        "{\"name\":\"bookTitleJoined\",\"type\":\"text\",\"indexed\":true}," +
        "{\"name\":\"quotedAbbreviationKey\",\"type\":\"text\",\"indexed\":true}," +
        "{\"name\":\"categoryAncestor\",\"type\":\"text\",\"indexed\":true,\"stored\":true}," +
        "{\"name\":\"level\",\"type\":\"u64\",\"indexed\":true,\"fast\":true,\"stored\":true}," +
        "{\"name\":\"bookId\",\"type\":\"i64\",\"stored\":true}," +
        "{\"name\":\"lineIndex\",\"type\":\"i64\",\"stored\":true}," +
        "{\"name\":\"treeOrder\",\"type\":\"i64\",\"stored\":true}," +
        "{\"name\":\"titleLength\",\"type\":\"i64\",\"stored\":true}," +
        "{\"name\":\"levelSortKey\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"treeOrderSortKey\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"tocStructureId\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"bookIdValue\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"mainWorkValue\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"bookTitleDistinctWords\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"bookTitleWordCount\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"leafDistinctWords\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"leafAddsTitleWord\",\"type\":\"u64\",\"fast\":true}," +
        "{\"name\":\"parentIndexed\",\"type\":\"u64\",\"indexed\":true}," +
        "{\"name\":\"addedWords\",\"type\":\"text\",\"indexed\":true}," +
        "{\"name\":\"docSeq\",\"type\":\"u64\",\"fast\":true}]}";

    /// <summary>One catalog document's inputs (what MakeDoc took).</summary>
    internal readonly record struct CatalogDocInput(
        string catalogPath, string? authors, int bookId, int lineIndex, string fullTocPath, int titleLength, int level,
        long treeOrder, int structureId, int[] categoryAncestors, int mainWork, bool parentIndexed = false,
        string? parentPath = null);

    /// <summary>Where the build writes its documents.</summary>
    internal interface ICatalogDocSink
    {
        void Add(in CatalogDocInput doc);
        void Commit();
    }

    /// <summary>The engine writer: documents go straight into a compact batch (each distinct
    /// string once), sent every <see cref="Batch"/> documents.</summary>
    internal sealed class EngineCatalogDocSink(DocumentsWriter writer) : ICatalogDocSink
    {
        private const int Batch = 2000;
        private const int MaxMemoized = 50_000;
        private readonly DocumentBatch _batch = new();
        private readonly Dictionary<string, List<string>> _tokensByText = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _skeletonByWord = new(StringComparer.Ordinal);
        private readonly List<string> _skeleton = [];
        private ulong _seq;

        public void Add(in CatalogDocInput d)
        {
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            WriteDoc(d, _seq++);
            DocBuildTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            if (_batch.Count >= Batch) Flush();
        }

        /// <summary>Time spent turning inputs into engine documents (tokenizing, skeletons, keys).</summary>
        public TimeSpan DocBuildTime { get; private set; }

        /// <summary>Time spent inside the engine writer's Add (handing batches to the engine).</summary>
        public TimeSpan EngineAddTime { get; private set; }

        /// <summary>An interim commit (no payload: an index without the payload is incomplete).</summary>
        public void Commit()
        {
            Flush();
            writer.Commit();
        }

        public void Flush()
        {
            if (_batch.Count == 0) return;
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            writer.Add(_batch);
            EngineAddTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            _batch.Clear();
        }

        /// <summary>The path words a row adds to its parent's path words: the words after the
        /// parent's own (the path is tokenized as the parent's tokens continued). Every path word
        /// when the parent is unknown or its words are not this path's prefix.</summary>
        private List<string> AddedWords(List<string> pathWords, string? parentPath)
        {
            if (parentPath is null) return pathWords;
            var parentWords = TokensOf(parentPath);
            if (parentWords.Count > pathWords.Count) return pathWords;
            for (int i = 0; i < parentWords.Count; i++)
                if (!string.Equals(parentWords[i], pathWords[i], StringComparison.Ordinal)) return pathWords;
            return pathWords.GetRange(parentWords.Count, pathWords.Count - parentWords.Count);
        }

        /// <summary>The joint between a path's segments ("title / chapter / section").</summary>
        private const string PathJoint = " / ";

        /// <summary>A text's tokens, memoized. A path continues its parent's tokens (the parent
        /// is almost always memoized: it was the previous document's path), so only the last
        /// segment is tokenized; identical to tokenizing the whole path
        /// (<see cref="SeforimDbCatalogTextNormalizer.TokenizeAfterPathSeparator"/>).</summary>
        private List<string> TokensOf(string text)
        {
            _tokenizeCalls++;
            if (_tokensByText.TryGetValue(text, out var tokens)) return tokens;
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            _tokenizeDepth++;
            try
            {
                int joint = text.LastIndexOf(PathJoint, StringComparison.Ordinal);
                tokens = joint > 0
                    ? SeforimDbCatalogTextNormalizer.TokenizeAfterPathSeparator(TokensOf(text[..joint]), text[(joint + PathJoint.Length)..])
                    : SeforimDbCatalogTextNormalizer.Tokenize(text);
            }
            finally { _tokenizeDepth--; }
            if (_tokensByText.Count >= MaxMemoized) _tokensByText.Clear();
            _tokensByText[text] = tokens;
            _tokenizeMisses++;
            if (_tokenizeDepth == 0) _tokenizeTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            return tokens;
        }

        private int _tokenizeDepth;
        private readonly Dictionary<string, string[]> _keysByText = new(StringComparer.Ordinal);

        /// <summary>A text's quoted-acronym keys, memoized. The keys are per word (whitespace
        /// words, one key at most each), so a path's keys are its parent's plus its last
        /// segment's: the same set as reading the whole path.</summary>
        private string[] KeysOf(string? text)
        {
            if (string.IsNullOrEmpty(text)) return [];
            if (_keysByText.TryGetValue(text, out var keys)) return keys;
            int joint = text.LastIndexOf(PathJoint, StringComparison.Ordinal);
            if (joint > 0)
            {
                var set = new HashSet<string>(KeysOf(text[..joint]), StringComparer.Ordinal);
                set.UnionWith(KeysOf(text[(joint + PathJoint.Length)..]));
                keys = [.. set];
            }
            else
            {
                keys = SeforimDbCatalogTextNormalizer.GetQuotedAbbreviationKeys(text) is { } found ? [.. found] : [];
            }
            if (_keysByText.Count >= MaxMemoized) _keysByText.Clear();
            _keysByText[text] = keys;
            return keys;
        }

        private string SkeletonTermOf(string word)
        {
            if (_skeletonByWord.TryGetValue(word, out var term)) return term;
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            if (_skeletonByWord.Count >= MaxMemoized) _skeletonByWord.Clear();
            term = SeforimDbCatalogTextNormalizer.DecomposeSkeleton(word).Skeleton + SkeletonSeparator + word;
            _skeletonByWord[word] = term;
            _skeletonTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            return term;
        }

        private TimeSpan _tokenizeTime, _skeletonTime, _quotedKeysTime;
        private long _tokenizeCalls, _tokenizeMisses;

        /// <summary>Where document building spent its time (diagnostics for the build log).</summary>
        public string DescribeDocBuildTime() =>
            $"tokenize {_tokenizeTime.TotalSeconds:F1}s ({_tokenizeMisses} of {_tokenizeCalls} calls not memoized), "
            + $"skeletons {_skeletonTime.TotalSeconds:F1}s, quoted keys {_quotedKeysTime.TotalSeconds:F1}s, "
            + $"rest (writing the batch) {(DocBuildTime - _tokenizeTime - _skeletonTime - _quotedKeysTime).TotalSeconds:F1}s";

        /// <summary>MakeDoc, field for field, written into the batch.</summary>
        private void WriteDoc(in CatalogDocInput d, ulong seq)
        {
            var b = _batch;
            b.BeginDocument();
            var pathWords = TokensOf(d.fullTocPath);
            b.AddU64(FieldMainWorkDv, (ulong)d.mainWork);
            b.AddTokens(FieldFullTocPath, d.fullTocPath, pathWords);
            b.AddI64(FieldBookId, d.bookId);
            b.AddI64(FieldLineIndex, d.lineIndex);
            b.AddU64(FieldLevel, (ulong)d.level);
            b.AddI64(FieldTreeOrder, d.treeOrder);
            b.AddI64(FieldTitleLength, d.titleLength);
            b.AddU64(FieldLevelDv, (ulong)d.level);
            b.AddU64(FieldTreeOrderDv, (ulong)d.treeOrder);
            b.AddU64(FieldStructureDv, (ulong)d.structureId);
            b.AddU64(FieldBookIdDv, (ulong)d.bookId);
            b.AddU64(FieldDocSeq, seq);
            b.AddU64(FieldParentIndexed, d.parentIndexed ? 1UL : 0UL);
            if (d.level > 0) b.AddTokens(FieldAddedWords, "", AddedWords(pathWords, d.parentPath));

            // Skeleton terms of every indexed text, one value (docs-only: value bounds do not matter).
            var skeleton = _skeleton;
            skeleton.Clear();
            foreach (var w in pathWords) skeleton.Add(SkeletonTermOf(w));
            if (d.catalogPath.Length > 0)
            {
                var catalogWords = TokensOf(d.catalogPath);
                b.AddTokens(FieldCatalog, d.catalogPath, catalogWords);
                foreach (var w in catalogWords) skeleton.Add(SkeletonTermOf(w));
            }
            if (!string.IsNullOrWhiteSpace(d.authors))
            {
                // One value: the stored authors, indexed with the author words AND the bare quoted
                // acronyms (Lucene's second, unstored value). The search only reads presence on this field.
                var words = new List<string>(TokensOf(d.authors!));
                foreach (var w in words) skeleton.Add(SkeletonTermOf(w));
                long authorKeysStart = System.Diagnostics.Stopwatch.GetTimestamp();
                var authorKeys = KeysOf(d.authors);
                _quotedKeysTime += System.Diagnostics.Stopwatch.GetElapsedTime(authorKeysStart);
                if (authorKeys.Length > 0) words.AddRange(TokensOf(string.Join(" ", authorKeys)));
                b.AddTokens(FieldAuthor, d.authors!, words);
            }
            b.AddTokens(FieldVariantSkeleton, "", skeleton);
            foreach (int categoryId in d.categoryAncestors)
                b.AddString(FieldCategoryAncestor, categoryId.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (d.level == 0)
            {
                b.AddTokens(FieldBookTitle, "", pathWords);
                b.AddString(FieldBookTitleJoined, string.Join(" ", pathWords));
                var neededWords = new HashSet<string>(pathWords, StringComparer.Ordinal);
                if (neededWords.Count > 1) neededWords.RemoveWhere(SeforimDbCatalogRankingKeys.IsOptionalTitleWord);
                if (neededWords.Count == 0) neededWords.UnionWith(pathWords);
                b.AddU64(FieldBookTitleWordsDv, (ulong)neededWords.Count);
                b.AddU64(FieldBookTitleWordCountDv, (ulong)pathWords.Count);
            }
            else
            {
                string leaf = SeforimDbCatalogRankingKeys.LastSegment(d.fullTocPath);
                var leafWords = TokensOf(leaf);
                var titleWords = TokensOf(d.titleLength > 0 && d.titleLength <= d.fullTocPath.Length ? d.fullTocPath.Substring(0, d.titleLength) : d.fullTocPath);
                b.AddTokens(FieldLeafWords, "", leafWords);
                b.AddU64(FieldLeafDistinctWordsDv, (ulong)new HashSet<string>(leafWords, StringComparer.Ordinal).Count);
                b.AddU64(FieldLeafAddsTitleWordDv, leafWords.Exists(w => !titleWords.Contains(w)) ? 1UL : 0UL);
            }
            long keysStart = System.Diagnostics.Stopwatch.GetTimestamp();
            // Every quoted-acronym key of the path, the catalog path and the authors, from the memo.
            var quotedKeys = new HashSet<string>(KeysOf(d.fullTocPath), StringComparer.Ordinal);
            quotedKeys.UnionWith(KeysOf(d.catalogPath));
            quotedKeys.UnionWith(KeysOf(d.authors));
            _quotedKeysTime += System.Diagnostics.Stopwatch.GetElapsedTime(keysStart);
            foreach (string key in quotedKeys) b.AddString(FieldQuotedKey, key);
        }
    }
}
