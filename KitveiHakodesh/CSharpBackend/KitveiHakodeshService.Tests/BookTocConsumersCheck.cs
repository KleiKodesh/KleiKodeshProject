using System.Text.Json;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --book-toc-consumers-selftest [golden.json]: the book view's whole-TOC lookups, now in Core
/// (SeforimDbBookTocLookups.cs), must answer exactly as the page's own functions did. The golden
/// file is written by those functions (vue-frontend/src/features/book-view/toc/bookTocConsumersGolden.test.ts)
/// on random books: section at a line, heading section, adjacent entry, entry by line, commentary
/// candidates, scrollbar landmarks, breadcrumb, roots, inline labels, scanned-PDF match, paths.
/// </summary>
public static class BookTocConsumersCheck
{
    public static int Run(string? goldenPath)
    {
        goldenPath ??= FindGolden();
        var doc = JsonDocument.Parse(File.ReadAllText(goldenPath));
        int ok = 0, bad = 0;
        void Check(string what, string expected, string got)
        {
            if (expected == got) { ok++; return; }
            bad++;
            if (bad <= 8) Console.WriteLine($"MISMATCH {what}\n exp {Cut(expected)}\n got {Cut(got)}");
        }
        foreach (var c in doc.RootElement.EnumerateArray())
        {
            int bookId = c.GetProperty("bookId").GetInt32();
            var main = c.GetProperty("main").EnumerateArray().Select(Row).ToList();
            var alt = c.GetProperty("alt").EnumerateArray().Select(s =>
            {
                var st = s.GetProperty("structure");
                return new AltTocStructureWithEntries
                {
                    Structure = new AltTocStructureRow { Id = st.GetProperty("id").GetInt32(), Key = st.GetProperty("key").GetString()! },
                    Entries = s.GetProperty("entries").EnumerateArray().Select(Row).ToList(),
                };
            }).ToList();
            var view = BookTocView.Build(bookId, c.GetProperty("bookTitle").GetString(), main, alt, s => s.Key);
            var contents = new Dictionary<long, string>();
            foreach (var pair in c.GetProperty("contents").EnumerateArray()) contents[pair[0].GetInt64()] = pair[1].GetString()!;
            string tag = $"book {bookId}";

            foreach (var q in c.GetProperty("sectionAt").EnumerateArray())
            {
                var (e, level) = BookTocLookups.SectionAt(view, q.GetProperty("line").GetInt32(), OptLong(q.GetProperty("anchor")), OptInt(q.GetProperty("followed")));
                Check($"{tag} sectionAt {q.GetRawText()}", q.GetProperty("expected").GetRawText(), e == null ? "null" : $"[{e.Id},{level}]");
            }
            foreach (var q in c.GetProperty("heading").EnumerateArray())
            {
                var r = BookTocLookups.HeadingSection(view, q.GetProperty("lineId").GetInt64());
                Check($"{tag} heading {q.GetRawText()}", q.GetProperty("expected").GetRawText(), r is { } x ? $"[{x.From},{x.To}]" : "null");
            }
            foreach (var q in c.GetProperty("adjacent").EnumerateArray())
            {
                var e = BookTocLookups.Adjacent(view, OptLong(q.GetProperty("id")), q.GetProperty("direction").GetString() != "previous");
                Check($"{tag} adjacent {q.GetRawText()}", q.GetProperty("expected").GetRawText(), e == null ? "null" : e.Id.ToString());
            }
            foreach (var q in c.GetProperty("byLineId").EnumerateArray())
            {
                var e = BookTocLookups.EntryByLineId(view, q.GetProperty("lineId").GetInt64());
                Check($"{tag} byLineId {q.GetRawText()}", q.GetProperty("expected").GetRawText(), e == null ? "null" : e.Id.ToString());
            }
            foreach (var q in c.GetProperty("commentary").EnumerateArray())
            {
                var list = BookTocLookups.CommentarySectionCandidates(view, q.GetProperty("lineId").GetInt64(), q.GetProperty("direction").GetString() != "previous");
                Check($"{tag} commentary {q.GetProperty("lineId")}", q.GetProperty("expected").GetRawText(),
                    list == null ? "null" : "[" + string.Join(",", list.Select(x => $"[{x.Entry.Id},{x.SectionEnd}]")) + "]");
            }
            Check($"{tag} landmarks", c.GetProperty("landmarks").GetRawText(),
                "[" + string.Join(",", BookTocLookups.Landmarks(view).Select(t => "[" + string.Join(",", t.LineIndexes) + "]")) + "]");
            foreach (var q in c.GetProperty("breadcrumb").EnumerateArray())
            {
                var labels = q.GetProperty("labels").EnumerateArray().Select(l => l.GetString()!).ToList();
                var segs = BookTocLookups.Breadcrumb(view, labels);
                var got = "[" + string.Join(",", segs.Select(s =>
                    $"[{Json(s.Label)},{(s.Entry == null ? "null" : s.Entry.Id.ToString())},[{string.Join(",", s.Siblings.Select(x => x.Id))}],[{string.Join(",", s.Children.Select(x => x.Id))}],{(s.IsActive ? "true" : "false")}]")) + "]";
                Check($"{tag} breadcrumb", Norm(q.GetProperty("expected").GetRawText()), Norm(got));
            }
            Check($"{tag} roots", c.GetProperty("roots").GetRawText(), "[" + string.Join(",", BookTocLookups.Roots(view).Select(e => e.Id)) + "]");
            var labelsGot = BookTocLookups.Labels(view, int.MinValue, int.MaxValue, ids =>
            {
                var map = new Dictionary<long, string>();
                foreach (var id in ids) if (contents.TryGetValue(id, out var html)) map[id] = html;
                return map;
            });
            Check($"{tag} labels", Norm(c.GetProperty("labels").GetRawText()),
                Norm("[" + string.Join(",", labelsGot.Select(l => $"[{l.LineIndex},[{string.Join(",", l.Breaks.Select(Json))}],[{string.Join(",", l.Inlines.Select(Json))}]]")) + "]"));
            foreach (var q in c.GetProperty("scanned").EnumerateArray())
            {
                var outline = q.GetProperty("outline").EnumerateArray().Select(l => l.GetString()!).ToList();
                var m = BookTocLookups.ScannedMatch(view, outline);
                Check($"{tag} scanned", q.GetProperty("expected").GetRawText(), m == null ? "null" : "[" + string.Join(",", m.Select(e => e == null ? "null" : e.Id.ToString())) + "]");
            }
            foreach (var q in c.GetProperty("paths").EnumerateArray())
            {
                var p = view.Main.DisplayPath(q.GetProperty("id").GetInt64());
                Check($"{tag} path {q.GetProperty("id")}", Norm(q.GetProperty("expected").GetRawText()), p == null ? "null" : Norm(Json(p)));
            }
        }
        Console.WriteLine($"book TOC consumers golden: {ok} identical, {bad} different");
        return bad == 0 && ok > 0 ? 0 : 1;
    }

    private static string Cut(string s) => s.Length > 300 ? s[..300] + "..." : s;
    private static string Json(string s) => JsonSerializer.Serialize(s);
    /// <summary>One JSON spelling for both sides (escapes differ between the two serializers).</summary>
    private static string Norm(string json) => JsonSerializer.Serialize(JsonDocument.Parse(json).RootElement,
        new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
    private static long? OptLong(JsonElement e) => e.ValueKind == JsonValueKind.Null ? null : e.GetInt64();
    private static int? OptInt(JsonElement e) => e.ValueKind == JsonValueKind.Null ? null : e.GetInt32();

    internal static TocEntryRow Row(JsonElement e) => new()
    {
        Id = e.GetProperty("id").GetInt64(),
        ParentId = OptLong(e.GetProperty("parentId")),
        Level = e.GetProperty("level").GetInt32(),
        Text = e.GetProperty("text").GetString()!,
        LineId = OptLong(e.GetProperty("lineId")),
        LineIndex = OptInt(e.GetProperty("lineIndex")),
        HasChildren = e.GetProperty("hasChildren").GetBoolean() ? 1 : 0,
        AltStructureId = e.TryGetProperty("altStructureId", out var s) && s.ValueKind != JsonValueKind.Null ? s.GetInt32() : null,
    };

    internal static string FindGolden()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, "vue-frontend", "src", "features", "book-view", "toc", "bookTocConsumers.golden.json");
            if (File.Exists(path)) return path;
        }
        throw new FileNotFoundException("bookTocConsumers.golden.json not found above " + AppContext.BaseDirectory);
    }
}
