using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodesh.Semantic.Pardes;

// Usage: SemanticSearchCheck <work folder> <testdata folder>
//        SemanticSearchCheck otzaria <model | app> <seforim.db> <index folder> <queries.txt> [extra library db]
//        SemanticSearchCheck otzaria-embed <model folder> <ref.json> (Daas: token ids and vectors of Otzaria's own query_encoder.py)
//        SemanticSearchCheck query-parity <model folder> <graph or -> <queries.txt> (Rust vs C# query model, KitveiHakodesh.Semantic)
//        SemanticSearchCheck embed-dump <model folder> <graph or -> <queries.txt> <out.jsonl> (the app's query embedders, to compare with another implementation)
//        SemanticSearchCheck pardes-joint <folder with pardes-model and pardes.vec.lucene> <ref.json of joint_reference.py>
//        SemanticSearchCheck pardes-beside <Pardes's databases folder> <seforim.db of another library> <queries.txt> (CI only: deletes lines of that db)
//        SemanticSearchCheck otzaria-find <model> <version>... (GH_TOKEN for the API reference)
//        SemanticSearchCheck knn-parity <pardes.vec.lucene folder> <vectors.f32> (the C# Pardes reader against the Rust one)
//        SemanticSearchCheck chunkkey-fuzz <chunkkey-ref exe> <books> <seed> (the C# Otzaria chunker against the engine's, generated books)
//        SemanticSearchCheck chunkkey-parity <seforim.db> <chunkkey-ref exe> <store file> (the C# chunk-key store against the engine's keys, every book)
//        SemanticSearchCheck journey <new-user | apps | otzaria> <he fullTextSearch.json> ... (CI only: writes the other apps' folders in %AppData%)
if (args.Length > 0 && args[0] == "chunkkey-fuzz") return ChunkKeyParityCheck.Fuzz(args[1], int.Parse(args[2]), int.Parse(args[3]));
if (args.Length > 0 && args[0] == "chunkkey-parity") return ChunkKeyLibraryCheck.Run(Path.GetFullPath(args[1]), args[2], Path.GetFullPath(args[3]));
//        SemanticSearchCheck oxv-queries <model folder or -> <graph or -> <queries.txt> <dims> <out.f32> (query vectors for oxv-parity)
//        SemanticSearchCheck oxv-parity <vector set folder> <queries.f32> <oxv-ref dump> (the C# Otzaria set reader and scan against the Rust one)
if (args.Length > 0 && args[0] == "oxv-queries") return OxvParityCheck.Queries(args[1], args[2], args[3], int.Parse(args[4]), args[5]);
if (args.Length > 0 && args[0] == "oxv-release") return OxvInstallParityCheck.Release(Path.GetFullPath(args[1]));
if (args.Length > 0 && args[0] == "oxv-install-parity") return OxvInstallParityCheck.Run(args[1], Path.GetFullPath(args[2]), Path.GetFullPath(args[3]), args[4]);
if (args.Length > 0 && args[0] == "oxv-lock-hold") return OxvInstallParityCheck.LockHold(Path.GetFullPath(args[1]), int.Parse(args[2]));
if (args.Length > 0 && args[0] == "oxv-lock-try") return OxvInstallParityCheck.LockTry(Path.GetFullPath(args[1]));
if (args.Length > 0 && args[0] == "oxv-rename-open") return OxvInstallParityCheck.RenameOpen(Path.GetFullPath(args[1]));
if (args.Length > 0 && args[0] == "oxv-disk-full") return OxvInstallParityCheck.DiskFull(Path.GetFullPath(args[1]));
if (args.Length > 0 && args[0] == "oxv-parity") return OxvParityCheck.Run(Path.GetFullPath(args[1]), args[2], args[3]);
if (args.Length > 0 && args[0] == "knn-parity") return KnnParityCheck.Run(Path.GetFullPath(args[1]), args[2]);
if (args.Length > 0 && args[0] == "journey") return await JourneyCheck.Run(args[1], args[2..]);
if (args.Length > 0 && args[0] == "journey-child") return await JourneyCheck.Child(args[1], long.Parse(args[2]));
if (args.Length > 0 && args[0] == "query-parity") return QueryParityCheck.Run(args[1], args[2], args[3]);
if (args.Length > 0 && args[0] == "embed-dump") return EmbedDump(args[1], args[2], args[3], args[4]);
if (args.Length > 0 && args[0] == "pardes-beside") return await PardesPackCheck.RunBeside(args[1], Path.GetFullPath(args[2]), args[3]);
if (args.Length > 0 && args[0] == "pardes-joint") return PardesPackCheck.Run(Path.GetFullPath(args[1]), args[2]);
if (args.Length > 0 && args[0] == "otzaria-find")
    return await OtzariaFindCheck.Run(args.Skip(2).Select(int.Parse), Environment.GetEnvironmentVariable("GH_TOKEN"), OtzariaCheck.Model(args[1]));
if (args.Length > 0 && args[0] == "otzaria-embed") return OtzariaCheck.Embed(args[1], args[2]);
if (args.Length > 0 && args[0] == "otzaria-feed-install")
    return await OtzariaFindCheck.Install(int.Parse(args[1]), Path.GetFullPath(args[2]), int.Parse(args[3]), args[4] == "chain",
        Environment.GetEnvironmentVariable("GH_TOKEN"));
if (args.Length > 0 && args[0] == "otzaria-catalog")
    return await OtzariaFindCheck.Catalog();
if (args.Length > 0 && args[0] == "otzaria") return await OtzariaCheck.Run(args[1] == "app" ? null : OtzariaCheck.Model(args[1]), args[2], args[3], args[4], args.Length > 5 ? args[5] : null);
string work = Path.GetFullPath(args[0]);
string data = Path.GetFullPath(args[1]);
const string Library = "v3-20261012193827";
int failures = 0;
Console.WriteLine($"cpu: {Environment.GetEnvironmentVariable("PROCESSOR_IDENTIFIER")}; avx2 {System.Runtime.Intrinsics.X86.Avx2.IsSupported}, avx512 {System.Runtime.Intrinsics.X86.Avx512F.IsSupported}, avx-vnni {System.Runtime.Intrinsics.X86.AvxVnni.IsSupported}");
void Fail(string what) { failures++; Console.WriteLine("FAIL " + what); }

// 1. Install the pack beside a library of that release, the way the app does.
Directory.CreateDirectory(work);
File.WriteAllText(Path.Combine(work, "release_info.txt"), Library);
string db = Path.Combine(work, "seforim.db");
using var http = new HttpClient();
var sw = System.Diagnostics.Stopwatch.StartNew();
var releases = await SemanticPackReleases.ListAsync(http, default);
var newest = SemanticPackReleases.NewestFor(releases, Library) ?? throw new InvalidOperationException("no pack for " + Library);
Console.WriteLine($"pack {newest.Tag}, {newest.Bundle.Size >> 20} MB");
var before = SemanticPackLocation.Find(db, work);
if (!before.Fits)
{
    string last = "";
    await new SemanticPackInstaller(http, work).InstallAsync(newest, before, swapNow: true, p =>
    {
        if (p.Phase != last) Console.WriteLine($"  {p.Phase} ({sw.Elapsed.TotalMinutes:F1} min)");
        last = p.Phase;
    }, default);
}
var pack = SemanticPackLocation.Find(db, work);
Console.WriteLine($"installed: fits {pack.Fits}, source {pack.Source}, pack {pack.Pack}, {pack.Vectors} vectors, {pack.Bytes >> 20} MB");
if (!pack.Fits || pack.Vectors != 4817891) Fail("pack not installed as expected");

// 2. Token ids, 3. query vectors.
string[] queries = File.ReadAllLines(Path.Combine(data, "queries.txt"));
string[] ids = File.ReadAllLines(Path.Combine(data, "token-ids.txt"));
float[] expected = new float[new FileInfo(Path.Combine(data, "vectors.f32")).Length / 4];
Buffer.BlockCopy(File.ReadAllBytes(Path.Combine(data, "vectors.f32")), 0, expected, 0, expected.Length * 4);
using var embedder = SemanticQueryModel.Open(pack.ModelDir, null);
int idDiffs = 0;
double minCos = 1;
var vectors = new List<float[]>();
sw.Restart();
for (int q = 0; q < queries.Length; q++)
{
    string got = string.Join(' ', embedder.QueryTokens(queries[q]));
    if (got != ids[q]) { idDiffs++; Console.WriteLine($"  token ids differ at query {q + 1}"); }
    float[] v = embedder.Embed(queries[q]);
    vectors.Add(v);
    double dot = 0, a = 0, b = 0;
    for (int i = 0; i < v.Length; i++)
    {
        float e = expected[q * v.Length + i];
        dot += v[i] * e; a += v[i] * v[i]; b += e * e;
    }
    minCos = Math.Min(minCos, dot / Math.Sqrt(a * b));
}
Console.WriteLine($"tokens: {queries.Length - idDiffs}/{queries.Length} identical; vectors: min cosine {minCos:F6}; embed {sw.Elapsed.TotalMilliseconds / queries.Length:F1} ms/query");
if (idDiffs > 0) Fail("token ids differ");
// ONNX Runtime's fused int8 kernels on AVX2-only CPUs (no AVX-512) compute slightly otherwise (min cosine 0.997,
// 3 of 64 lists changed): Pardes's own app gives the same there, so only those CPUs get the looser bound.
bool exactCpu = System.Runtime.Intrinsics.X86.Avx512F.IsSupported;
Console.WriteLine($"cpu: avx512 {exactCpu}");
if (minCos < (exactCpu ? 0.999 : 0.99)) Fail("query vectors differ");

// 4. k-NN hits.
using var index = VectorKnnIndex.Open(pack.IndexDir, ["vec", "vec_base"], "line_id", "book_id");
sw.Restart();
index.Prefetch();
Console.WriteLine($"prefetch {sw.Elapsed.TotalMinutes:F1} min");
string[] hits = File.ReadAllLines(Path.Combine(data, "hits.txt"));
int same = 0, top10 = 0;
sw.Restart();
for (int q = 0; q < queries.Length; q++)
{
    var got = index.Search(vectors[q]).Hits.Select(h => h.Id).ToList();
    var want = hits[q].Split(' ').Select(long.Parse).ToList();
    if (got.SequenceEqual(want)) same++;
    if (got.Take(10).SequenceEqual(want.Take(10))) top10++;
}
Console.WriteLine($"hits: {same}/{queries.Length} lists identical, {top10}/{queries.Length} top-10 identical; search {sw.Elapsed.TotalMilliseconds / queries.Length:F1} ms/query");
if (top10 < queries.Length - (exactCpu ? 2 : 4)) Fail("k-NN hits differ");

// 5. Nakdan on the same ONNX Runtime.
string plain = "בראשית ברא אלהים";
if (KitveiHakodesh.Core.Nakdan.NakdimonNakdan.IsInstalled)
{
    string voweled = KitveiHakodesh.Core.Nakdan.NakdimonNakdan.Vowelize(plain, default);
    int marks = voweled.Count(c => c >= 'ְ' && c <= 'ׇ');
    Console.WriteLine($"nakdan: {plain.Length} -> {voweled.Length} chars, {marks} marks");
    if (marks == 0) Fail("nakdan added no marks");
}
else Fail("nakdan model not found beside the exe");

Console.WriteLine(failures == 0 ? "ALL OK" : $"{failures} FAILED");
return failures == 0 ? 0 : 1;

// The app's query model (KitveiHakodesh.Semantic's, through SemanticQueryModel), one JSON object per query line: token ids and vector,
// to compare with another implementation.
static int EmbedDump(string modelDir, string graph, string queriesFile, string outFile)
{
    var queries = File.ReadAllLines(queriesFile).Select(q => q.Trim()).Where(q => q.Length > 0).ToList();
    using var output = new StreamWriter(outFile, false, new System.Text.UTF8Encoding(false));
    void Write(string q, long[] ids, float[] vector) =>
        output.WriteLine(System.Text.Json.JsonSerializer.Serialize(new { query = q, ids, vector }));
    using (var m = SemanticQueryModel.Open(modelDir, graph == "-" ? null : graph))
        foreach (var q in queries) Write(q, m.QueryTokens(q), m.Embed(q));
    Console.WriteLine($"{queries.Count} queries");
    return 0;
}
