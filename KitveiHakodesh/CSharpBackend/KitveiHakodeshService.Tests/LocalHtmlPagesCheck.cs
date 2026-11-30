using KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Local HTML pages (LocalHtmlPages / HtmlPageHostPool): the containment check (lexical and through links),
/// slot names, and the page-origin pool - one folder per slot, kept across loads, least recently used folder
/// gives its slot up only after a clear, a damaged or missing file makes every slot dirty.
/// Scratch files only (a folder beside the test exe). Run: --localhtml-selftest
/// </summary>
internal static class LocalHtmlPagesCheck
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
        string dir = Path.Combine(AppContext.BaseDirectory, "localhtml-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            Containment(dir);
            Slots();
            Pool(dir);
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch { }
        }
        Console.WriteLine(_failures == 0 ? "localhtml selftest: all passed" : "localhtml selftest: " + _failures + " FAILED");
        return _failures;
    }

    private static void Containment(string dir)
    {
        string site = Path.Combine(dir, "site");
        string outside = Path.Combine(dir, "outside");
        Directory.CreateDirectory(Path.Combine(site, "sub"));
        Directory.CreateDirectory(outside);
        File.WriteAllText(Path.Combine(site, "index.html"), "<p>x</p>");
        File.WriteAllText(Path.Combine(site, "sub", "a.css"), "p{}");
        File.WriteAllText(Path.Combine(outside, "secret.txt"), "secret");

        Check(LocalHtmlPages.Resolve(site, "/index.html") != null, "a file in the folder resolves");
        Check(LocalHtmlPages.Resolve(site, "/sub/a.css") != null, "a file in a subfolder resolves");
        Check(LocalHtmlPages.Resolve(site, "/../outside/secret.txt") == null, "../ is refused");
        Check(LocalHtmlPages.Resolve(site, "/sub/../../outside/secret.txt") == null, "sub/../../ is refused");
        Check(LocalHtmlPages.Resolve(site, "/..\\outside\\secret.txt") == null, "..\\ is refused");
        Check(LocalHtmlPages.Resolve(site, "/C:/Windows/win.ini") == null, "a drive is refused");
        Check(LocalHtmlPages.Resolve(site, "/index.html:stream") == null, "a stream is refused");
        Check(LocalHtmlPages.Resolve(site, "/missing.html") == null, "a missing file is null");
        Check(LocalHtmlPages.Resolve(site, "/") == null, "the bare folder is null");
        Check(LocalHtmlPages.Resolve(site + "-evil", "/x") == null && LocalHtmlPages.Resolve(site, "/../site-evil/x") == null, "a sibling folder with the same prefix is refused");

        using (var ok = LocalHtmlPages.OpenContained(site, "/sub/a.css", out string? full))
            Check(ok != null && full != null, "OpenContained opens a file inside");

        // A junction inside the folder that leads outside (junctions need no admin rights).
        string junction = Path.Combine(site, "jump");
        bool made = RunQuiet("cmd.exe", "/c mklink /J \"" + junction + "\" \"" + outside + "\"") && Directory.Exists(junction);
        if (made)
        {
            Check(LocalHtmlPages.Resolve(site, "/jump/secret.txt") != null, "(lexically the junction looks inside)");
            using (var bad = LocalHtmlPages.OpenContained(site, "/jump/secret.txt", out _))
                Check(bad == null, "a junction leading outside is refused (real path checked)");
            Directory.Delete(junction);
        }
        else Console.WriteLine("  skip junction check (mklink /J failed)");

        // A file symlink needs admin or developer mode: checked when it can be made.
        string link = Path.Combine(site, "link.txt");
        if (RunQuiet("cmd.exe", "/c mklink \"" + link + "\" \"" + Path.Combine(outside, "secret.txt") + "\"") && File.Exists(link))
        {
            using (var bad = LocalHtmlPages.OpenContained(site, "/link.txt", out _))
                Check(bad == null, "a file symlink leading outside is refused");
            File.Delete(link);
        }
        else Console.WriteLine("  skip file-symlink check (no symlink rights)");
    }

    private static void Slots()
    {
        Check(LocalHtmlPages.SlotOf("kitvei-pages-0", LocalHtmlPages.PagesHostPrefix, 64) == 0, "kitvei-pages-0 is slot 0");
        Check(LocalHtmlPages.SlotOf("kitvei-pages-63", LocalHtmlPages.PagesHostPrefix, 64) == 63, "kitvei-pages-63 is slot 63");
        Check(LocalHtmlPages.SlotOf("kitvei-pages-64", LocalHtmlPages.PagesHostPrefix, 64) == -1, "past the pool is no slot");
        Check(LocalHtmlPages.SlotOf("kitvei-pages-07", LocalHtmlPages.PagesHostPrefix, 64) == -1, "a leading zero is no slot (one name per slot)");
        Check(LocalHtmlPages.SlotOf("kitvei-pages-", LocalHtmlPages.PagesHostPrefix, 64) == -1, "no digits is no slot");
        Check(LocalHtmlPages.SlotOf("kitvei-pages-1x", LocalHtmlPages.PagesHostPrefix, 64) == -1, "junk is no slot");
        Check(LocalHtmlPages.SlotOf("kitvei-localhtml-5", LocalHtmlPages.ServedHostPrefix, 64) == 5, "served host slot");
        Check(LocalHtmlPages.ContentSecurityPolicy.Contains("frame-src 'self'") && !LocalHtmlPages.ContentSecurityPolicy.Contains("http:"),
            "the CSP frames only 'self' and allows no http: host");
    }

    private static void Pool(string dir)
    {
        string file = Path.Combine(dir, "root", HtmlPageHostPool.FileName);
        var pool = new HtmlPageHostPool(file, 3);
        Check(pool.Acquire(@"C:\a") == -1, "no file yet: every slot is dirty, nothing is given out");
        Check(pool.FreeCount() == 0, "no free slot before a clear");
        int dirty = pool.PickToClear(_ => false);
        Check(dirty == 0, "the first dirty slot is picked to clear");
        pool.MarkFree(dirty);
        Check(pool.Acquire(@"C:\a") == 0, "after the clear, folder a gets slot 0");
        Check(pool.Acquire(@"C:\A\") == 0, "the same folder (case, trailing separator) keeps its slot");
        for (int i = 0; i < 2; i++) { int s = pool.PickToClear(_ => false); pool.MarkFree(s); }
        Check(pool.FolderOf(0) != null, "clearing dirty slots never takes an assigned one");
        int b = pool.Acquire(@"C:\b");
        System.Threading.Thread.Sleep(5);
        int c = pool.Acquire(@"C:\c");
        Check(b != c && b > 0 && c > 0, "b and c get their own slots");
        Check(pool.Acquire(@"C:\d") == -1, "pool full: d waits for a clear");

        var reloaded = new HtmlPageHostPool(file, 3);
        Check(reloaded.Acquire(@"C:\b") == b, "a folder keeps its slot across loads (restart)");

        // a was used first, then b (re-touched by the reload), then c: a is the least recently used; b is open.
        int victim = reloaded.PickToClear(s => s == b);
        Check(victim == 0 && reloaded.FolderOf(0) == null, "the least recently used folder that is not open gives its slot up");
        Check(reloaded.Acquire(@"C:\d") == -1, "its slot is dirty until the clear is checked");
        reloaded.MarkFree(victim);
        Check(reloaded.Acquire(@"C:\d") == 0, "after the clear, d gets it");
        Check(reloaded.Acquire(@"C:\a") == -1, "a, which gave it up, has none now");
        Check(reloaded.PickToClear(_ => true) == -1, "every folder open: nothing can be freed");

        File.WriteAllText(file, "{ not json");
        var damaged = new HtmlPageHostPool(file, 3);
        Check(damaged.Acquire(@"C:\d") == -1 && damaged.FreeCount() == 0, "a damaged file: every slot dirty, nothing reused unchecked");

        // Leases: a slot another LIVE process has open is never cleared; a dead process's lease counts for nothing.
        var other = System.Diagnostics.Process.GetProcesses().Select(p =>
        {
            try { return (pid: p.Id, start: p.StartTime.ToUniversalTime().Ticks); } catch { return (pid: 0, start: 0L); }
        }).First(p => p.pid != 0 && p.pid != Environment.ProcessId);
        File.WriteAllText(file, "{\"slots\":[" +
            "{\"folder\":\"C:\\\\live\",\"used\":1,\"pid\":" + other.pid + ",\"pidStart\":" + other.start + "}," +
            "{\"folder\":\"C:\\\\dead\",\"used\":2,\"pid\":" + other.pid + ",\"pidStart\":" + (other.start + 1) + "}," +
            "{\"folder\":\"C:\\\\mine\",\"used\":3}]}");
        var leased = new HtmlPageHostPool(file, 3);
        Check(leased.PickToClear(_ => false) == 1, "a live other process's slot is skipped; a dead one's lease is ignored (LRU 'dead' cleared)");
        leased.MarkFree(1);
        Check(leased.PickToClear(_ => false) == 2, "next: this process's unused folder");
        leased.MarkFree(2);
        Check(leased.PickToClear(_ => false) == -1, "the live other process's slot is never picked");
        int mine = leased.Acquire(@"C:\new");
        Check(mine == 1, "a freed slot is given out");
        Check(File.ReadAllText(file).Contains("\"pid\": " + Environment.ProcessId), "acquiring writes this process's lease");
        leased.EndLease(mine);
        Check(!File.ReadAllText(file).Contains("\"pid\": " + Environment.ProcessId), "closing the folder ends the lease");

        File.WriteAllText(file, "{\"slots\":[{\"folder\":\"C:\\\\x\",\"used\":1},{\"folder\":\"C:\\\\x\",\"used\":2},{\"dirty\":false,\"used\":0}]}");
        var twice = new HtmlPageHostPool(file, 3);
        Check(twice.FolderOf(0) == null && twice.FolderOf(1) == @"C:\x", "a folder listed twice keeps only its most recent slot");
        Check(twice.Acquire(@"C:\y") == 2, "the other slot is dirty; the free one is used");
    }

    private static bool RunQuiet(string exe, string args)
    {
        try
        {
            using var p = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(exe, args)
            { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true });
            if (p == null) return false;
            p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd();
            p.WaitForExit();
            return p.ExitCode == 0;
        }
        catch { return false; }
    }
}
