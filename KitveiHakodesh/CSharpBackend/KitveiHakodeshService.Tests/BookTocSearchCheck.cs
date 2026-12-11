using System.Text.Json;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --book-toc-selftest [golden.json]: the book view's TOC search, now in Core
/// (SeforimDbBookTocView.cs), must give exactly what the view's own search gave. The golden file
/// is written by the view's search (vue-frontend/src/features/book-view/toc/bookTocSearchGolden.test.ts)
/// on random TOC trees: title-root strip, alt pane, ranking, bonds, dedup, paths.
/// </summary>
public static class BookTocSearchCheck
{
    public static int Run(string? goldenPath)
    {
        goldenPath ??= FindGolden();
        var doc = JsonDocument.Parse(File.ReadAllText(goldenPath));
        int ok = 0, bad = 0;
        TocEntryRow Row(JsonElement e) => new() {
          Id = e.GetProperty("id").GetInt64(),
          ParentId = e.GetProperty("parentId").ValueKind == JsonValueKind.Null ? null : e.GetProperty("parentId").GetInt64(),
          Level = e.GetProperty("level").GetInt32(), Text = e.GetProperty("text").GetString()!,
          LineId = e.GetProperty("lineId").ValueKind == JsonValueKind.Null ? null : e.GetProperty("lineId").GetInt64(),
          LineIndex = e.GetProperty("lineIndex").ValueKind == JsonValueKind.Null ? null : e.GetProperty("lineIndex").GetInt32(),
          HasChildren = e.GetProperty("hasChildren").GetBoolean() ? 1 : 0 };
        foreach (var c in doc.RootElement.EnumerateArray()) {
          var main = c.GetProperty("main").EnumerateArray().Select(Row).ToList();
          var titles = new Dictionary<int,string>();
          var alt = c.GetProperty("alt").EnumerateArray().Select(s => {
            var st = s.GetProperty("structure");
            var row = new AltTocStructureRow { Id = st.GetProperty("id").GetInt32(), Key = st.GetProperty("key").GetString()! };
            titles[row.Id] = s.GetProperty("title").GetString()!;
            return new AltTocStructureWithEntries { Structure = row, Entries = s.GetProperty("entries").EnumerateArray().Select(Row).ToList() };
          }).ToList();
          var view = BookTocView.Build(c.GetProperty("bookId").GetInt32(), c.GetProperty("bookTitle").GetString(), main, alt, s => titles[s.Id]);
          foreach (var q in c.GetProperty("queries").EnumerateArray()) {
            var exp = q.GetProperty("expected").EnumerateArray().Select(h => $"{h[0].GetInt32()}|{h[1].GetInt64()}|{h[2].GetString()}").ToList();
            var got = view.Search(q.GetProperty("q").GetString()!, 100).Select(h => $"{h.Pane}|{h.Node.Id}|{h.Path}").ToList();
            if (exp.SequenceEqual(got)) ok++; else { bad++; if (bad <= 5) Console.WriteLine($"MISMATCH book {c.GetProperty("bookId")} q='{q.GetProperty("q")}'\n exp {string.Join(", ", exp.Take(6))}\n got {string.Join(", ", got.Take(6))}"); }
          }
        }
        Console.WriteLine($"book TOC search golden: {ok} identical, {bad} different");
                return bad == 0 && ok > 0 ? 0 : 1;
    }

    private static string FindGolden()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "vue-frontend", "src", "features", "book-view", "toc", "bookTocSearch.golden.json");
            if (File.Exists(path)) return path;
        }
        throw new FileNotFoundException("bookTocSearch.golden.json not found above " + AppContext.BaseDirectory);
    }
}
