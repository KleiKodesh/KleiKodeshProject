using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.SeforimDbCatalog;

/// <summary>
/// The catalog index on the search engine's generic documents API: the schema this host
/// declares, and the documents it feeds. The engine knows no catalog: every field, its role
/// and every token come from here (the host tokenizes with SeforimDbCatalogTextNormalizer,
/// as the Lucene analyzer did). Same field names and values as the Lucene index, plus
/// <c>docSeq</c>: the order the documents were added in, which replaces Lucene's doc id
/// wherever the search breaks ties by it, so results do not depend on segment layout.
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
        "{\"name\":\"docSeq\",\"type\":\"u64\",\"fast\":true}]}";

    /// <summary>One catalog document's inputs (what MakeDoc took).</summary>
    internal readonly record struct CatalogDocInput(
        string catalogPath, string? authors, int bookId, int lineIndex, string fullTocPath, int titleLength, int level,
        long treeOrder, int structureId, int[] categoryAncestors, int mainWork);

    /// <summary>Where the build writes its documents.</summary>
    internal interface ICatalogDocSink
    {
        void Add(in CatalogDocInput doc);
        void Commit();
    }

    /// <summary>The engine writer: documents are buffered and sent in batches.</summary>
    internal sealed class EngineCatalogDocSink(DocumentsWriter writer) : ICatalogDocSink
    {
        private const int Batch = 2000;
        private const int MaxMemoized = 50_000;
        private readonly List<Dictionary<string, object?>> _pending = new(Batch);
        private readonly Dictionary<string, List<string>> _tokensByText = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _skeletonByWord = new(StringComparer.Ordinal);
        private ulong _seq;

        public void Add(in CatalogDocInput d)
        {
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            _pending.Add(EngineDoc(d, _seq++));
            DocBuildTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            if (_pending.Count >= Batch) Flush();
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
            if (_pending.Count == 0) return;
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            writer.Add(_pending);
            EngineAddTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            _pending.Clear();
        }

        private List<string> TokensOf(string text)
        {
            _tokenizeCalls++;
            if (_tokensByText.TryGetValue(text, out var tokens)) return tokens;
            long start = System.Diagnostics.Stopwatch.GetTimestamp();
            if (_tokensByText.Count >= MaxMemoized) _tokensByText.Clear();
            tokens = SeforimDbCatalogTextNormalizer.Tokenize(text);
            _tokensByText[text] = tokens;
            _tokenizeMisses++;
            _tokenizeTime += System.Diagnostics.Stopwatch.GetElapsedTime(start);
            return tokens;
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
            + $"rest (field dictionaries) {(DocBuildTime - _tokenizeTime - _skeletonTime - _quotedKeysTime).TotalSeconds:F1}s";

        /// <summary>Host tokens as the engine takes them: the stored text and its words in order.</summary>
        private static Dictionary<string, object?> Tokens(string storedText, IEnumerable<string> words)
        {
            var list = new List<object?>();
            foreach (var w in words) list.Add(new Dictionary<string, object?> { ["text"] = w });
            return new Dictionary<string, object?> { ["text"] = storedText, ["tokens"] = list };
        }

        /// <summary>MakeDoc, field for field, as engine values.</summary>
        private Dictionary<string, object?> EngineDoc(in CatalogDocInput d, ulong seq)
        {
            var doc = new Dictionary<string, object?>
            {
                [FieldMainWorkDv] = (ulong)d.mainWork,
                [FieldFullTocPath] = Tokens(d.fullTocPath, TokensOf(d.fullTocPath)),
                [FieldBookId] = (long)d.bookId,
                [FieldLineIndex] = (long)d.lineIndex,
                [FieldLevel] = (ulong)d.level,
                [FieldTreeOrder] = d.treeOrder,
                [FieldTitleLength] = (long)d.titleLength,
                [FieldLevelDv] = (ulong)d.level,
                [FieldTreeOrderDv] = (ulong)d.treeOrder,
                [FieldStructureDv] = (ulong)d.structureId,
                [FieldBookIdDv] = (ulong)d.bookId,
                [FieldDocSeq] = seq,
            };
            // Skeleton terms of every indexed text, one value (docs-only: value bounds do not matter).
            var skeleton = new List<string>();
            foreach (var w in TokensOf(d.fullTocPath)) skeleton.Add(SkeletonTermOf(w));
            if (d.catalogPath.Length > 0)
            {
                doc[FieldCatalog] = Tokens(d.catalogPath, TokensOf(d.catalogPath));
                foreach (var w in TokensOf(d.catalogPath)) skeleton.Add(SkeletonTermOf(w));
            }
            if (!string.IsNullOrWhiteSpace(d.authors))
            {
                // One value: the stored authors, indexed with the author words AND the bare quoted
                // acronyms (Lucene's second, unstored value). The search only reads presence on this field.
                var words = new List<string>(TokensOf(d.authors!));
                foreach (var w in words) skeleton.Add(SkeletonTermOf(w));
                long authorKeysStart = System.Diagnostics.Stopwatch.GetTimestamp();
                var authorKeys = SeforimDbCatalogTextNormalizer.GetQuotedAbbreviationKeys(d.authors);
                _quotedKeysTime += System.Diagnostics.Stopwatch.GetElapsedTime(authorKeysStart);
                if (authorKeys is not null) words.AddRange(TokensOf(string.Join(" ", authorKeys)));
                doc[FieldAuthor] = Tokens(d.authors!, words);
            }
            doc[FieldVariantSkeleton] = Tokens("", skeleton);
            var ancestors = new List<object?>();
            foreach (int categoryId in d.categoryAncestors)
                ancestors.Add(categoryId.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (ancestors.Count > 0) doc[FieldCategoryAncestor] = ancestors;
            if (d.level == 0)
            {
                var titleWords = TokensOf(d.fullTocPath);
                doc[FieldBookTitle] = Tokens("", titleWords);
                doc[FieldBookTitleJoined] = string.Join(" ", titleWords);
                var neededWords = new HashSet<string>(titleWords, StringComparer.Ordinal);
                if (neededWords.Count > 1) neededWords.Remove(SeforimDbCatalogRankingKeys.GenericTitleWord);
                doc[FieldBookTitleWordsDv] = (ulong)neededWords.Count;
                doc[FieldBookTitleWordCountDv] = (ulong)titleWords.Count;
            }
            else
            {
                string leaf = SeforimDbCatalogRankingKeys.LastSegment(d.fullTocPath);
                var leafWords = TokensOf(leaf);
                var titleWords = TokensOf(d.titleLength > 0 && d.titleLength <= d.fullTocPath.Length ? d.fullTocPath.Substring(0, d.titleLength) : d.fullTocPath);
                doc[FieldLeafWords] = Tokens("", leafWords);
                doc[FieldLeafDistinctWordsDv] = (ulong)new HashSet<string>(leafWords, StringComparer.Ordinal).Count;
                doc[FieldLeafAddsTitleWordDv] = leafWords.Exists(w => !titleWords.Contains(w)) ? 1UL : 0UL;
            }
            var keys = new List<object?>();
            long keysStart = System.Diagnostics.Stopwatch.GetTimestamp();
            var quotedKeys = QuotedKeysOf(d.fullTocPath, d.catalogPath, d.authors);
            _quotedKeysTime += System.Diagnostics.Stopwatch.GetElapsedTime(keysStart);
            foreach (string key in quotedKeys) keys.Add(key);
            if (keys.Count > 0) doc[FieldQuotedKey] = keys;
            return doc;
        }
    }
}
