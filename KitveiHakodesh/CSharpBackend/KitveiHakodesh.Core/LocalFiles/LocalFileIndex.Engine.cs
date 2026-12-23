#nullable enable
using System.Text;
using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.LocalFiles
{
    // The local-file index on the search engine's generic documents API (the port off Lucene).
    // The host declares the schema; every field holds what its Lucene namesake holds (written from
    // the same DocumentParts). path_sort_dv is gone: its key is the path upper-cased, so the host
    // derives it from the path column. The format stamp travels in the commit payload.
    public sealed partial class LocalFileIndex
    {
        /// <summary>The engine index's document format (the payload of every commit). A different
        /// or missing stamp starts the index over, as the Lucene format file did.</summary>
        internal const string EngineIndexFormatVersion = "10";   // 10: recrawl once, earlier journal catch-ups lost new and renamed files
        internal const string EnginePayloadPrefix = "local-files-format=";
        internal static string EnginePayload => EnginePayloadPrefix + EngineIndexFormatVersion;

        // Word fields hold one raw term per value (the host splits; no engine tokenizer).
        // name_seq is fed host-tokenized with positions (the words in order).
        internal const string EngineSchemaSpec = """
            {"fields":[
              {"name":"path","type":"text","indexed":true,"fast":true,"stored":true},
              {"name":"parent","type":"text","indexed":true},
              {"name":"date","type":"i64","fast":true,"stored":true},
              {"name":"name_words","type":"text","indexed":true},
              {"name":"folder_words","type":"text","indexed":true},
              {"name":"alias_terms","type":"text","indexed":true},
              {"name":"name_alias_terms","type":"text","indexed":true},
              {"name":"path_trigrams","type":"text","indexed":true},
              {"name":"name_seq","type":"text","indexed":true,"positions":true},
              {"name":"quoted_keys","type":"text","indexed":true},
              {"name":"name_shape","type":"u64","fast":true},
              {"name":"addin_name","type":"text","indexed":true,"stored":true},
              {"name":"addin_name_display","type":"text","stored":true}]}
            """;

        internal const string ENG_NAME_SHAPE = "name_shape";   // = name_shape_dv

        /// <summary>The folder a document is directly in, as the walk spells folders: lower case, no trailing separator ("c:" for a file
        /// at a drive's root). One exact term per document: a folder's own files are one term lookup, not a range of the whole path.</summary>
        internal const string FLD_PARENT = "parent";

        internal static string ParentTerm(string lowerPath)
        {
            int cut = lowerPath.LastIndexOf('\\');
            return cut > 0 ? lowerPath.Substring(0, cut) : "";
        }

        /// <summary>The engine document of one path: the same values as <see cref="MakeDocument(DocumentParts)"/>.</summary>
        internal static Dictionary<string, object?> MakeEngineDocument(DocumentParts parts)
        {
            var doc = new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                [FLD_PATH] = parts.LowerPath,
                [FLD_PARENT] = ParentTerm(parts.LowerPath),
                [FLD_DATE] = parts.Date,
                [ENG_NAME_SHAPE] = (ulong)parts.Shape,
            };
            static void Words(Dictionary<string, object?> d, string field, IEnumerable<string> values)
            {
                var list = values as IList<string> ?? values.ToList();
                if (list.Count > 0) d[field] = list.ToArray();
            }
            Words(doc, FLD_NAME_WORDS, parts.NameWords);
            Words(doc, FLD_FOLDER_WORDS, parts.FolderWords);
            Words(doc, FLD_ALIAS_TERMS, parts.AliasTerms);
            Words(doc, FLD_NAME_ALIAS_TERMS, parts.NameAliasTerms);
            Words(doc, FLD_PATH_TRIGRAMS, parts.Trigrams);
            Words(doc, FLD_QUOTED_KEYS, parts.QuotedKeys);
            if (parts.NameTokens.Count > 0)
            {
                // Lucene's analyzer split the joined words on spaces: the same tokens, positions 0..n-1.
                var tokens = new List<object?>();
                foreach (var word in string.Join(" ", parts.NameTokens).Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries))
                    tokens.Add(new Dictionary<string, object?> { ["text"] = word, ["position"] = tokens.Count });
                doc[FLD_NAME_SEQ] = new Dictionary<string, object?> { ["text"] = string.Join(" ", parts.NameTokens), ["tokens"] = tokens };
            }
            if (!string.IsNullOrEmpty(parts.AddinName))
            {
                doc[FLD_ADDIN_NAME] = parts.AddinName.ToLowerInvariant();
                doc[FLD_ADDIN_NAME_DISPLAY] = parts.AddinName;
            }
            return doc;
        }

        /// <summary>The query for one path's document (Lucene: new Term(FLD_PATH, lowerPath)).</summary>
        internal static string EnginePathTermQuery(string lowerPath)
            => "{\"type\":\"term\",\"field\":\"" + FLD_PATH + "\",\"value\":" + JsonString(lowerPath) + "}";

        /// <summary>A path wildcard (Lucene WildcardQuery on FLD_PATH; the same <c>*</c> <c>?</c> and
        /// <c>\</c> escape, so <see cref="EscapeWildcard"/> patterns carry over unchanged).</summary>
        internal static string EnginePathWildcardQuery(string pattern)
            => "{\"type\":\"wildcard\",\"field\":\"" + FLD_PATH + "\",\"pattern\":" + JsonString(pattern) + "}";

        internal static string JsonString(string s)
        {
            var sb = new StringBuilder(s.Length + 2).Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }

        /// <summary>
        /// The writer calls the index makes, on the engine: the same operations as Lucene's
        /// IndexWriter as LocalFileIndex uses it (DeleteAll, AddDocument, UpdateDocument by path,
        /// DeleteDocuments by path term or path wildcard, Commit). Adds are buffered and sent in
        /// batches; every delete first flushes, so operations keep their order (an update is a
        /// delete of the path, then the add: the engine's delete reaches only earlier documents).
        /// Thread-safe as Lucene's IndexWriter is: live USN threads, folder watchers, the rescan and
        /// the build write through the one writer, each call under one lock.
        /// </summary>
        internal sealed class EngineWriter : IDisposable
        {
            private const int Batch = 2000;
            private readonly DocumentsWriter _writer;
            private readonly List<Dictionary<string, object?>> _pending = new();
            private readonly object _lock = new();

            public EngineWriter(DocumentsWriter writer) => _writer = writer;

            public void DeleteAll() { lock (_lock) { _pending.Clear(); _writer.Delete("{\"type\":\"all\"}"); } }

            public void AddDocument(DocumentParts parts)
            {
                var doc = MakeEngineDocument(parts);
                lock (_lock)
                {
                    _pending.Add(doc);
                    if (_pending.Count >= Batch) Flush();
                }
            }

            public void UpdateDocument(string lowerPath, DocumentParts parts)
            {
                var doc = MakeEngineDocument(parts);
                lock (_lock)
                {
                    DeleteDocuments(EnginePathTermQuery(lowerPath));
                    _pending.Add(doc);
                    if (_pending.Count >= Batch) Flush();
                }
            }

            public void DeletePath(string lowerPath) => DeleteDocuments(EnginePathTermQuery(lowerPath));

            public void DeleteWildcard(string pattern) => DeleteDocuments(EnginePathWildcardQuery(pattern));

            /// <summary>Deletes the documents an engine query (JSON) matches.</summary>
            public void DeleteQuery(string queryJson) => DeleteDocuments(queryJson);

            private void DeleteDocuments(string queryJson) { lock (_lock) { Flush(); _writer.Delete(queryJson); } }

            public void Commit() { lock (_lock) { Flush(); _writer.Commit(EnginePayload); } }

            private void Flush()
            {
                if (_pending.Count == 0) return;
                try { _writer.Add(_pending.Select(d => (IEnumerable<KeyValuePair<string, object?>>)d)); }
                finally { _pending.Clear(); }
            }

            /// <summary>Commits pending work, then closes the writer: Lucene's IndexWriter.Dispose
            /// commits too (commit on close), so a writer dropped without Commit loses nothing.</summary>
            public void Dispose()
            {
                try { Commit(); }
                finally { _writer.Dispose(); }
            }
        }
    }
}
