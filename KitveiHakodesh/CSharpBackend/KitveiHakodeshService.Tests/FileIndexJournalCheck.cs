using System.Security.Principal;
using global::KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --file-index-journal-selftest: the file index catching up from the NTFS change journal, on the real
/// C: drive. Needs elevation (GitHub's Windows runners have it). Each change is followed by a Build,
/// which applies only the journal delta.
/// </summary>
internal static class FileIndexJournalCheck
{
    public static int Run()
    {
        if (!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))
        {
            Console.WriteLine("FAIL: needs an elevated run (the change journal)");
            return 1;
        }

        int failures = 0;
        string tag = "khsj" + Guid.NewGuid().ToString("N")[..8];
        string root = @"C:\" + tag;
        string indexPath = Path.Combine(Path.GetTempPath(), tag + "-index");

        string Make(string relative)
        {
            string path = Path.Combine(root, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, "x");
            return path;
        }

        try
        {
            string renamed = Make(@"a\before.docx");
            Make(@"folder-old\inside.pdf");
            string twin = Make(@"a\twin.docx");
            Make(@"b\twin.docx");
            Make(@"a\same\one.docx");
            Make(@"b\same\two.docx");

            using var index = new LocalFileIndex(indexPath);
            index.Build();

            void Check(string what, params string[] expected)
            {
                var found = index.Search(tag, null).Select(p => p.ToLowerInvariant())
                    .Where(p => p.EndsWith(".docx") || p.EndsWith(".pdf")).OrderBy(p => p).ToArray();
                var want = expected.Select(e => Path.Combine(root, e).ToLowerInvariant()).OrderBy(p => p).ToArray();
                bool ok = found.SequenceEqual(want);
                if (!ok) failures++;
                Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
                if (!ok) Console.WriteLine("       found: " + string.Join(" | ", found));
            }

            Check("first crawl", @"a\before.docx", @"folder-old\inside.pdf", @"a\twin.docx", @"b\twin.docx",
                @"a\same\one.docx", @"b\same\two.docx");
            if (!File.Exists(Path.Combine(indexPath, "usn_cursor_C.bin")))
            {
                Console.WriteLine("  FAIL no journal cursor for C:");
                return 1;
            }

            Make(@"a\new.docx");
            File.Move(renamed, Path.Combine(root, @"a\after.docx"));
            index.Build();
            Check("new file and renamed file", @"a\new.docx", @"a\after.docx", @"folder-old\inside.pdf",
                @"a\twin.docx", @"b\twin.docx", @"a\same\one.docx", @"b\same\two.docx");

            Directory.Move(Path.Combine(root, "folder-old"), Path.Combine(root, "folder-new"));
            index.Build();
            Check("renamed folder keeps its files", @"a\new.docx", @"a\after.docx", @"folder-new\inside.pdf",
                @"a\twin.docx", @"b\twin.docx", @"a\same\one.docx", @"b\same\two.docx");

            File.Delete(twin);
            Directory.Delete(Path.Combine(root, @"a\same"), recursive: true);
            index.Build();
            Check("deleting leaves the namesakes elsewhere", @"a\new.docx", @"a\after.docx",
                @"folder-new\inside.pdf", @"b\twin.docx", @"b\same\two.docx");

            LocalFileIndex.RequestFullCrawl(indexPath);
            bool reset = !LocalFileIndex.IsBuilt(indexPath);
            if (!reset) failures++;
            Console.WriteLine((reset ? "  ok   " : "  FAIL ") + "reset drops the journal cursors");
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); } catch (IOException) { }
            try { Directory.Delete(indexPath, recursive: true); } catch (IOException) { }
        }

        Console.WriteLine(failures == 0 ? "PASS" : $"{failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }
}
