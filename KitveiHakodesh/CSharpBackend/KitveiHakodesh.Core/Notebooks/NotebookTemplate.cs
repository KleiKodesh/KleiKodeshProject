using System.IO.Compression;
using System.Text;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// A new, empty notebook: the smallest .docx Word opens without a repair (content types, the package relationship,
/// document.xml, styles.xml) with right-to-left Hebrew defaults: the paragraph direction (w:bidi) and the run direction
/// (w:rtl) on by default, a Hebrew font and language. One empty paragraph with one empty run to type in.
/// Written to a temporary file beside it and moved in, so a half-written notebook never exists.
/// </summary>
internal static class NotebookTemplate
{
    private const string W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    /// <summary>Temporaries a crash left (older than an hour, so a write running now keeps its own); a held one stays.</summary>
    private static void DeleteLeftoverTemporaries(string folder)
    {
        DateTime before = DateTime.UtcNow.AddHours(-1);
        foreach (string leftover in Directory.EnumerateFiles(folder, "~nb*.tmp"))
        {
            try
            {
                if (File.GetLastWriteTimeUtc(leftover) < before) File.Delete(leftover);
            }
            catch (IOException) { }                  // held by another program: tried again next time
            catch (UnauthorizedAccessException) { }  // read-only: left alone
        }
    }

    public static void Write(string path)
    {
        string folder = Path.GetDirectoryName(path)!;
        DeleteLeftoverTemporaries(folder);
        string temporary = Path.Combine(folder, "~nb" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var zip = new ZipArchive(File.Create(temporary), ZipArchiveMode.Create))
            {
                Entry(zip, "[Content_Types].xml",
                    "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                    + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
                    + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                    + "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>"
                    + "<Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>"
                    + "</Types>");
                Entry(zip, "_rels/.rels",
                    "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                    + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>"
                    + "</Relationships>");
                Entry(zip, "word/_rels/document.xml.rels",
                    "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                    + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>"
                    + "</Relationships>");
                Entry(zip, "word/styles.xml",
                    $"<w:styles xmlns:w=\"{W}\">"
                    + "<w:docDefaults>"
                    + "<w:rPrDefault><w:rPr><w:rFonts w:ascii=\"David\" w:hAnsi=\"David\" w:cs=\"David\"/><w:rtl/>"
                    + "<w:sz w:val=\"26\"/><w:szCs w:val=\"26\"/><w:lang w:val=\"he-IL\" w:bidi=\"he-IL\"/></w:rPr></w:rPrDefault>"
                    + "<w:pPrDefault><w:pPr><w:bidi/><w:spacing w:after=\"120\" w:line=\"300\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault>"
                    + "</w:docDefaults>"
                    + "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/></w:style>"
                    + "</w:styles>");
                Entry(zip, "word/document.xml",
                    $"<w:document xmlns:w=\"{W}\"><w:body>"
                    + "<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr></w:r></w:p>"
                    + "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/>"
                    + "<w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/>"
                    + "<w:bidi/></w:sectPr>"
                    + "</w:body></w:document>");
            }
            File.Move(temporary, path);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }

    private static void Entry(ZipArchive zip, string name, string xml)
    {
        using var writer = new StreamWriter(zip.CreateEntry(name, CompressionLevel.Optimal).Open(), new UTF8Encoding(false));
        writer.Write("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
        writer.Write(xml);
    }
}
