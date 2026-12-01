using FtsLib.Tokenization;
using FtsLibTest.Corpus;
using Lucene.Net.Analysis.Core;
using Lucene.Net.Documents;
using Lucene.Net.Index;
using Lucene.Net.Search;
using Lucene.Net.Search.Similarities;
using Lucene.Net.Store;
using Lucene.Net.Util;
using Microsoft.Data.Sqlite;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;

namespace FtsLibTest.Benchmarks
{
    /// <summary>
    /// <c>folderscoring dbPath outDir [maxBooks]</c> - the scoring test for the planned user-space
    /// index (one index per root folder). Books of the library stand in for files: every book is
    /// one "file" document, except every third book, which is split into 40-line "PDF pages".
    /// The library's top-level shelves stand in for root folders.
    ///
    /// Builds, from the same documents: ONE combined FTS5 index (the reference), ONE FTS5 index per
    /// root, and the same two layouts in Lucene. Then, per query:
    ///   GLOBAL  - per-root hits scored with bm25 over word statistics summed across the roots;
    ///             must give the combined index's scores and order exactly.
    ///   NAIVE   - per-root bm25 merged as is (each root's own statistics).
    ///   LUCENE  - MultiReader over the per-root indexes against one combined Lucene index.
    ///   PAGES   - share of PDF pages in the top 50: one length average, one per kind, no length.
    ///   SPEED   - ORDER BY rank LIMIT 50 vs. an unordered stream vs. the global scoring.
    /// Grep the RESULT lines. CI only (folder-index-scoring-bench.yml).
    /// </summary>
    internal static class FolderIndexScoringBench
    {
        const int PageLines = 40, TopN = 50;
        const double K1 = 1.2, B = 0.75;

        static readonly string[] Queries =
        {
            "שבת", "תפילין", "ברכה", "תשובה", "ירושלים", "שמחה", "גלות", "כוונה", "מיגו", "חזקה",
            "קידוש השם", "ספק ספיקא", "יום טוב", "משה רבינו", "בית המקדש", "אהבת ישראל",
            "שכר ועונש", "בעל תשובה", "הלכה למשה מסיני", "תורה שבעל פה",
        };

        sealed class Doc { public long Id; public int Root; public bool Page; public int Len; }

        public static void Run(string[] args)
        {
            string dbPath = args[1], outDir = args[2];
            int maxBooks = args.Length > 3 ? int.Parse(args[3]) : 4000;
            if (System.IO.Directory.Exists(outDir)) System.IO.Directory.Delete(outDir, true);
            System.IO.Directory.CreateDirectory(outDir);

            var sw = Stopwatch.StartNew();
            var docs = Build(dbPath, outDir, maxBooks, out var rootNames);
            Console.WriteLine($"RESULT BUILD docs={docs.Count} pages={docs.Values.Count(d => d.Page)} roots={rootNames.Count} " +
                              $"tokens={docs.Values.Sum(d => (long)d.Len)} pageTokens={docs.Values.Where(d => d.Page).Sum(d => (long)d.Len)} s={sw.Elapsed.TotalSeconds:F0}");
            PrintSizes(outDir);

            var tokens = new TokenStream();
            var combined = Open(Path.Combine(outDir, "combined.db"));
            var roots = Enumerable.Range(0, rootNames.Count).Select(r => Open(Path.Combine(outDir, $"root{r}.db"))).ToList();

            var lucCombined = DirectoryReader.Open(FSDirectory.Open(new DirectoryInfo(Path.Combine(outDir, "lucene-combined"))));
            var lucRoots = Enumerable.Range(0, rootNames.Count)
                .Select(r => (IndexReader)DirectoryReader.Open(FSDirectory.Open(new DirectoryInfo(Path.Combine(outDir, $"lucene-root{r}"))))).ToArray();
            var lucSingle = new IndexSearcher(lucCombined) { Similarity = new BM25Similarity() };
            var lucMulti = new IndexSearcher(new MultiReader(lucRoots, false)) { Similarity = new BM25Similarity() };

            // Global statistics, as the app would keep them per root: document count, total length (per kind too).
            long n = docs.Count, totalLen = docs.Values.Sum(d => (long)d.Len);
            long nPage = docs.Values.Count(d => d.Page), lenPage = docs.Values.Where(d => d.Page).Sum(d => (long)d.Len);
            double avg = (double)totalLen / n, avgPage = (double)lenPage / Math.Max(1, nPage), avgFile = (double)(totalLen - lenPage) / Math.Max(1, n - nPage);

            foreach (string query in Queries)
            {
                string[] terms = Terms(tokens, query);
                if (terms.Length == 0) continue;
                string match = string.Join(" ", terms.Select(t => "\"" + t + "\""));

                // Reference: the combined index's own bm25.
                sw.Restart();
                var reference = RankTop(combined, match, int.MaxValue);
                double refMs = sw.Elapsed.TotalMilliseconds;
                var refTop = reference.Take(TopN).Select(h => h.Id).ToList();

                // GLOBAL: tf per (doc, term) from each root's own index, scored with summed statistics.
                sw.Restart();
                var tfs = new Dictionary<long, int[]>();
                var df = new long[terms.Length];
                foreach (var root in roots)
                    for (int t = 0; t < terms.Length; t++)
                        foreach (var (doc, tf) in TermFrequencies(root, terms[t]))
                        {
                            df[t]++;
                            if (!tfs.TryGetValue(doc, out var row)) tfs[doc] = row = new int[terms.Length];
                            row[t] = tf;
                        }
                var hits = tfs.Where(kv => kv.Value.All(tf => tf > 0)).Select(kv => kv.Key).ToList();
                var idf = df.Select(x => Idf(n, x)).ToArray();
                var global = hits.Select(id => (Id: id, Score: Bm25(tfs[id], idf, docs[id].Len, avg, B))).OrderBy(h => h.Score).ThenBy(h => h.Id).ToList();
                double globalMs = sw.Elapsed.TotalMilliseconds;

                var refById = reference.ToDictionary(h => h.Id, h => h.Score);
                double maxDiff = global.Count == 0 ? 0 : global.Max(h => refById.TryGetValue(h.Id, out var s) ? Math.Abs(s - h.Score) : double.PositiveInfinity);
                int globalOverlap = Overlap(refTop, global.Take(TopN).Select(h => h.Id));

                // NAIVE: each root's own bm25, merged.
                sw.Restart();
                var naive = roots.SelectMany(r => RankTop(r, match, TopN)).OrderBy(h => h.Score).ThenBy(h => h.Id).Take(TopN).Select(h => h.Id).ToList();
                double naiveMs = sw.Elapsed.TotalMilliseconds;
                int naiveOverlap = Overlap(refTop, naive);

                // Unordered stream: what a streamed search pays before any scoring.
                sw.Restart();
                int streamed = roots.Sum(r => StreamCount(r, match));
                double streamMs = sw.Elapsed.TotalMilliseconds;

                // PAGES: share of PDF pages in the top 50 under three length rules.
                double perKind(long id) => docs[id].Page ? avgPage : avgFile;
                var topOne = global.Take(TopN).ToList();
                var topKind = hits.Select(id => (Id: id, S: Bm25(tfs[id], idf, docs[id].Len, perKind(id), B))).OrderBy(h => h.S).Take(TopN).ToList();
                var topNoLen = hits.Select(id => (Id: id, S: Bm25(tfs[id], idf, docs[id].Len, avg, 0))).OrderBy(h => h.S).Take(TopN).ToList();
                int pagesIn(IEnumerable<long> ids) => ids.Count(id => docs[id].Page);
                int pagesAll = hits.Count(id => docs[id].Page);

                // LUCENE: MultiReader over the roots vs one combined index; and vs FTS5.
                var bq = new BooleanQuery();
                foreach (string t in terms) bq.Add(new TermQuery(new Term("t", t)), Occur.MUST);
                sw.Restart();
                var lSingle = LuceneTop(lucSingle, bq);
                double lucSingleMs = sw.Elapsed.TotalMilliseconds;
                sw.Restart();
                var lMulti = LuceneTop(lucMulti, bq);
                double lucMultiMs = sw.Elapsed.TotalMilliseconds;
                int lucOverlap = Overlap(lSingle.Select(h => h.Id).ToList(), lMulti.Select(h => h.Id));
                double lucDiff = lMulti.Count == 0 ? 0 : lMulti.Zip(lSingle, (a, b) => Math.Abs(a.Score - b.Score)).DefaultIfEmpty(0).Max();
                int lucVsFts = Overlap(refTop, lSingle.Select(h => h.Id));

                int top = Math.Min(TopN, reference.Count);
                Console.WriteLine($"RESULT QUERY \"{query}\" hits={reference.Count} top={top} | " +
                                  $"GLOBAL overlap={globalOverlap}/{top} maxScoreDiff={maxDiff:G3} | NAIVE overlap={naiveOverlap}/{top} | " +
                                  $"LUCENE multi=single {lucOverlap}/{lSingle.Count} scoreDiff={lucDiff:G3} lucene~fts5={lucVsFts}/{top} | " +
                                  $"PAGES all={pagesAll}/{hits.Count} top50: oneAvg={pagesIn(topOne.Select(h => h.Id))} perKind={pagesIn(topKind.Select(h => h.Id))} noLength={pagesIn(topNoLen.Select(h => h.Id))} | " +
                                  $"MS rankAll(combined)={refMs:F1} rankTop50(roots)={naiveMs:F1} stream={streamMs:F1}({streamed}) global={globalMs:F1} lucene1={lucSingleMs:F1} luceneMulti={lucMultiMs:F1}");
            }

            combined.Dispose();
            roots.ForEach(r => r.Dispose());
            lucCombined.Dispose();
            foreach (var r in lucRoots) r.Dispose();
        }

        // ── Build ──────────────────────────────────────────────────────────

        static Dictionary<long, Doc> Build(string dbPath, string outDir, int maxBooks, out List<string> rootNames)
        {
            var docs = new Dictionary<long, Doc>();
            using var src = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = dbPath, Mode = SqliteOpenMode.ReadOnly }.ConnectionString);
            src.Open();
            var content = SeforimLineContent.ForConnection(src);

            // Every book with its top-level shelf, a spread sample of maxBooks.
            var books = new List<(long Id, string Root)>();
            using (var cmd = src.CreateCommand())
            {
                cmd.CommandText =
                    "SELECT b.id, COALESCE((SELECT c.title FROM category_closure cc JOIN category c ON c.id = cc.ancestorId " +
                    "WHERE cc.descendantId = b.categoryId AND c.parentId IS NULL LIMIT 1), " +
                    "(SELECT title FROM category WHERE id = b.categoryId)) FROM book b ORDER BY b.id";
                using var r = cmd.ExecuteReader();
                while (r.Read()) books.Add((r.GetInt64(0), r.IsDBNull(1) ? "?" : r.GetString(1)));
            }
            int stride = Math.Max(1, books.Count / maxBooks);
            books = books.Where((_, i) => i % stride == 0).Take(maxBooks).ToList();
            rootNames = books.Select(b => b.Root).Distinct().ToList();
            var rootOf = rootNames.Select((name, i) => (name, i)).ToDictionary(x => x.name, x => x.i);
            Console.WriteLine($"RESULT ROOTS {string.Join(" | ", rootNames.Select((name, i) => $"{i}={name}({books.Count(b => b.Root == name)})"))}");

            var combined = CreateFts(Path.Combine(outDir, "combined.db"));
            var roots = rootNames.Select((_, i) => CreateFts(Path.Combine(outDir, $"root{i}.db"))).ToList();
            var analyzer = new WhitespaceAnalyzer(LuceneVersion.LUCENE_48);
            IndexWriter LuceneWriter(string name) => new IndexWriter(FSDirectory.Open(new DirectoryInfo(Path.Combine(outDir, name))),
                new IndexWriterConfig(LuceneVersion.LUCENE_48, analyzer) { Similarity = new BM25Similarity(), OpenMode = OpenMode.CREATE });
            var lucCombined = LuceneWriter("lucene-combined");
            var lucRoots = rootNames.Select((_, i) => LuceneWriter($"lucene-root{i}")).ToList();

            var tokens = new TokenStream();
            long nextId = 1;
            using var lines = src.CreateCommand();
            lines.CommandText = "SELECT " + content.ContentColumn("l") + " FROM line l" + content.ContentJoin("l") + " WHERE l.bookId = $b ORDER BY l.lineIndex";
            var bookParam = lines.Parameters.Add("$b", SqliteType.Integer);

            void Emit(int root, bool page, StringBuilder text, int len)
            {
                if (len == 0) return;
                long id = nextId++;
                string body = text.ToString();
                docs[id] = new Doc { Id = id, Root = root, Page = page, Len = len };
                foreach (var (conn, tx) in new[] { combined, roots[root] })
                {
                    using var ins = conn.CreateCommand();
                    ins.Transaction = tx;
                    ins.CommandText = "INSERT INTO docs(rowid, t) VALUES($id, $t)";
                    ins.Parameters.AddWithValue("$id", id);
                    ins.Parameters.AddWithValue("$t", body);
                    ins.ExecuteNonQuery();
                }
                var doc = new Document { new StoredField("id", id), new TextField("t", body, Field.Store.NO) };
                lucCombined.AddDocument(doc);
                lucRoots[root].AddDocument(doc);
            }

            int done = 0;
            foreach (var (bookId, rootName) in books)
            {
                int root = rootOf[rootName];
                bool paged = bookId % 3 == 0;
                var text = new StringBuilder();
                int len = 0, lineCount = 0;
                bookParam.Value = bookId;
                using (var r = lines.ExecuteReader())
                    while (r.Read())
                    {
                        foreach (var tok in tokens.Tokenize(content.Read(r, 0)))
                        {
                            string term = Clean(tok.NormSpan);
                            if (term.Length == 0) continue;
                            text.Append(term).Append(' ');
                            len++;
                        }
                        if (paged && ++lineCount % PageLines == 0) { Emit(root, true, text, len); text.Clear(); len = 0; }
                    }
                Emit(root, paged, text, len);
                if (++done % 500 == 0) Console.WriteLine($"books {done}/{books.Count}, docs {docs.Count}");
            }

            foreach (var (conn, tx) in roots.Append(combined)) { tx.Commit(); Exec(conn, "INSERT INTO docs(docs) VALUES('optimize')"); conn.Dispose(); }
            foreach (var w in lucRoots.Append(lucCombined)) { w.ForceMerge(1); w.Dispose(); }
            return docs;
        }

        static (SqliteConnection, SqliteTransaction) CreateFts(string path)
        {
            var conn = new SqliteConnection("Data Source=" + path);
            conn.Open();
            Exec(conn, "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=65536;");
            // The planned layout for files: contentless, positions kept (word distance), lengths kept (bm25).
            Exec(conn, "CREATE VIRTUAL TABLE docs USING fts5(t, content='', detail=full, tokenize='ascii')");
            return (conn, conn.BeginTransaction());
        }

        // ── Query helpers ──────────────────────────────────────────────────

        static SqliteConnection Open(string path)
        {
            var conn = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly }.ConnectionString);
            conn.Open();
            Exec(conn, "CREATE VIRTUAL TABLE temp.vocab USING fts5vocab(main, docs, instance)");
            return conn;
        }

        static List<(long Id, double Score)> RankTop(SqliteConnection conn, string match, int limit)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT rowid, bm25(docs) FROM docs WHERE docs MATCH $q ORDER BY rank" + (limit == int.MaxValue ? "" : " LIMIT " + limit);
            cmd.Parameters.AddWithValue("$q", match);
            var list = new List<(long, double)>();
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add((r.GetInt64(0), r.GetDouble(1)));
            return list.OrderBy(h => h.Item2).ThenBy(h => h.Item1).ToList();
        }

        static int StreamCount(SqliteConnection conn, string match)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT rowid FROM docs WHERE docs MATCH $q";
            cmd.Parameters.AddWithValue("$q", match);
            int count = 0;
            using var r = cmd.ExecuteReader();
            while (r.Read()) count++;
            return count;
        }

        static IEnumerable<(long Doc, int Tf)> TermFrequencies(SqliteConnection conn, string term)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = "SELECT doc, count(*) FROM vocab WHERE term = $t GROUP BY doc";
            cmd.Parameters.AddWithValue("$t", term);
            using var r = cmd.ExecuteReader();
            while (r.Read()) yield return (r.GetInt64(0), r.GetInt32(1));
        }

        static List<(long Id, double Score)> LuceneTop(IndexSearcher searcher, Query q)
        {
            var top = searcher.Search(q, TopN);
            return top.ScoreDocs.Select(sd => ((long)searcher.Doc(sd.Doc).GetField("id").GetInt64Value(), (double)sd.Score)).ToList();
        }

        // FTS5's bm25 (negative: lower is better), fed with any statistics.
        static double Idf(long n, long df)
        {
            double idf = Math.Log((n - df + 0.5) / (df + 0.5));
            return idf <= 0 ? 1e-6 : idf;
        }

        static double Bm25(int[] tf, double[] idf, int len, double avgLen, double b)
        {
            double score = 0;
            for (int i = 0; i < tf.Length; i++)
                score += idf[i] * (tf[i] * (K1 + 1)) / (tf[i] + K1 * (1 - b + b * len / avgLen));
            return -score;
        }

        static int Overlap(List<long> a, IEnumerable<long> b) { var set = new HashSet<long>(a); return b.Count(set.Contains); }

        static string[] Terms(TokenStream tokens, string query)
            => tokens.Tokenize(query).Select(t => Clean(t.NormSpan)).Where(t => t.Length > 0).ToArray();

        // FTS5's 'ascii' tokenizer splits on ASCII punctuation; drop it so both engines see the same words.
        static string Clean(ReadOnlySpan<char> word)
        {
            var sb = new StringBuilder(word.Length);
            foreach (char c in word) if (c > 127 || char.IsLetterOrDigit(c)) sb.Append(c);
            return sb.ToString();
        }

        static void Exec(SqliteConnection conn, string sql) { using var cmd = conn.CreateCommand(); cmd.CommandText = sql; cmd.ExecuteNonQuery(); }

        static void PrintSizes(string outDir)
        {
            long Size(string p) => File.Exists(p) ? new FileInfo(p).Length
                : System.IO.Directory.Exists(p) ? new DirectoryInfo(p).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) : 0;
            var rootsFts = System.IO.Directory.GetFiles(outDir, "root*.db").Sum(f => new FileInfo(f).Length);
            var rootsLuc = System.IO.Directory.GetDirectories(outDir, "lucene-root*").Sum(Size);
            Console.WriteLine($"RESULT SIZE fts5 combined={Size(Path.Combine(outDir, "combined.db")) >> 20}MB roots={rootsFts >> 20}MB | " +
                              $"lucene combined={Size(Path.Combine(outDir, "lucene-combined")) >> 20}MB roots={rootsLuc >> 20}MB");
        }
    }
}
