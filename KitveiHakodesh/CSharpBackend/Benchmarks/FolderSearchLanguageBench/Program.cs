using System.Diagnostics;
using KitveiHakodesh.Core.UserSpace;

// The real folder search (Core UserSpaceFolderTextSearch) over one folder, query by query, in one process:
// the plain-word path (FastDocView's substring pass) against the query-language path (FtsTextQuery per paragraph).
// One cold pass over the files first, then each query RUNS times warm. Prints ms, files searched, files with hits.
string folder = args[0];
int runs = args.Length > 1 ? int.Parse(args[1]) : 3;
string[] queries =
[
    "the",            // plain word: the unchanged path (control)
    "zzqxjv",         // plain, absent: every file read to its end
    "the*",           // wildcard
    "zzqxjv*",        // wildcard, absent
    "the~1",          // fuzzy
    "the and",        // two words (was a phrase)
    "zzqxjv and",     // two words, one absent: the cheap check rejects before tokenizing
    "\"of the\"",     // quoted phrase
    "the and | of",   // OR group
];

Console.WriteLine($"cores {Environment.ProcessorCount}, folder {folder}");
using var search = new UserSpaceFolderTextSearch();

(long ms, int searched, int withHits) Run(string query)
{
    var sw = Stopwatch.StartNew();
    string id = search.Start(query, [folder], [], matchCase: false, searched: null, maxWordDistance: 10, requireOrdered: false);
    UserSpaceFolderTextSearchProgress p;
    int from = 0, withHits = 0;
    do
    {
        Thread.Sleep(20);
        p = search.Poll(id, from);
        from += p.Files.Count; withHits += p.Files.Count;
    } while (!p.Done);
    return (sw.ElapsedMilliseconds, p.FilesSearched, withHits);
}

Console.WriteLine("cold pass (first read of the files):");
var cold = Run("zzqxjv");
Console.WriteLine($"  {cold.ms} ms, {cold.searched} files");
Console.WriteLine($"{"query",-16} {"median ms",10} {"min",8} {"max",8} {"files",7} {"with hits",10}");
foreach (string q in queries)
{
    var times = new List<long>(); int searched = 0, hits = 0;
    for (int i = 0; i < runs; i++) { var r = Run(q); times.Add(r.ms); searched = r.searched; hits = r.withHits; }
    times.Sort();
    Console.WriteLine($"{q,-16} {times[times.Count / 2],10} {times[0],8} {times[^1],8} {searched,7} {hits,10}");
}
