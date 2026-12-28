using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using KitveiHakodesh.Core.UserSpace;

namespace KitveiHakodesh.Core.HebrewBooks.DtSearch;

/// <summary>
/// The HebrewBooks search through the user's DT search (hbsearch.exe, <see cref="HebrewBooksDtSearchHost"/>): its /search rows
/// (one per book, with its hit count) become the indexed folder search's frames, so the page shows them as it shows its own index's
/// hits - a PDF page hit per book, best match = most hits (or in the order asked for). A row has no page (hbsearch's search does not know it): the page asks for
/// it per book shown (<see cref="HitPageAsync"/>), hbsearch answering one book at a time.
/// The PDF of a row is found through the library's catalog (<see cref="HebrewBooksDtSearchCatalogDbQueries"/>). Only PDFs are
/// searched (hbsearch's "pdf" and "personal" sets; its Otzraya set is text files, not PDFs).
/// </summary>
public static class HebrewBooksDtSearch
{
    private const int BatchRows = 200;
    private static readonly TimeSpan BatchInterval = TimeSpan.FromMilliseconds(150);

    public static async Task SearchAsync(HebrewBooksDtSearchArgs args, Func<UserSpaceFolderIndexSearchFrame, Task> writeFrame, CancellationToken ct)
    {
        string query = args.Options.Query?.Trim() ?? "";
        if (query.Length == 0) { await writeFrame(new UserSpaceFolderIndexSearchFrame { Done = true }); return; }
        using var use = HebrewBooksDtSearchHost.Use();
        var (baseUrl, installed) = await HebrewBooksDtSearchHost.EnsureAsync(args.Config, ct);
        string root = HebrewBooksDtSearchHost.ResolveDataRoot(args.Config, installed);
        if (root.Length == 0)
            throw new InvalidOperationException("The HebrewBooks library folder (the one holding App\\Katalog.db) was not found: choose it in the index tab.");

        using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + "search") { Content = Json(json =>
        {
            WriteQuery(json, query, args);
            json.WriteString("sort", args.Switches.Sort);
            json.WriteStartArray("corpus");
            json.WriteStringValue("pdf");
            if (!args.Switches.SkipPersonal) json.WriteStringValue("personal");
            json.WriteEndArray();
        }) };
        using var response = await HebrewBooksDtSearchHost.Http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException("hbsearch: " + ErrorText(await response.Content.ReadAsStringAsync(ct), (int)response.StatusCode));
        var notices = new List<string>();
        if (response.Headers.TryGetValues("X-Search-Warnings", out var warnings))
            foreach (string header in warnings) notices.AddRange(WarningMessages(header));

        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(ct), Encoding.UTF8);
        var batch = new List<HebrewBooksDtSearchRow>(BatchRows);
        long delivered = 0;
        bool first = true;
        var since = Stopwatch.StartNew();
        async Task Flush(bool done)
        {
            var hits = ToHits(root, batch, out int unreadable);
            batch.Clear();
            delivered += hits.Count;
            var frame = new UserSpaceFolderIndexSearchFrame
            {
                Chunks = UserSpaceFolderTextSearchChunk.PackAll(hits, withIndexColumns: true),
                HitsDelivered = delivered, HitCount = delivered, Done = done, UnreadableHits = unreadable,
            };
            if (first) { frame.Notices = notices; first = false; }
            await writeFrame(frame);
            since.Restart();
        }
        while (await reader.ReadLineAsync(ct) is { } line)
        {
            if (line.Length == 0) continue;
            if (ParseRow(line) is { } row) batch.Add(row);
            if (batch.Count >= BatchRows || (batch.Count > 0 && since.Elapsed >= BatchInterval)) await Flush(false);
        }
        await Flush(true);
    }

    /// <summary>The page of a found book's first hit, and the hit's words on it (hbsearch's /inbook, asked with the same search).</summary>
    public static async Task<HebrewBooksDtSearchHitPage> HitPageAsync(HebrewBooksDtSearchHitPageArgs args, CancellationToken ct)
    {
        string query = args.Search.Options.Query?.Trim() ?? "";
        if (query.Length == 0 || args.Path.Length == 0) return new HebrewBooksDtSearchHitPage();
        using var use = HebrewBooksDtSearchHost.Use();
        var (baseUrl, installed) = await HebrewBooksDtSearchHost.EnsureAsync(args.Search.Config, ct);
        string personal = Path.Combine(HebrewBooksDtSearchHost.ResolveDataRoot(args.Search.Config, installed), "Personal") + "\\";
        // a personal file goes by its path in the library, a HebrewBooks book by its number
        string fileName = args.Path.StartsWith(personal, StringComparison.OrdinalIgnoreCase) ? args.Path[personal.Length..] : Path.GetFileNameWithoutExtension(args.Path);
        using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + "inbook") { Content = Json(json =>
        {
            json.WriteString("fileName", fileName);
            WriteQuery(json, query, args.Search);
        }) };
        using var response = await HebrewBooksDtSearchHost.Http.SendAsync(request, ct);
        string body = await response.Content.ReadAsStringAsync(ct);
        if (!response.IsSuccessStatusCode) throw new InvalidOperationException("hbsearch: " + ErrorText(body, (int)response.StatusCode));
        using var doc = JsonDocument.Parse(body);
        // a failure after hbsearch began to answer comes as an error in a 200 body
        if (doc.RootElement.TryGetProperty("error", out _)) throw new InvalidOperationException("hbsearch: " + ErrorText(body, 200));
        var result = new HebrewBooksDtSearchHitPage();
        if (doc.RootElement.TryGetProperty("pages", out var pages) && pages.ValueKind == JsonValueKind.Array && pages.GetArrayLength() > 0)
            result.Page = pages[0].GetInt32();      // ascending, 1-based
        // the words hbsearch matched, for a hit our own language cannot find (a gematria, Aramaic)
        var terms = doc.RootElement.TryGetProperty("matchedTerms", out var matched) && matched.ValueKind == JsonValueKind.Array
            ? matched.EnumerateArray().Select(term => term.GetString() ?? "").ToHashSet(StringComparer.Ordinal) : [];
        if (result.Page > 0) result.Positions = PositionsOn(args, result.Page, terms, ct);
        return result;
    }

    private static int[] PositionsOn(HebrewBooksDtSearchHitPageArgs args, int page, HashSet<string> terms, CancellationToken ct)
    {
        try
        {
            string text = PdfText.PdfiumTextExtractor.ExtractPages(args.Path, [page], ct)[0] ?? "";
            var options = args.Search.Options;
            var matches = UserSpaceFolderSearchQuery.TryCompile(args.BookQuery, args.BookDistance, options.RequireOrdered)?.MatchWindows(text);
            if (matches is { Count: > 0 }) return matches[0].Where((_, i) => i % 3 == 2).ToArray();
            return FtsLib.Tokenization.WordPositions.Of(text)
                .Where(word => terms.Contains(text[word.Start..Math.Min(word.End, text.Length)].TrimEnd()))
                .Select(word => word.Position).Distinct().ToArray();
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // the page is known; only the boxes over the words are missing
            Console.Error.WriteLine($"[hbsearch] reading page {page} of {args.Path} failed: {e}");
            return [];
        }
    }

    /// <summary>A JSON object body for hbsearch (its fields are camelCase).</summary>
    private static ByteArrayContent Json(Action<Utf8JsonWriter> write)
    {
        using var buffer = new MemoryStream();
        using (var json = new Utf8JsonWriter(buffer))
        {
            json.WriteStartObject();
            write(json);
            json.WriteEndObject();
        }
        var content = new ByteArrayContent(buffer.ToArray());
        content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
        return content;
    }

    /// <summary>The query and its options: the same in /search and /inbook, else a book's pages are another search's.</summary>
    private static void WriteQuery(Utf8JsonWriter json, string query, HebrewBooksDtSearchArgs args)
    {
        var options = args.Options;
        json.WriteString("q", query);
        // our distance is the words allowed between the first and the last word; "a w/N b w/N c" spans N from the first to the last
        // (measured on hbsearch with known gaps: 3 and 4 words, ordered or not)
        if (options.MaxWordDistance is int distance)
            json.WriteNumber("proximity", Math.Max(1, (int)Math.Min(int.MaxValue, (long)distance + WordCount(query) - 1)));
        if (options.RequireOrdered) json.WriteBoolean("requireWordOrder", true);
        // our "OCR look-alikes" toggle = hbsearch's letter confusions of OCR'd scans
        if (options.OcrVariants) json.WriteBoolean("rashiOcr", true);
        if (args.Switches.Spelling) json.WriteBoolean("spelling", true);
        if (args.Switches.Gematria) json.WriteBoolean("gematria", true);
        if (args.Switches.NumberGender) json.WriteBoolean("numberGender", true);
        if (args.Switches.Aramaic) json.WriteBoolean("aramaic", true);
        if (args.Switches.Abbreviations) json.WriteBoolean("rashetevot", true);
    }

    /// <summary>The words a match of the query holds, as hbsearch splits it (QueryBuilder.Build): a group is one of its words, a number
    /// between two words is their distance.</summary>
    private static int WordCount(string query)
    {
        var segments = System.Text.RegularExpressions.Regex.Matches(query.Trim('▶', '◀'), "\"[^\"]*\"|\\([^)]*\\)|\\S+").Select(m => m.Value).ToList();
        int words = 0;
        for (int i = 0; i < segments.Count; i++)
        {
            if (segments[i].StartsWith('"')) words += segments[i].Trim('"').Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Length;
            else if (i == 0 || i + 1 == segments.Count || !IsNumber(segments[i]) || IsNumber(segments[i + 1])) words++;
        }
        return words;

        static bool IsNumber(string segment) => segment.All(char.IsAsciiDigit);
    }

    private static HebrewBooksDtSearchRow? ParseRow(string line)
    {
        try
        {
            using var doc = JsonDocument.Parse(line);
            var r = doc.RootElement;
            if (r.ValueKind != JsonValueKind.Object) return null;
            string Str(string name) => r.TryGetProperty(name, out var v) ? v.ValueKind switch
            {
                JsonValueKind.String => v.GetString() ?? "",
                JsonValueKind.Number => v.GetRawText(),
                _ => "",
            } : "";
            int Int(string name) => r.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out int n) ? n : 0;
            return new HebrewBooksDtSearchRow(Str("fileId"), Str("sourceType"), Str("relativePath"), Int("hitCount"));
        }
        catch (JsonException e)
        {
            Console.Error.WriteLine($"[hbsearch] an unreadable result line was skipped: {e.Message}: {line}");
            return null;
        }
    }

    /// <summary>The rows as PDF page hits, their page not known yet (0); a row whose PDF the catalog does not name is left out (counted).</summary>
    private static List<(string Path, UserSpaceFolderTextSearchPreview Hit)> ToHits(string root, List<HebrewBooksDtSearchRow> rows, out int unreadable)
    {
        unreadable = 0;
        var ids = new HashSet<long>();
        foreach (var row in rows)
            if (IsPdfSet(row) && long.TryParse(row.FileId, NumberStyles.Integer, CultureInfo.InvariantCulture, out long id)) ids.Add(id);
        var folders = ids.Count > 0 ? HebrewBooksDtSearchCatalogDbQueries.FoldersOf(root, ids) : new Dictionary<long, string>();
        var hits = new List<(string, UserSpaceFolderTextSearchPreview)>(rows.Count);
        foreach (var row in rows)
        {
            string? path = null;
            if (IsPdfSet(row))
            {
                if (long.TryParse(row.FileId, NumberStyles.Integer, CultureInfo.InvariantCulture, out long id) && folders.TryGetValue(id, out string? folder))
                    path = Path.Combine(root, "Books", folder, id.ToString(CultureInfo.InvariantCulture) + ".pdf");
            }
            else if (string.Equals(row.SourceType, "Personal", StringComparison.OrdinalIgnoreCase) && row.RelativePath.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
                path = Path.Combine(root, "Personal", row.RelativePath.Replace('/', '\\'));
            if (path == null)
            {
                unreadable++;
                Console.Error.WriteLine($"[hbsearch] no PDF for result {row.SourceType} {row.FileId} {row.RelativePath}");
                continue;
            }
            hits.Add((path, new UserSpaceFolderTextSearchPreview
            {
                BlockIndex = 0, IsPdfPage = true, NoteIndex = -1,
                Relevance = row.HitCount, WordDistance = 0, Score = 0,
            }));
        }
        return hits;
    }

    private static bool IsPdfSet(HebrewBooksDtSearchRow row) =>
        row.SourceType.Length == 0 || string.Equals(row.SourceType, "PDF", StringComparison.OrdinalIgnoreCase);

    /// <summary>The X-Search-Warnings header: a JSON array of warning events ({code, message, ...}); their messages.</summary>
    private static IEnumerable<string> WarningMessages(string header)
    {
        var messages = new List<string>();
        if (string.IsNullOrWhiteSpace(header)) return messages;
        try
        {
            using var doc = JsonDocument.Parse(header);
            var items = doc.RootElement.ValueKind == JsonValueKind.Array ? doc.RootElement.EnumerateArray().ToList() : [doc.RootElement];
            foreach (var item in items)
                if (item.ValueKind == JsonValueKind.Object && item.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(m.GetString()))
                    messages.Add(m.GetString()!);
        }
        catch (JsonException e) { Console.Error.WriteLine($"[hbsearch] unreadable search warnings ({e.Message}): {header}"); }
        return messages;
    }

    private static string ErrorText(string body, int status)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String) return e.GetString() ?? body;
        }
        catch (JsonException) { }
        return string.IsNullOrWhiteSpace(body) ? "HTTP " + status.ToString(CultureInfo.InvariantCulture) : body;
    }
}
