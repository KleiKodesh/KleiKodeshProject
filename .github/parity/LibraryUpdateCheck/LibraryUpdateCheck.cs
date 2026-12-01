// CI rig for an end-to-end update of an extra library (.github/workflows/library-update-check.yml).
//
// Args: <seforim.db> <old library .db (installed, will be replaced)> <copy of the old file for comparing>
//
// Registers the old library the way the settings page does, asks its own update source whether there is a
// newer version (signed manifest from GitHub), installs it through the app's update path (download, sha256,
// unpack, verify, swap) while printing every phase, then compares the old and the new FILE: id ranges of
// line / tocEntry / book / category (does any id exceed 32 bits?), what changed between the versions, and that
// a book of the new file opens and its lines can be read and searched through the app's readers.
// Lines to read in the log start with CHECK, UPDATE, IDS, DIFF, OPEN, RESULT.
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

static class LibraryUpdateCheck
{
    static int failures;
    static void Fail(string what) { failures++; Console.WriteLine("RESULT FAIL " + what); }

    static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string main = args[0], library = Path.GetFullPath(args[1]), oldCopy = args[2];
        var queries = new SeforimDbQueries(main);
        var added = queries.AddAdditionalLibrary(library, "ci library");
        int slot = added.Rows.First(r => string.Equals(r.Path, library, StringComparison.OrdinalIgnoreCase)).Slot;
        Console.WriteLine($"CHECK registered slot {slot}: {library}");

        Ids("old", oldCopy);

        var check = await queries.CheckAdditionalLibraryUpdateAsync(slot);
        Console.WriteLine($"CHECK hasSource={check.HasUpdateSource} installed={check.InstalledVersion} latest={check.LatestVersion} available={check.UpdateAvailable} " +
                          $"fullBytes={check.FullDownloadBytes:N0} patchBytes={check.PatchDownloadBytes:N0} error='{check.Error}'");
        Console.WriteLine("CHECK notes: " + check.ReleaseNotes.Replace("\n", " | "));
        if (!check.HasUpdateSource || !check.UpdateAvailable || check.Error.Length > 0) { Fail("the check did not find the update"); return 1; }

        var sw = Stopwatch.StartNew();
        var status = queries.StartAdditionalLibraryUpdate(slot);
        string phase = "";
        long peak = 0;
        var p = Process.GetCurrentProcess();
        while (true)
        {
            await Task.Delay(1500);
            status = queries.GetAdditionalLibraryUpdateStatus(slot);
            p.Refresh(); peak = Math.Max(peak, p.PeakWorkingSet64);
            if (status.Phase != phase)
            {
                phase = status.Phase;
                Console.WriteLine($"UPDATE {sw.Elapsed.TotalSeconds,6:F0}s phase '{phase}' {status.Done:N0}/{status.Total:N0}");
            }
            if (status.Error.Length > 0) { Fail("update stopped: " + status.Error); return 1; }
            if (status.Phase == "done") break;
            if (sw.Elapsed.TotalMinutes > 60) { Fail("update did not finish in 60 min"); return 1; }
        }
        Console.WriteLine($"UPDATE done in {sw.Elapsed.TotalMinutes:F1} min, version {status.Version}, patch fallback '{status.PatchFallbackReason}', peak working set {peak / 1048576} MB");
        Console.WriteLine($"UPDATE files beside the library: {string.Join(", ", Directory.GetFiles(Path.GetDirectoryName(library), Path.GetFileName(library) + "*").Select(Path.GetFileName))}");

        SqliteConnection.ClearAllPools();
        string version;
        using (var c = new SqliteConnection("Data Source=" + library + ";Mode=ReadOnly"))
        {
            c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText = "select value from schema_meta where key = 'db_version'";
            version = cmd.ExecuteScalar()?.ToString() ?? "?";
        }
        Console.WriteLine($"UPDATE new file schema_meta db_version={version} size {new FileInfo(library).Length:N0}");
        Ids("new", library);
        Diff(oldCopy, library);
        Open(queries, slot, library);

        var again = await queries.CheckAdditionalLibraryUpdateAsync(slot);
        Console.WriteLine($"CHECK after update: installed={again.InstalledVersion} latest={again.LatestVersion} available={again.UpdateAvailable}");
        if (again.UpdateAvailable) Fail("still reports an update after installing it");

        Console.WriteLine(failures == 0 ? "RESULT ALL CHECKS PASSED" : $"RESULT {failures} CHECK(S) FAILED");
        return failures == 0 ? 0 : 1;
    }

    static long Scalar(SqliteConnection c, string sql)
    {
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        var o = cmd.ExecuteScalar();
        return o is null or DBNull ? 0 : Convert.ToInt64(o);
    }

    static void Ids(string label, string path)
    {
        using var c = new SqliteConnection("Data Source=" + path + ";Mode=ReadOnly");
        c.Open();
        foreach (var (table, column) in new[] { ("line", "id"), ("tocEntry", "id"), ("book", "id"), ("category", "id"), ("tocEntry", "lineId"), ("line", "bookId") })
        {
            try
            {
                long n = Scalar(c, $"select count(*) from {table}"), min = Scalar(c, $"select min({column}) from {table}"), max = Scalar(c, $"select max({column}) from {table}");
                Console.WriteLine($"IDS {label} {table}.{column}: rows {n:N0}, min {min:N0}, max {max:N0}, max > int32: {(max > int.MaxValue ? "YES" : "no")}, span/rows {(n == 0 ? 0 : (double)(max - min + 1) / n):F2}");
            }
            catch (SqliteException e) { Console.WriteLine($"IDS {label} {table}.{column}: {e.Message}"); }
        }
        Console.WriteLine($"IDS {label} lines per book: min {Scalar(c, "select min(n) from (select count(*) n from line group by bookId)"):N0}, max {Scalar(c, "select max(n) from (select count(*) n from line group by bookId)"):N0}");
    }

    static void Diff(string oldPath, string newPath)
    {
        using var c = new SqliteConnection("Data Source=" + newPath + ";Mode=ReadOnly");
        c.Open();
        using (var a = c.CreateCommand())
        {
            a.CommandText = "attach database $p as old";
            a.Parameters.AddWithValue("$p", oldPath);
            try { a.ExecuteNonQuery(); }
            catch (SqliteException e) { Console.WriteLine("DIFF attach failed: " + e.Message); return; }
        }
        Console.WriteLine($"DIFF books old {Scalar(c, "select count(*) from old.book"):N0} new {Scalar(c, "select count(*) from main.book"):N0}");
        Console.WriteLine($"DIFF book ids only in new {Scalar(c, "select count(*) from main.book where id not in (select id from old.book)"):N0}, only in old {Scalar(c, "select count(*) from old.book where id not in (select id from main.book)"):N0}");
        Console.WriteLine($"DIFF same id, different title {Scalar(c, "select count(*) from main.book n join old.book o on o.id=n.id where o.title <> n.title"):N0}, different category {Scalar(c, "select count(*) from main.book n join old.book o on o.id=n.id where o.categoryId is not n.categoryId"):N0}");
        Console.WriteLine($"DIFF categories old {Scalar(c, "select count(*) from old.category"):N0} new {Scalar(c, "select count(*) from main.category"):N0}, same id and title {Scalar(c, "select count(*) from main.category n join old.category o on o.id=n.id and o.title=n.title"):N0}");
        Console.WriteLine($"DIFF line ids shared by old and new {Scalar(c, "select count(*) from main.line where id in (select id from old.line)"):N0} of new {Scalar(c, "select count(*) from main.line"):N0} (old {Scalar(c, "select count(*) from old.line"):N0})");
        Console.WriteLine($"DIFF books whose line count changed {Scalar(c, "select count(*) from (select bookId, count(*) n from main.line group by bookId) a join (select bookId, count(*) n from old.line group by bookId) b on a.bookId=b.bookId where a.n<>b.n"):N0}");
    }

    static void Open(SeforimDbQueries queries, int slot, string path)
    {
        long book, lines;
        using (var c = new SqliteConnection("Data Source=" + path + ";Mode=ReadOnly"))
        {
            c.Open();
            book = Scalar(c, "select bookId from line group by bookId order by count(*) desc limit 1");
            lines = Scalar(c, $"select count(*) from line where bookId={book}");
        }
        int global = slot * 50_000_000 + (int)book;
        var info = queries.GetBookById(global);
        Console.WriteLine($"OPEN book {global} '{info?.Title}' {info?.TotalLines} lines (file says {lines})");
        if (info == null || info.TotalLines != lines) Fail("the updated library's book does not open with its line count");
        int read = 0;
        queries.ForEachLineInIndexRange(global, 0, 200, 0, (id, idx, text) => { if (text.Length > 0) read++; });
        Console.WriteLine($"OPEN read {read} of the first 201 lines through the app's reader");
        if (read == 0) Fail("no line could be read from the updated library");
        var hits = SeforimDbLineTextScan.ScanRanges(queries, new[] { (global, 0, (int)lines - 1) }, 0, "ויאמר");
        Console.WriteLine($"OPEN in-book search over the whole book: {hits.Count} lines");
        var rows = queries.GetAdditionalLibraries().Rows.Where(r => r.Slot == slot).ToList();
        Console.WriteLine($"OPEN library list: {rows.Count} row, problem '{rows.FirstOrDefault()?.Problem}'");
        if (rows.Count != 1 || !string.IsNullOrEmpty(rows[0].Problem)) Fail("the library row reports a problem after the update");
    }
}
