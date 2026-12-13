using System.Net;
using System.Runtime.InteropServices;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodeshService.Hosting;
using KitveiHakodeshService.Ipc;
using MessagePack;
using Microsoft.Extensions.Logging.Abstractions;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Selftests for the "never ask for admin" changes (run in GitHub Actions, no-admin-check.yml):
///
///   --crawler-background-selftest --drive R
///       R: must be a non-NTFS volume (the workflow attaches a FAT32 VHD), so the MFT crawl
///       fails and EnumeratePathsWithFallback takes the directory walk. Checks the walk runs in
///       THREAD_MODE_BACKGROUND, the mode ends afterwards (also after cancellation and an
///       exception), a thread already in background mode stays in it, and the paths equal a
///       plain walk and the files written.
///
///   --installed-copy-selftest --expect-installed true|false
///       WindowsServiceMode.IsInstallFolder cases; IsInstalledCopy for THIS exe's folder; the
///       Dispatcher's checkForUpdateNow / installUpdate gates and the UpdaterService gate, with a
///       fake network that records every request.
/// </summary>
internal static class NoAdminChecks
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    // ── Thread background mode ────────────────────────────────────────────────

    private const int THREAD_MODE_BACKGROUND_BEGIN = 0x00010000;
    private const int THREAD_MODE_BACKGROUND_END = 0x00020000;
    private const int ERROR_PROCESS_MODE_ALREADY_BACKGROUND = 402;
    private const int ERROR_THREAD_MODE_ALREADY_BACKGROUND = 400;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetThreadPriority(IntPtr hThread, int nPriority);

    [DllImport("kernel32.dll")]
    private static extern int GetThreadPriority(IntPtr hThread);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentThread();

    /// <summary>Is the calling thread in background mode? BEGIN fails with 402 exactly then
    /// (SetThreadPriority docs); when it succeeds we were not, and END undoes it at once.</summary>
    private static bool InBackgroundMode()
    {
        if (SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN))
        {
            SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END);
            return false;
        }
        int error = Marshal.GetLastWin32Error();
        // 400 ERROR_THREAD_MODE_ALREADY_BACKGROUND is what a thread in the mode gets (402 is the process-mode code)
        if (error != ERROR_THREAD_MODE_ALREADY_BACKGROUND && error != ERROR_PROCESS_MODE_ALREADY_BACKGROUND)
            throw new InvalidOperationException($"background probe: unexpected error {error}");
        return true;
    }

    // ── Resumable folder walk + drive walk gate ───────────────────────────────

    /// <summary>
    /// --resumable-walk-selftest --root DIR: builds a small tree under DIR (an empty scratch folder), walks it into a fresh
    /// index beside it, then checks: a full pass indexes every file; a deleted file and a deleted folder leave the index and a
    /// new file enters it on the next pass; a pass cancelled after a checkpoint resumes there (walks only the rest) and ends
    /// with the same documents; the walk runs in background mode and leaves it; the drive gate lets a folder listing in at a
    /// long walk's checkpoint.
    /// </summary>
    public static int RunResumableWalk(string scratch)
    {
        _failures = 0;
        string root = Path.Combine(Path.GetFullPath(scratch), "tree");
        string indexDir = Path.Combine(Path.GetFullPath(scratch), "index");
        if (Directory.Exists(root)) Directory.Delete(root, true);
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        int total = 0;
        for (int d = 0; d < 6; d++)
            for (int s = 0; s < 3; s++)
            {
                string dir = Path.Combine(root, "dir" + d, "sub" + s);
                Directory.CreateDirectory(dir);
                for (int f = 0; f < 5; f++) { File.WriteAllText(Path.Combine(dir, $"walkfile{d}{s}{f}.pdf"), "x"); total++; }
            }
        File.WriteAllText(Path.Combine(root, "rootfile.pdf"), "x"); total++;
        File.WriteAllText(Path.Combine(root, "ignored.xyz"), "x");
        char drive = char.ToUpperInvariant(root[0]);
        string lowerRoot = root.ToLowerInvariant().TrimEnd('\\');

        using (var index = new LocalFileIndex(indexDir))
        {
            bool backgroundSeen = false;
            long written = index.WalkDriveResumable(drive, true, null, _ => backgroundSeen |= InBackgroundMode(), CancellationToken.None, lowerRoot);
            Check(written == total, $"full pass wrote every file ({written} of {total})");
            Check(index.Count() == total, $"index holds every file ({index.Count()})");
            Check(backgroundSeen, "walk ran in background mode");
            Check(!InBackgroundMode(), "background mode left after the walk");
            var state = LocalFileIndex.LoadWalkState(indexDir, drive);
            Check(state.ResumeAfter is null && state.LastCompletedUtcTicks > 0, "completed pass recorded on disk");
            Check(index.WalkNeedOf(drive, false) == LocalFileIndex.DriveWalkNeed.None, "no new pass due right after one completed");

            File.Delete(Path.Combine(root, "dir0", "sub0", "walkfile000.pdf"));
            Directory.Delete(Path.Combine(root, "dir1"), true);
            File.WriteAllText(Path.Combine(root, "dir2", "newfile.pdf"), "x");
            int expected = total - 1 - 15 + 1;
            index.WalkDriveResumable(drive, true, null, null, CancellationToken.None, lowerRoot);
            Check(index.Count() == expected, $"after delete/add the index holds {expected} ({index.Count()})");
            Check(index.Search("walkfile000").Count == 0, "deleted file left the index");
            Check(index.Search("walkfile100").Count == 0, "files of a deleted folder left the index");
            Check(index.Search("newfile").Count == 1, "new file entered the index");

            // resume: checkpoint every 5 files, cancel once 30 are written
            int saved = LocalFileIndex.WalkCommitEveryFiles;
            LocalFileIndex.WalkCommitEveryFiles = 5;
            try
            {
                using var cts = new CancellationTokenSource();
                try
                {
                    index.WalkDriveResumable(drive, true, null, n => { if (n >= 30) cts.Cancel(); }, cts.Token, lowerRoot);
                    Check(false, "cancelled walk threw");
                }
                catch (OperationCanceledException) { }
                state = LocalFileIndex.LoadWalkState(indexDir, drive);
                Check(!string.IsNullOrEmpty(state.ResumeAfter), $"checkpoint saved: {state.ResumeAfter}");
                Check(index.WalkNeedOf(drive, false) == LocalFileIndex.DriveWalkNeed.Resume, "next time resumes");
                long rest = index.WalkDriveResumable(drive, false, null, null, CancellationToken.None, lowerRoot);
                Check(rest > 0 && rest < expected, $"resume walked only the rest ({rest} of {expected})");
                Check(index.Count() == expected, $"after resume the index holds {expected} ({index.Count()})");
            }
            finally { LocalFileIndex.WalkCommitEveryFiles = saved; }
        }

        // gate: a short listing waits for the long walk and gets in at its checkpoint
        using (var hold = LocalDriveWalkGate.EnterLong('Q', CancellationToken.None))
        {
            bool shortGotIn = false;
            var t = new Thread(() => { using (LocalDriveWalkGate.EnterShort('Q', CancellationToken.None)) shortGotIn = true; Thread.Sleep(200); });
            t.Start();
            Thread.Sleep(300);
            Check(!shortGotIn, "short listing waits while the long walk holds the drive");
            hold.YieldIfWanted(CancellationToken.None);
            Check(shortGotIn, "short listing got in at the long walk's checkpoint");
            t.Join();
        }

        Console.WriteLine(_failures == 0 ? "resumable walk selftest: all ok" : $"resumable walk selftest: {_failures} FAILED");
        return _failures;
    }

    public static int RunCrawler(char drive)
    {
        _failures = 0;
        string root = drive + ":\\";
        var info = new DriveInfo(root);
        Console.WriteLine($"[crawler-background] {root} format {info.DriveFormat}");
        Check(!string.Equals(info.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase), "test volume is not NTFS (MFT crawl must fail)");

        // 60 folders x 50 files, every 5th not indexed; plus a skipped system folder name.
        var expected = new HashSet<string>(StringComparer.Ordinal);
        for (int d = 0; d < 60; d++)
        {
            string dir = Path.Combine(root, "tree", "d" + d, "sub");
            Directory.CreateDirectory(dir);
            for (int f = 0; f < 50; f++)
            {
                string name = Path.Combine(dir, $"f{f}" + (f % 5 == 0 ? ".bin" : f % 2 == 0 ? ".pdf" : ".docx"));
                File.WriteAllBytes(name, []);
                if (LocalFileIndexMftCrawler.IsAllowedExtension(name)) expected.Add(name.ToLowerInvariant());
            }
        }
        Directory.CreateDirectory(Path.Combine(root, "tree", "Windows"));
        File.WriteAllBytes(Path.Combine(root, "tree", "Windows", "skipped.pdf"), []);
        Console.WriteLine($"  wrote {expected.Count} indexable files");

        int before = GetThreadPriority(GetCurrentThread());
        Check(!InBackgroundMode(), $"test thread starts in normal mode (priority {before})");

        // 1. A full walk: background inside, normal after, same paths as a plain walk.
        var statuses = new List<string>();
        int insideChecks = 0, insideBackground = 0, insidePriority = int.MinValue;
        List<string> paths = LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, statuses.Add, _ =>
        {
            insideChecks++;
            if (InBackgroundMode()) insideBackground++;
            insidePriority = GetThreadPriority(GetCurrentThread());
        });
        foreach (string s in statuses) Console.WriteLine("  status: " + s);
        Check(statuses.Any(s => s.Contains("falling back to directory walk", StringComparison.Ordinal)), "MFT crawl failed and the walk ran");
        Check(insideChecks >= 2 && insideBackground == insideChecks, $"background mode during the walk ({insideBackground}/{insideChecks} progress callbacks; GetThreadPriority inside = {insidePriority})");
        Check(!InBackgroundMode(), "normal mode after the walk");
        Check(GetThreadPriority(GetCurrentThread()) == before, $"priority restored ({GetThreadPriority(GetCurrentThread())} == {before})");
        var plain = LocalFileIndexDirectoryCrawler.EnumeratePaths(drive).ToList();
        Check(paths.Count == plain.Count && new HashSet<string>(paths).SetEquals(plain), $"paths equal a plain walk ({paths.Count} vs {plain.Count})");
        Check(new HashSet<string>(paths).SetEquals(expected), $"paths equal the files written ({paths.Count} vs {expected.Count}; skipped folder and .bin left out)");
        Check(!InBackgroundMode(), "plain EnumeratePaths does not enter background mode");

        // 2. Cancelled mid-walk.
        using (var cts = new CancellationTokenSource())
        {
            bool cancelled = false, wasBackground = false;
            try
            {
                LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, null, _ => { wasBackground = InBackgroundMode(); cts.Cancel(); }, cts.Token);
            }
            catch (OperationCanceledException) { cancelled = true; }
            Check(cancelled && wasBackground, "cancellation mid-walk throws OperationCanceledException (walk was in background mode)");
            Check(!InBackgroundMode(), "normal mode after cancellation");
        }

        // 3. An exception out of the walk (a throwing progress callback).
        bool threw = false;
        try
        {
            LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, null, _ => throw new InvalidOperationException("test failure"));
        }
        catch (InvalidOperationException) { threw = true; }
        Check(threw, "an exception propagates out of the walk");
        Check(!InBackgroundMode(), "normal mode after an exception");

        // 4. Already in background mode: walks in it and leaves it on (the caller's mode).
        Check(SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN), "outer caller enters background mode");
        statuses.Clear();
        int nestedInside = 0, nestedChecks = 0;
        List<string> nested = LocalFileIndexDirectoryCrawler.EnumeratePathsWithFallback(drive, statuses.Add, _ => { nestedChecks++; if (InBackgroundMode()) nestedInside++; });
        Check(statuses.Any(s => s.Contains("already in background mode", StringComparison.Ordinal)), "nested call reports error 402 (already background)");
        Check(nestedChecks > 0 && nestedInside == nestedChecks, "nested walk ran in background mode");
        Check(InBackgroundMode(), "outer background mode kept after the nested walk");
        Check(nested.Count == expected.Count, "nested walk found the same paths");
        SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END);
        Check(!InBackgroundMode(), "outer caller left background mode");

        Console.WriteLine(_failures == 0 ? "[crawler-background] PASS" : $"[crawler-background] FAIL ({_failures})");
        return _failures;
    }

    // ── Installed copy ────────────────────────────────────────────────────────

    private sealed class FakeNetwork : HttpMessageHandler
    {
        public int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Interlocked.Increment(ref Requests);
            Console.WriteLine($"  fake network: {request.Method} {request.RequestUri}");
            throw new HttpRequestException("fake network: offline");
        }
    }

    public static int RunInstalledCopy(bool expectInstalled)
    {
        _failures = 0;
        Console.WriteLine($"[installed-copy] exe {Environment.ProcessPath}");

        string local = @"C:\Users\u\AppData\Local";
        string inst = local + @"\KleiKodesh\KitveiHakodeshService";
        (string? dir, string? lad, bool want, string what)[] cases =
        [
            (inst, local, true, "exact install folder"),
            (inst.ToUpperInvariant(), local, true, "upper case"),
            (inst.ToLowerInvariant(), local.ToUpperInvariant(), true, "mixed case on both sides"),
            (inst + @"\", local, true, "trailing backslash on the exe folder"),
            (inst + @"\\", local + @"\", true, "doubled trailing backslash / LocalAppData with a trailing one"),
            (inst.Replace('\\', '/'), local, true, "forward slashes"),
            (local + @"\KleiKodesh\X\..\KitveiHakodeshService", local, true, ".. segment"),
            (local + @"\KleiKodesh\.\KitveiHakodeshService", local, true, ". segment"),
            (inst + @"\bin", local, false, "subfolder of the install folder"),
            (local + @"\KleiKodesh", local, false, "the parent folder"),
            (inst + "2", local, false, "sibling with a longer name"),
            (local + @"\KleiKodesh\KitveiHakodeshServic", local, false, "sibling with a shorter name"),
            (@"C:\src\KitveiHakodeshService\bin\Debug\net10.0-windows", local, false, "dev build output"),
            (@"C:\Users\other\AppData\Local\KleiKodesh\KitveiHakodeshService", local, false, "another user's install folder"),
            (@"D:\Portable\KleiKodesh\KitveiHakodeshService", local, false, "unzipped copy with the same folder names"),
            (null, local, false, "no exe folder"),
            ("", local, false, "empty exe folder"),
            (inst, null, false, "no LocalAppData"),
            (inst, "", false, "empty LocalAppData"),
        ];
        foreach (var c in cases)
            Check(WindowsServiceMode.IsInstallFolder(c.dir, c.lad) == c.want, $"IsInstallFolder {c.what} -> {c.want}");

        bool installed = WindowsServiceMode.IsInstalledCopy;
        Console.WriteLine($"  IsWindowsService={WindowsServiceMode.IsWindowsService} IsInstalledCopy={installed} LocalAppData={Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)}");
        Check(installed == expectInstalled, $"IsInstalledCopy == {expectInstalled} for this exe");

        var network = new FakeNetwork();
        var updater = new KitveiHakodeshService.KitveiHakodesh.Updater(new HttpClient(network), NullLogger<KitveiHakodeshService.KitveiHakodesh.Updater>.Instance);
        var dispatcher = new Dispatcher(null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!,
            null!, null!, null!, null!, updater, null!, null!, null!, NullLogger<Dispatcher>.Instance);

        Console.WriteLine($"  installed version stamp: {KitveiHakodeshService.KitveiHakodesh.Updater.InstalledVersion() ?? "(none)"}; updates turned off: {TurnedOff()}");
        var check = Call(dispatcher, "checkForUpdateNow");
        string checkError = check.Result?.GetValueOrDefault("CheckError") as string ?? "";
        Console.WriteLine($"  checkForUpdateNow: CheckError='{checkError}', network requests={network.Requests}");
        if (expectInstalled)
            Check(network.Requests > 0 && checkError.Contains("fake network", StringComparison.Ordinal), "checkForUpdateNow ran the update check (reached the network)");
        else
            Check(network.Requests == 0 && checkError == "updates are checked only by the installed copy", "checkForUpdateNow refused, no network");

        var install = Call(dispatcher, "installUpdate");
        string installError = install.Result?.GetValueOrDefault("Error") as string ?? "";
        bool installOk = install.Result?.GetValueOrDefault("Ok") is true;
        Console.WriteLine($"  installUpdate: Ok={installOk} Error='{installError}'");
        if (expectInstalled)
            Check(!installOk && installError == "no update is ready", "installUpdate passes the gate (no update ready on the runner)");
        else
            Check(!installOk && installError == "updates are installed only by the installed copy", "installUpdate refused for a non-installed copy");

        int before = network.Requests;
        var service = new KitveiHakodeshService.KitveiHakodesh.UpdaterService(updater, null!, NullLogger<KitveiHakodeshService.KitveiHakodesh.UpdaterService>.Instance);
        service.StartAsync(CancellationToken.None).GetAwaiter().GetResult();
        Thread.Sleep(1000);
        bool finished = service.ExecuteTask?.IsCompleted ?? true;
        service.StopAsync(CancellationToken.None).GetAwaiter().GetResult();
        Check(finished == !expectInstalled, expectInstalled ? "UpdaterService keeps running (waits its startup delay)" : "UpdaterService ends at once");
        Check(network.Requests == before, "UpdaterService made no request within 1 s");

        Console.WriteLine(_failures == 0 ? "[installed-copy] PASS" : $"[installed-copy] FAIL ({_failures})");
        return _failures;
    }

    private static bool TurnedOff() => global::KitveiHakodesh.Core.Settings.AppSettingsRegistry.GetTurnOffUpdates();

    private sealed record Reply(bool Ok, string? Error, Dictionary<string, object?>? Result);

    private static Reply Call(Dispatcher dispatcher, string op)
    {
        byte[] request = MessagePackSerializer.Serialize(new Dictionary<string, object> { ["Op"] = op });
        byte[] response = dispatcher.DispatchAsync(request, CancellationToken.None).GetAwaiter().GetResult();
        var envelope = MessagePackSerializer.Deserialize<Dictionary<string, object?>>(response);
        bool ok = envelope.TryGetValue("Ok", out object? okValue) && okValue is true;
        string? error = envelope.TryGetValue("Error", out object? e) ? e as string : null;
        byte[]? result = envelope.TryGetValue("Result", out object? r) ? r as byte[] : null;
        var decoded = result is { Length: > 0 } ? MessagePackSerializer.Deserialize<Dictionary<string, object?>>(result) : null;
        return new Reply(ok, error, decoded);
    }
}
