// Builds the catalog index over a seforim.db a few times and prints one BUILD line per run:
// total time, documents, and the per-stage breakdown the indexer records.
// Usage: CatalogIndexBench <seforim.db> <index folder> [runs]
using System.Diagnostics;
using KitveiHakodesh.Core.SeforimDbCatalog;

string dbPath = args[0];
string indexPath = args[1];
int runs = args.Length > 2 ? int.Parse(args[2]) : 2;

Console.WriteLine($"DB {new FileInfo(dbPath).Length / (1024 * 1024)} MB, cores {Environment.ProcessorCount}");
for (int run = 1; run <= runs; run++)
{
    if (Directory.Exists(indexPath)) Directory.Delete(indexPath, recursive: true);
    Directory.CreateDirectory(indexPath);
    using var index = new SeforimDbCatalogIndex(indexPath, dbPath);
    var sw = Stopwatch.StartNew();
    int docs = index.BuildAndSwitch("bench");
    sw.Stop();
    long bytes = Directory.EnumerateFiles(indexPath).Sum(f => new FileInfo(f).Length);
    Console.WriteLine($"BUILD run {run}: {sw.Elapsed.TotalSeconds:F1}s, {docs} docs, index {bytes / (1024 * 1024)} MB");
    Console.WriteLine($"STAGES run {run}: {index.LastBuildStages}");
}
