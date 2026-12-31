using System.Text;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Finding Otzaria's library (issue #391): the folder it records, an all-users install, a portable
/// Otzaria's folder, and the list the setup wizard shows. Empty files stand for the databases.
/// Run: --found-libraries-selftest
/// </summary>
internal static class FoundLibrariesCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "found-libraries-selftest-" + Guid.NewGuid().ToString("N"));
        try
        {
            string roaming = Path.Combine(dir, "roaming"), shared = Path.Combine(dir, "shared");
            string allUsers = Path.Combine(shared, "otzaria", "books", "seforim.db");
            Check(OtzariaDbLocation.InstalledElsewhere(roaming, shared).SequenceEqual([allUsers]), "no record: only the all-users place");

            string moved = Touch(Path.Combine(dir, "ספרים שלי", "seforim.db"));
            Record(Path.Combine(roaming, "otzaria"), Path.GetDirectoryName(moved)!);
            Check(OtzariaDbLocation.InstalledElsewhere(roaming, shared).SequenceEqual([moved, allUsers]), "a moved library is found by Otzaria's record");

            Record(Path.Combine(roaming, "otzaria"), "books");
            Check(OtzariaDbLocation.InstalledElsewhere(roaming, shared).SequenceEqual([allUsers]), "a record that is no full path is ignored");

            string portable = Path.Combine(dir, "portable");
            Directory.CreateDirectory(portable);
            Check(OtzariaDbLocation.FindInFolder(portable) is null, "a folder with no library: nothing");
            Check(SeforimDbLibrarySwitcher.DatabaseOf(portable) == portable, "and the path stays as given");
            string inside = Touch(Path.Combine(portable, "otzaria_data", "books", "seforim.db"));
            Check(OtzariaDbLocation.FindInFolder(portable) == inside, "portable: the program's folder");
            Check(OtzariaDbLocation.FindInFolder(Path.Combine(portable, "otzaria_data")) == inside, "portable: its data folder");
            Check(OtzariaDbLocation.FindInFolder(Path.Combine(portable, "otzaria_data", "books")) == inside, "portable: the library folder");
            Record(Path.Combine(portable, "otzaria_data"), Path.Combine(dir, "gone"));
            Check(OtzariaDbLocation.FindInFolder(portable) == inside, "a record of a folder that is gone does not hide the library");
            Record(Path.Combine(portable, "otzaria_data"), Path.GetDirectoryName(moved)!);
            Check(SeforimDbLibrarySwitcher.DatabaseOf(portable) == moved, "portable with a moved library: its record wins");
            Check(SeforimDbLibrarySwitcher.DatabaseOf(moved) == moved, "a file stays as given");

            var found = SeforimDbFoundLibraries.Existing([new("otzaria", inside), new("otzaria", Path.Combine(dir, "none.db")), new("pardes", inside), new("zayit", moved)]);
            Check(found.Select(f => f.App + "|" + f.Path).SequenceEqual(["otzaria|" + inside, "zayit|" + moved]), "the list: existing files, each once");
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
        Console.WriteLine(_failures == 0 ? "found libraries selftest: PASS" : $"found libraries selftest: {_failures} FAILED");
        return _failures;
    }

    private static string Touch(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllBytes(path, []);
        return path;
    }

    private static void Record(string dataFolder, string databaseFolder)
    {
        Directory.CreateDirectory(dataFolder);
        File.WriteAllText(Path.Combine(dataFolder, OtzariaDbLocation.DatabaseFolderRecord), databaseFolder, new UTF8Encoding(true));
    }
}
