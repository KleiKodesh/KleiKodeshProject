using System.Text.Json;
using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The in-book search's matcher (--line-phrase-selftest &lt;searchPhrase.cases.json&gt;): the count of each case must be the
/// one the page marks (the same file: vue-frontend searchPhrase.test.ts). Returns the failure count.
/// </summary>
internal static class LinePhraseMatchCheck
{
    public static int Run(string casesFile)
    {
        int failures = 0;
        using var cases = JsonDocument.Parse(File.ReadAllText(casesFile));
        foreach (var item in cases.RootElement.EnumerateArray())
        {
            var matcher = new SeforimDbLineTextScan.Matcher(SeforimDbLineTextScan.PhraseWords(item.GetProperty("query").GetString()!));
            int want = item.GetProperty("count").GetInt32();
            int got = SeforimDbLineTextScan.CountIn(item.GetProperty("html").GetString()!, matcher);
            string name = item.GetProperty("name").GetString()!;
            if (got == want) Console.WriteLine("  PASS " + name);
            else { failures++; Console.Error.WriteLine($"  FAIL {name}: {got}, expected {want}"); }
        }
        failures += InDocument(cases.RootElement);
        return failures;
    }

    /// <summary>The same cases in a real document opened by FastDocView, one after another: its library searches line by line, so a
    /// phrase over a line end is not found. Both calls the reader makes: a scan, and the blocks of an earlier search.</summary>
    private static int InDocument(JsonElement cases)
    {
        int failures = 0;
        string folder = Path.Combine(AppContext.BaseDirectory, "line-phrase-check");
        Directory.CreateDirectory(folder);
        try
        {
            using var documents = new FastDocViewOpenDocuments();
            int number = 0;
            foreach (var item in cases.EnumerateArray())
            {
                string html = item.GetProperty("html").GetString()!;
                string query = item.GetProperty("query").GetString()!;
                bool crossesLine = html.Contains("<br>") || html.Contains("</p><p>");
                int want = crossesLine ? 0 : item.GetProperty("count").GetInt32();
                string file = Path.Combine(folder, $"{++number}.docx");
                WriteDocx(file, html);
                string id = documents.Open(file).DocumentId;
                int scanned = documents.Search(id, query, false, 0, 100, phrase: true).HitCounts.Sum();
                int listed = documents.SearchBlocks(id, query, false, [0, 1], phrase: true).HitCounts.Sum();
                documents.Close(id);
                string name = "in a document: " + item.GetProperty("name").GetString();
                if (scanned == want && listed == want) Console.WriteLine("  PASS " + name);
                else { failures++; Console.Error.WriteLine($"  FAIL {name}: scan {scanned}, listed {listed}, expected {want}"); }
            }
        }
        finally { Directory.Delete(folder, recursive: true); }
        return failures;
    }

    /// <summary>The case's HTML as a Word file: a run per piece of text between tags, a line break per br, a paragraph per p.</summary>
    private static void WriteDocx(string file, string html)
    {
        const string ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        var body = new System.Text.StringBuilder();
        foreach (string paragraph in html.Split("</p><p>"))
        {
            body.Append("<w:p>");
            foreach (string piece in System.Text.RegularExpressions.Regex.Split(paragraph, "(<[^>]*>)"))
                if (piece == "<br>") body.Append("<w:r><w:br/></w:r>");
                else if (piece.Length > 0 && piece[0] != '<')
                    body.Append("<w:r><w:t xml:space=\"preserve\">").Append(System.Security.SecurityElement.Escape(System.Net.WebUtility.HtmlDecode(piece))).Append("</w:t></w:r>");
            body.Append("</w:p>");
        }
        using var zip = System.IO.Compression.ZipFile.Open(file, System.IO.Compression.ZipArchiveMode.Create);
        void Part(string name, string xml)
        {
            using var writer = new StreamWriter(zip.CreateEntry(name).Open());
            writer.Write("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>" + xml);
        }
        Part("[Content_Types].xml", "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>");
        Part("_rels/.rels", "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>");
        Part("word/document.xml", $"<w:document xmlns:w=\"{ns}\"><w:body>{body}</w:body></w:document>");
    }
}
