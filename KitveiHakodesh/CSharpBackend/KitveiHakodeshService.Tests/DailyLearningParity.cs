// Daily-learning book lookup: the OLD SeforimDbQueries.FindBooksByName (whole catalog + a folded-
// title index in memory, copied verbatim below as the judge) against the NEW one (candidate
// books per name by SQL). Every name group the home page sends must give the same book id.
//
// The groups are NOT re-derived in C#: hebcal's schedules (Rambam, Nach yomi, Mishna yomit,
// Yerushalmi, Chofetz Chaim...) would have to be ported table by table. They come from the real
// frontend code instead - vue-frontend/src/features/home/homeDailyLearningGroups.fixture.test.ts
// runs homeDailyLearningItems.ts for every day of a range and writes each distinct
// (cycle, name group) with how many days sent it.
//
// Usage: dotnet run -c Release -- --daily-learning-parity --db <seforim.db> --groups <groups.json>
// Exit 0 = no mismatch; 1 = a mismatch (or a group the new code threw on); 2 = bad input.
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

internal static class DailyLearningParity
{
    private sealed record Item(string Cycle, List<BookNameQuery> Books, int Days, string FirstDate);

    private sealed class CycleCounts
    {
        public int Groups, DayItems, Both, Mismatch, MissNew, MissOld, MissBoth;
    }

    /// <param name="allTitles">Also every library book's own title, bare and inside its root
    /// category and its full category path (cycle names "all-titles-*"): a stress far beyond the
    /// daily cycles for the candidate filter.</param>
    public static int Run(string dbPath, string groupsPath, bool allTitles)
    {
        if (!File.Exists(dbPath)) { Console.WriteLine($"no db: {dbPath}"); return 2; }
        if (!File.Exists(groupsPath)) { Console.WriteLine($"no groups fixture: {groupsPath}"); return 2; }
        using (var p = Process.GetCurrentProcess()) p.PriorityClass = ProcessPriorityClass.BelowNormal;

        var items = ReadItems(groupsPath, out string range, out var perDay);
        Console.WriteLine($"daily-learning parity: {items.Count} distinct groups ({range}), db {dbPath}");

        var oldDb = new SeforimDbQueries(dbPath);
        var newDb = new SeforimDbQueries(dbPath);
        if (allTitles) items.AddRange(EveryTitleItems(oldDb));
        var reference = new OldFindBooksByName(oldDb);
        Console.WriteLine($"tree order stored: {newDb.EnsureBookTreeOrder()} {newDb.BookTreeOrderUnavailableReason}");

        var counts = new SortedDictionary<string, CycleCounts>(StringComparer.Ordinal);
        double oldMs = 0, newMs = 0;
        int done = 0, failures = 0;
        foreach (var item in items)
        {
            if (!counts.TryGetValue(item.Cycle, out var c)) counts[item.Cycle] = c = new CycleCounts();
            c.Groups++; c.DayItems += item.Days;
            var groups = new List<List<BookNameQuery>> { item.Books };

            var w = Stopwatch.StartNew();
            int oldId = reference.FindBooksByName(groups)[0];
            oldMs += w.Elapsed.TotalMilliseconds;
            w.Restart();
            int newId;
            try { newId = newDb.FindBooksByName(groups)[0]; }
            catch (Exception e) { Console.WriteLine($"  THREW {item.Cycle} {Describe(item)}: {e.GetType().Name} {e.Message}"); failures++; continue; }
            newMs += w.Elapsed.TotalMilliseconds;

            if (oldId == newId)
            {
                if (oldId != 0) c.Both++;
                else { c.MissBoth++; Console.WriteLine($"  not in library: {item.Cycle} {Describe(item)}"); }
            }
            else
            {
                c.Mismatch++;
                if (newId == 0) c.MissNew++;
                if (oldId == 0) c.MissOld++;
                Console.WriteLine($"  MISMATCH {item.Cycle} old={oldId} new={newId} {Describe(item)}");
            }
            if (++done % 100 == 0) Console.WriteLine($"progress: {done}/{items.Count}");
        }

        Console.WriteLine();
        Console.WriteLine($"{"cycle",-24}{"groups",8}{"dayItems",10}{"both",8}{"mismatch",10}{"missNew",9}{"missOld",9}{"missBoth",10}");
        int mismatches = 0;
        foreach (var (cycle, c) in counts)
        {
            Console.WriteLine($"{cycle,-24}{c.Groups,8}{c.DayItems,10}{c.Both,8}{c.Mismatch,10}{c.MissNew,9}{c.MissOld,9}{c.MissBoth,10}");
            mismatches += c.Mismatch;
        }
        Console.WriteLine($"time: old {oldMs:F0} ms (incl. first index build), new {newMs:F0} ms, over {items.Count} groups (one call per group)");

        // The page's real shape: ONE call with all of a day's groups. Same answers per group, and the time per call.
        int dayMismatches = 0, calls = 0;
        double oldDayMs = 0, newDayMs = 0, newDayMaxMs = 0;
        for (int d = 0; d < perDay.Count; d++)
        {
            var dayGroups = perDay[d].Select(i => items[i].Books).ToList();
            if (dayGroups.Count == 0) continue;
            var w = Stopwatch.StartNew();
            var oldIds = reference.FindBooksByName(dayGroups);
            oldDayMs += w.Elapsed.TotalMilliseconds;
            w.Restart();
            List<int> newIds;
            try { newIds = newDb.FindBooksByName(dayGroups); }
            catch (Exception e) { Console.WriteLine($"  THREW day {d}: {e.GetType().Name} {e.Message}"); failures++; continue; }
            double ms = w.Elapsed.TotalMilliseconds;
            newDayMs += ms; newDayMaxMs = Math.Max(newDayMaxMs, ms); calls++;
            for (int g = 0; g < dayGroups.Count; g++)
                if (oldIds[g] != newIds[g])
                {
                    dayMismatches++;
                    var item = items[perDay[d][g]];
                    Console.WriteLine($"  DAY MISMATCH day {d} {item.Cycle} old={oldIds[g]} new={newIds[g]} {Describe(item)}");
                }
            if ((d + 1) % 365 == 0) Console.WriteLine($"progress (days): {d + 1}/{perDay.Count}");
        }
        if (calls > 0)
            Console.WriteLine($"batched (one call per day, {perDay.Sum(x => x.Length) / (double)Math.Max(1, perDay.Where(x => x.Length > 0).Count()):F0} groups/call avg): " +
                $"new avg {newDayMs / calls:F2} ms/call, max {newDayMaxMs:F1} ms; old avg {oldDayMs / calls:F2} ms/call (index warm); {calls} calls, {dayMismatches} mismatches");
        mismatches += dayMismatches;
        Console.WriteLine(mismatches == 0 && failures == 0 ? "PARITY OK" : $"PARITY FAILED: {mismatches} mismatches, {failures} errors");
        return mismatches == 0 && failures == 0 ? 0 : 1;
    }

    private static List<Item> ReadItems(string path, out string range, out List<int[]> perDay)
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(path));
        var root = doc.RootElement;
        range = $"{root.GetProperty("from").GetString()}..{root.GetProperty("to").GetString()}, {root.GetProperty("days").GetInt32()} days";
        var items = new List<Item>();
        foreach (var e in root.GetProperty("items").EnumerateArray())
        {
            var books = new List<BookNameQuery>();
            foreach (var b in e.GetProperty("books").EnumerateArray())
                books.Add(new BookNameQuery
                {
                    Title = b.GetProperty("title").GetString() ?? "",
                    Section = b.TryGetProperty("section", out var s) ? s.GetString() : null,
                });
            items.Add(new Item(e.GetProperty("cycle").GetString() ?? "", books, e.GetProperty("days").GetInt32(), e.GetProperty("firstDate").GetString() ?? ""));
        }
        perDay = [];
        if (root.TryGetProperty("perDay", out var days))
            foreach (var day in days.EnumerateArray())
                perDay.Add(day.EnumerateArray().Select(x => x.GetInt32()).ToArray());
        return items;
    }

    private static List<Item> EveryTitleItems(SeforimDbQueries db)
    {
        var categories = db.GetAllCategories().ToDictionary(c => c.Id);
        string PathOf(int categoryId)
        {
            var segments = new List<string>();
            var seen = new HashSet<int>();
            for (int? id = categoryId; id is int cid && seen.Add(cid) && categories.TryGetValue(cid, out var row); id = row.ParentId)
                segments.Insert(0, row.Title);
            return string.Join(" / ", segments);
        }
        var items = new List<Item>();
        foreach (var book in db.GetAllBooks())
        {
            string path = PathOf(book.CategoryId);
            items.Add(new Item("all-titles-bare", [new BookNameQuery { Title = book.Title }], 0, $"book {book.Id}"));
            if (path.Length == 0) continue;
            items.Add(new Item("all-titles-root", [new BookNameQuery { Title = book.Title, Section = path.Split(" / ")[0] }], 0, $"book {book.Id}"));
            items.Add(new Item("all-titles-path", [new BookNameQuery { Title = book.Title, Section = path }], 0, $"book {book.Id}"));
        }
        Console.WriteLine($"all-titles: {items.Count} extra queries");
        return items;
    }

    private static string Describe(Item item) =>
        $"first {item.FirstDate}, {item.Days} days: " + string.Join(" | ", item.Books.Select(b => Ascii(b.Title) + (b.Section is null ? "" : " in " + Ascii(b.Section))));

    /// <summary>Non-ASCII as \uXXXX (the log stays readable through any filter).</summary>
    private static string Ascii(string text)
    {
        var sb = new StringBuilder(text.Length * 6);
        foreach (char ch in text)
            if (ch < 128) sb.Append(ch); else sb.Append("\\u").Append(((int)ch).ToString("X4"));
        return sb.ToString();
    }

    /// <summary>
    /// The OLD implementation (KitveiHakodesh.Core SeforimDbBookByName.cs before the candidate-SQL
    /// rewrite), verbatim except: it reads the catalog through the public GetAllBooks /
    /// GetAllCategories / GetHiddenBookIds, keeps its index in this object, and its Hebrew
    /// literals are written as \u escapes.
    /// </summary>
    private sealed class OldFindBooksByName(SeforimDbQueries db)
    {
        private sealed record NamedBook(int Id, string ExactTitle, string[] PathSegments);
        private Dictionary<string, List<NamedBook>>? _booksByFoldedTitle;

        public List<int> FindBooksByName(List<List<BookNameQuery>> groups)
        {
            var index = FoldedTitleIndex();
            var hidden = db.GetHiddenBookIds();   // the hidden shelf is never a match
            var result = new List<int>(groups.Count);
            foreach (var names in groups)
            {
                int found = 0;
                foreach (var name in names)
                    if ((found = PickBook(index, name, hidden)) != 0) break;
                result.Add(found);
            }
            return result;
        }

        private static int PickBook(Dictionary<string, List<NamedBook>> index, BookNameQuery name, IReadOnlySet<int> hidden)
        {
            if (!index.TryGetValue(FoldTitle(name.Title), out var candidates)) return 0;
            string[] section = string.IsNullOrEmpty(name.Section) ? [] : FoldPath(name.Section);
            string exact = NormalizeHeading(name.Title);
            int bestId = 0, bestRank = int.MaxValue;
            foreach (var book in candidates)
            {
                if (hidden.Contains(book.Id)) continue;
                bool inSection = true;
                for (int i = 0; i < section.Length && inSection; i++)
                    inSection = i < book.PathSegments.Length && book.PathSegments[i] == section[i];
                if (!inSection) continue;
                int rank = (book.ExactTitle == exact ? 0 : 1000) + book.PathSegments.Length;
                if (rank < bestRank) { bestRank = rank; bestId = book.Id; }
            }
            return bestId;
        }

        private Dictionary<string, List<NamedBook>> FoldedTitleIndex()
        {
            if (_booksByFoldedTitle != null) return _booksByFoldedTitle;
            var books = db.GetAllBooks();

            // Category id -> its folded path, root first.
            var categories = new Dictionary<int, CategoryRow>();
            foreach (var c in db.GetAllCategories()) categories[c.Id] = c;
            var paths = new Dictionary<int, string[]>();
            string[] PathOf(int categoryId)
            {
                if (paths.TryGetValue(categoryId, out var known)) return known;
                var segments = new List<string>();
                var seen = new HashSet<int>();
                for (int? id = categoryId; id is int cid && seen.Add(cid) && categories.TryGetValue(cid, out var row); id = row.ParentId)
                    segments.Insert(0, FoldTitle(row.Title));
                return paths[categoryId] = segments.ToArray();
            }

            var index = new Dictionary<string, List<NamedBook>>(StringComparer.Ordinal);
            foreach (var book in books) // tree order: the first of equal ranks wins
            {
                string key = FoldTitle(book.Title);
                if (!index.TryGetValue(key, out var list)) index[key] = list = [];
                list.Add(new NamedBook(book.Id, NormalizeHeading(book.Title), PathOf(book.CategoryId)));
            }
            return _booksByFoldedTitle = index;
        }

        private static readonly Regex Niqqud = new("[֑-ֽֿ-ׇ]", RegexOptions.CultureInvariant);
        private static readonly Regex Geresh = new("[׳״'\"]", RegexOptions.CultureInvariant);
        private static readonly Regex Spaces = new(@"\s+", RegexOptions.CultureInvariant);
        private static readonly Regex NonWord = new("[^א-תa-zA-Z0-9]+", RegexOptions.CultureInvariant);

        private static string NormalizeHeading(string text) =>
            Spaces.Replace(Geresh.Replace(Niqqud.Replace(text.Replace('־', ' '), ""), ""), " ").Trim();

        private static string FoldTitle(string text)
        {
            var words = NonWord.Replace(NormalizeHeading(text), " ").Trim().Split(' ');
            var sb = new StringBuilder(text.Length);
            foreach (var word in words)
            {
                if (sb.Length > 0) sb.Append(' ');
                if (word.Length == 0) continue;
                sb.Append(word[0]);
                for (int i = 1; i < word.Length; i++)
                    if (word[i] != 'ו' && word[i] != 'י') sb.Append(word[i]);
            }
            return sb.ToString();
        }

        private static string[] FoldPath(string path) => Array.ConvertAll(path.Split(" / "), FoldTitle);
    }
}
