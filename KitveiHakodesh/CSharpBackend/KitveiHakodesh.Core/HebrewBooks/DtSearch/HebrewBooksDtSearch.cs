using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using KitveiHakodesh.Core.UserSpace;

namespace KitveiHakodesh.Core.HebrewBooks.DtSearch;

/// <summary>
/// The HebrewBooks search through the user's DT search (hbsearch.exe, <see cref="HebrewBooksDtSearchHost"/>): its /search rows
/// (one per book: hit count and first hit page) become the indexed folder search's frames, so the page shows them exactly as it
/// shows its own index's hits - a PDF page hit per book at its first hit page, drawn as the page's strip, best match = most hits.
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
        var (baseUrl, installed) = await HebrewBooksDtSearchHost.EnsureAsync(args.Config, ct);
        string root = HebrewBooksDtSearchHost.ResolveDataRoot(args.Config, installed);
        if (root.Length == 0)
            throw new InvalidOperationException("The HebrewBooks library folder (the one holding App\\Katalog.db) was not found: choose it in the index tab.");

        using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl + "search") { Content = new ByteArrayContent(Body(query, args.Options)) };
        request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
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

    /// <summary>The POST /search body: hbsearch's own fields (camelCase), the legacy NDJSON stream (one bare row per line).</summary>
    private static byte[] Body(string query, UserSpaceFolderIndexSearchOptions options)
    {
        using var buffer = new MemoryStream();
        using (var json = new Utf8JsonWriter(buffer))
        {
            json.WriteStartObject();
            json.WriteString("q", query);
            if (options.MaxWordDistance is int distance and > 0) json.WriteNumber("proximity", distance);
            if (options.RequireOrdered) json.WriteBoolean("requireWordOrder", true);
            // our "OCR look-alikes" toggle = hbsearch's letter confusions of OCR'd scans
            if (options.OcrVariants) json.WriteBoolean("rashiOcr", true);
            json.WriteString("sort", "hitcount");
            json.WriteStartArray("corpus");
            json.WriteStringValue("pdf");
            json.WriteStringValue("personal");
            json.WriteEndArray();
            json.WriteEndObject();
        }
        return buffer.ToArray();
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
            return new HebrewBooksDtSearchRow(Str("fileId"), Str("sourceType"), Str("relativePath"), Int("hitCount"), Int("firstHitPage"));
        }
        catch (JsonException e)
        {
            Console.Error.WriteLine($"[hbsearch] an unreadable result line was skipped: {e.Message}: {line}");
            return null;
        }
    }

    /// <summary>The rows as PDF page hits at their first hit page; a row whose PDF the catalog does not name is left out (counted).</summary>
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
                BlockIndex = Math.Max(1, row.FirstHitPage), IsPdfPage = true, NoteIndex = -1,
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
