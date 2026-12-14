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

    /// <summary>
    /// The definition of a paragraph style the notebook editor uses (Heading1-6: 4-6 come with a paste of HTML h4-h6), whole, with its namespace declared on it:
    /// for a notebook made before the template had it (FastDocView adds it to the styles part with the style edit), based on
    /// and followed by <paramref name="basedOnStyleId"/> (the document's default paragraph style; none when null). Null for
    /// other ids (Normal is in every notebook).
    /// </summary>
    public static string? StyleDefinition(string? styleId, string? basedOnStyleId) => styleId switch
    {
        "Heading1" => HeadingStyle(1, prefixDeclared: false, basedOnStyleId),
        "Heading2" => HeadingStyle(2, prefixDeclared: false, basedOnStyleId),
        "Heading3" => HeadingStyle(3, prefixDeclared: false, basedOnStyleId),
        "Heading4" => HeadingStyle(4, prefixDeclared: false, basedOnStyleId),
        "Heading5" => HeadingStyle(5, prefixDeclared: false, basedOnStyleId),
        "Heading6" => HeadingStyle(6, prefixDeclared: false, basedOnStyleId),
        _ => null,
    };

    /// <summary>
    /// The Word name of a notebook style the page names by id: "Normal", "heading 1".."heading 6" (Word's built-in names, which
    /// a localized Word keeps while it changes the ids); null / "" = Normal. Other ids are passed on as names.
    /// </summary>
    public static string? StyleName(string? styleId) => styleId switch
    {
        null or "" or "Normal" => "Normal",
        "Heading1" => "heading 1",
        "Heading2" => "heading 2",
        "Heading3" => "heading 3",
        "Heading4" => "heading 4",
        "Heading5" => "heading 5",
        "Heading6" => "heading 6",
        _ => styleId,
    };

    /// <summary>Word's built-in "heading N" (id HeadingN, outline level N-1) in the notebook's look: bold, larger, kept with the next paragraph.</summary>
    private static string HeadingStyle(int level, bool prefixDeclared, string? basedOnStyleId)
    {
        int size = level switch { 1 => 36, 2 => 32, 3 => 28, _ => 26 };
        int before = level == 1 ? 360 : 240;
        string namespaceDeclaration = prefixDeclared ? "" : $" xmlns:w=\"{W}\"";
        return $"<w:style{namespaceDeclaration} w:type=\"paragraph\" w:styleId=\"Heading{level}\"><w:name w:val=\"heading {level}\"/>"
               + (basedOnStyleId is null ? "" : $"<w:basedOn w:val=\"{System.Security.SecurityElement.Escape(basedOnStyleId)}\"/><w:next w:val=\"{System.Security.SecurityElement.Escape(basedOnStyleId)}\"/>")
               + "<w:qFormat/>"
               + $"<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before=\"{before}\" w:after=\"120\"/><w:outlineLvl w:val=\"{level - 1}\"/></w:pPr>"
               + $"<w:rPr><w:b/><w:bCs/><w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/></w:rPr></w:style>";
    }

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
                    + HeadingStyle(1, prefixDeclared: true, "Normal") + HeadingStyle(2, prefixDeclared: true, "Normal") + HeadingStyle(3, prefixDeclared: true, "Normal")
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
