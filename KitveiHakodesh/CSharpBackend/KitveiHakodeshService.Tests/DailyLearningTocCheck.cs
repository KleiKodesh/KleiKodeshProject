using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// `--daily-learning-toc`: the daily-learning TOC walk (Core SeforimDbDailyLearningTargets.
/// FindTocPathEntry) on plain rows - the cases the page's own tests checked before it moved to Core.
/// </summary>
internal static class DailyLearningTocCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(string what, long? got, long? want)
        {
            bool ok = got == want;
            if (!ok) failures++;
            Console.WriteLine($"{(ok ? "  ok:   " : "  FAIL: ")}{what} -> {got?.ToString() ?? "null"} (want {want?.ToString() ?? "null"})");
        }
        static TocEntryRow E(int id, int? parent, string text, int line) => new() { Id = id, ParentId = parent, Text = text, LineIndex = line };
        static DailyLearningTocStep S(params string[] p) => new() { Patterns = p.ToList() };
        static DailyLearningTocStep Any(params string[] p) => new() { Patterns = p.ToList(), AnySpelling = true };
        static long? Find(List<TocEntryRow> toc, params DailyLearningTocStep[] path) => SeforimDbDailyLearningTargets.FindTocPathEntry(toc, path)?.Id;

        var toc = new List<TocEntryRow>
        {
            E(10, null, "חפץ חיים", 0), E(11, 10, "הקדמה", 2), E(12, 10, "חלק ראשון: הלכות איסורי לשון הרע", 90),
            E(13, 12, "כלל א", 92), E(14, 13, "סעיף א", 95), E(15, 10, "חלק שני: הלכות איסורי רכילות", 400),
            E(16, 15, "כלל א", 402), E(17, 16, "סעיף ב", 405),
        };
        Expect("each step under the previous one", Find(toc, S("%הלכות איסורי רכילות%"), S("כלל א"), S("סעיף ב")), 17);
        Expect("deepest step found", Find(toc, S("%הלכות איסורי רכילות%"), S("כלל א"), S("סעיף ט")), 16);
        Expect("no first step", Find(toc, S("פרק א")), null);

        var daf = new List<TocEntryRow> { E(1, null, "דף ב.", 1), E(2, null, "דף ב:", 5) };
        Expect("amud bet", Find(daf, S("דף ב:")), 2);
        Expect("amud alef", Find(daf, S("דף ב", "דף ב.")), 1);

        var parshiyot = new List<TocEntryRow> { E(1, null, "בחוקותי", 7) };
        Expect("no folding in a plain step", Find(parshiyot, S("בחקתי")), null);
        Expect("folding in an anySpelling step", Find(parshiyot, Any("בחקתי")), 1);

        var chapters = new List<TocEntryRow> { E(1, null, "פרק כ", 1), E(2, null, "פרק כו", 9) };
        Expect("numbered headings never fold", Find(chapters, S("פרק כו")), 2);

        // Real library (when there is one): a few cards end to end.
        var queries = new SeforimDbQueries();
        if (queries.IsAvailable)
        {
            static BookNameQuery B(string title, string? section = null) => new() { Title = title, Section = section };
            var targets = new List<DailyLearningTarget>
            {
                new() { Books = [B("ברכות", "תלמוד בבלי")], TocPath = [S("דף ה.", "דף ה")] },
                new() { Books = [B("תהלים", "תנ\"ך")], TocPath = [S("פרק כג")] },
                new() { Books = [B("בראשית", "תנ\"ך")], TocPath = [Any("פרשת לך לך", "לך לך")] },
                new() { Books = [B("אין ספר כזה בכלל")], TocPath = [S("פרק א")] },
            };
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var places = SeforimDbDailyLearningTargets.Resolve(queries, targets);
            Console.WriteLine($"real library: {places.Count} cards in {sw.ElapsedMilliseconds} ms");
            foreach (var p in places) Console.WriteLine($"  book {p.BookId} entry {p.TocEntryId} line {p.LineIndex}");
            if (places[0].BookId == 0 || places[0].LineIndex < 0) { failures++; Console.WriteLine("  FAIL: ברכות daf ה not found"); }
            if (places[1].BookId == 0 || places[1].LineIndex < 0) { failures++; Console.WriteLine("  FAIL: תהלים כג not found"); }
            if (places[3].BookId != 0) { failures++; Console.WriteLine("  FAIL: a missing book resolved"); }

            // The batched line reads: lines by index, then their positions back by id.
            int book = places[0].BookId, at = Math.Max(0, places[0].LineIndex);
            var lines = queries.GetLinesByIndexes(book, [at, at + 1, at + 2], 0);
            var positions = queries.GetLinePositions(lines.Select(l => (int)l.Id).ToList());
            bool sameBack = lines.Count == 3 && positions.Count == 3
                && lines.All(l => positions.Any(p => p.LineId == l.Id && p.BookId == book && p.LineIndex == l.LineIndex));
            Console.WriteLine($"  lines by index {lines.Count}, positions {positions.Count}: {(sameBack ? "ok" : "MISMATCH")}");
            if (!sameBack) failures++;
        }

        Console.WriteLine(failures == 0 ? "ALL CHECKS PASSED" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }
}
