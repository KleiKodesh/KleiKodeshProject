using System.IO.Compression;
using System.Text;
using KitveiHakodesh.Core.FastDocView;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --fastdocview-page-setup-flag-selftest: FastDocViewEditResult.PageSetupChanged, which alone makes the page read the sections
/// again: typing (even in the paragraph that ends the section) - false; "pageSetup" / "columns", their undo and redo - true; an undo of typing - false.
/// </summary>
public static class FastDocViewPageSetupFlagCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(bool ok, string what) { if (!ok) failures++; Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what); }
        string folder = Path.Combine(AppContext.BaseDirectory, "TestOutput", "page-setup-flag");
        if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "flag.docx");
        WriteDocx(path);
        using var documents = new FastDocViewOpenDocuments();
        string id = documents.Open(path).DocumentId;
        documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "start" });
        try
        {
            FastDocViewEditResult typed = documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "text", Block = 1, Offset = 0, Length = 0, Text = "x" });
            Expect(!typed.PageSetupChanged, "typing in the paragraph that ends the section: no sections refresh");
            Expect(!documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" }).PageSetupChanged, "the undo of typing: no sections refresh");
            var setup = new FastDocViewPageSetup { PageWidth = 11907, PageHeight = 16839, Top = 720, Right = 720, Bottom = 720, Left = 720, Header = 720, Footer = 720 };
            Expect(documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "pageSetup", Block = 0, EndBlock = 0, PageSetup = setup }).PageSetupChanged, "pageSetup: refresh");
            Expect(documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" }).PageSetupChanged, "its undo: refresh");
            Expect(documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "redo" }).PageSetupChanged, "its redo: refresh");
            var two = new FastDocViewColumns { Count = 2, Space = 720, HasSeparator = true };
            Expect(documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "columns", Block = 1, EndBlock = 1, SectionColumns = two }).PageSetupChanged, "columns: refresh");
            FastDocViewColumns read = documents.Columns(new FastDocViewPageSetupArgs { DocumentId = id, Block = 1 });
            Expect(read.Count == 2 && read.Space == 720 && read.HasSeparator && read.Widths.Length == 0, "columns read back: two with a line");
            Expect(documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "undo" }).PageSetupChanged, "the columns' undo: refresh");
            Expect(documents.Columns(new FastDocViewPageSetupArgs { DocumentId = id, Block = 1 }).Count == 1, "undone: one column");
            Expect(documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "redo" }).PageSetupChanged, "the columns' redo: refresh");
            var left = new FastDocViewColumns { Count = 2, Space = 720, Widths = [2880, 5760], Spaces = [720, 0] };
            documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "columns", Block = 0, EndBlock = 0, SectionColumns = left });
            Expect(documents.Columns(new FastDocViewPageSetupArgs { DocumentId = id, Block = 0 }).Widths.SequenceEqual([2880, 5760]), "Left: the first section's columns of their own widths");
        }
        finally { documents.Edit(new FastDocViewEditArgs { DocumentId = id, Action = "revert" }); }
        Console.WriteLine(failures == 0 ? "PASS page setup flag" : $"FAIL page setup flag: {failures}");
        return failures == 0 ? 0 : 1;
    }

    private static void WriteDocx(string path)
    {
        const string w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        using ZipArchive zip = ZipFile.Open(path, ZipArchiveMode.Create);
        void Add(string name, string text) { using var s = new StreamWriter(zip.CreateEntry(name).Open(), new UTF8Encoding(false)); s.Write(text); }
        Add("[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>");
        Add("_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>");
        Add("word/document.xml", $"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"{w}\"><w:body>"
            + "<w:p><w:pPr><w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"720\" w:footer=\"720\" w:gutter=\"0\"/></w:sectPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p>"
            + "<w:p><w:r><w:t>two</w:t></w:r></w:p>"
            + "<w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"720\" w:footer=\"720\" w:gutter=\"0\"/></w:sectPr></w:body></w:document>");
    }
}
