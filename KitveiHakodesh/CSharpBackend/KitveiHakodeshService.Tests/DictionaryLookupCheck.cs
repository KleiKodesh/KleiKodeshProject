using KitveiHakodesh.Core.Dictionary;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// `--dict-lookup word...`: runs the dictionary page's one lookup (Core DictionaryWordLookup)
/// on real data - Dictionary.db and the user's seforim.db - and prints what each source found.
/// </summary>
internal static class DictionaryLookupCheck
{
    public static int Run(IReadOnlyList<string> words)
    {
        string? path = DictionaryDbQueries.Locate();
        if (path is null) { Console.Error.WriteLine("Dictionary.db not found"); return 1; }
        var seforim = new SeforimDbQueries();
        Console.WriteLine($"dictionary: {path}");
        Console.WriteLine($"seforim.db available: {seforim.IsAvailable}");
        var lookup = new DictionaryWordLookup(new DictionaryDbQueries(path), seforim);
        foreach (string word in words)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var p = lookup.Lookup(word);
            Console.WriteLine($"\n{word}: exact={p.IsExact} {sw.ElapsedMilliseconds} ms");
            Console.WriteLine($"  senses {p.Senses.Count}, radak {p.Radak.Count}, metzudat {p.Metzudat.Count}, malbim {p.Malbim.Count}");
            Console.WriteLine($"  menachem {p.MenachemRows.Count}, aruch {p.AruchRows.Count}, micropedia {p.MicropediaRows.Count}");
            Console.WriteLine($"  links {p.Links.Count}, synonyms {p.Synonyms.Count}, variants {p.Variants.Count}");
            Console.WriteLine($"  ketiv [{string.Join(", ", p.KetivSuggestions)}] nearest [{string.Join(", ", p.LevenshteinSuggestions)}] bar [{string.Join(", ", p.Suggestions)}]");
            foreach (var r in p.Metzudat.Take(2)) Console.WriteLine($"  metzudat: {r.Word} = {Short(r.Definition)}");
            foreach (var r in p.MenachemRows.Take(1)) Console.WriteLine($"  menachem: {r.Word} = {Short(r.Text)}");
            foreach (var r in p.AruchRows.Take(1)) Console.WriteLine($"  aruch: {r.Word} = {Short(r.Text)}");
            foreach (var r in p.MicropediaRows.Take(1)) Console.WriteLine($"  micropedia: {r.Word} = {Short(r.Text)}");
        }
        return 0;
    }

    private static string Short(string s) => s.Length > 70 ? s[..70] + "..." : s;
}
