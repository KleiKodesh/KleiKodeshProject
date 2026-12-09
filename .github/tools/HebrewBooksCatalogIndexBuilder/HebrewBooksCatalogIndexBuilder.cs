// Rebuilds the word index in HebrewBooksCatalog.db, then runs a few searches as a smoke check
// (counts only). Usage: HebrewBooksCatalogIndexBuilder <path to HebrewBooksCatalog.db>
using System.Diagnostics;
using KitveiHakodesh.Core.HebrewBooks;

string db = args[0];
long before = new FileInfo(db).Length;
var sw = Stopwatch.StartNew();
bool rebuilt = HebrewBooksCatalogDbQueries.BuildSearchIndex(db);
Console.WriteLine(rebuilt
    ? $"INDEX built in {sw.ElapsedMilliseconds} ms, size {before} -> {new FileInfo(db).Length}"
    : $"INDEX already up to date ({sw.ElapsedMilliseconds} ms)");

var queries = new HebrewBooksCatalogDbQueries(db);
// Hebrew samples as escapes: a short word, a two-word title, a quoted abbreviation.
foreach (var q in new[] { "\u05E9\u05D5", "\u05E9\u05D5\u05DC\u05D7\u05DF \u05E2\u05E8\u05D5\u05DA", "\u05E9\u05D5\"\u05E2" })
{
    sw.Restart();
    int hits = queries.Search(q, null, 100000).Count;
    Console.WriteLine($"SMOKE words={q.Split(' ').Length} hits={hits} ms={sw.ElapsedMilliseconds}");
    if (hits == 0) { Console.Error.WriteLine("Smoke search found nothing"); return 1; }
}
return 0;
