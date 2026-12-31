using System.Diagnostics;
using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using static KitveiHakodeshService.Tests.ServiceVolumeProbe;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The whole "install update" path for real (update-live-check.yml; needs admin, changes the hosts file - CI only):
/// the INSTALLED copy of the service from this commit, the real latest release from GitHub, its real installer process.
/// GitHub is reached through a relay in this process, so the connection can be slowed, frozen or left hanging.
///
///   --update-live-check --latest v11.2.0 --mode console|service [--addin HARNESS.exe]
///
/// The stamped installed version must be older than OldVersion. The "already downloaded" older installer is a stand-in
/// (a copy of cmd.exe under the installer's name): what is checked is which file is started, when, and how often.
/// </summary>
internal static class UpdateLiveCheck
{
    private const string OldVersion = "v0.0.5";
    private static readonly string InstallFolder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KleiKodesh", "KitveiHakodeshService");
    private static readonly string Updates = Path.Combine(InstallFolder, "updates");
    private static readonly Stopwatch Clock = Stopwatch.StartNew();
    private static string latest = "", mode = "";
    private static int failures;
    private static Process? console;

    private static void Log(string line) => Console.WriteLine($"{Clock.Elapsed.TotalSeconds,7:F1}  {line}");

    private static void Check(bool ok, string what)
    {
        Log((ok ? "PASS " : "FAIL ") + what);
        if (!ok) failures++;
    }

    public static int Run(string[] args)
    {
        string? Arg(string name) => Array.IndexOf(args, name) is >= 0 and var i ? args[i + 1] : null;
        latest = Arg("--latest")!;
        mode = Arg("--mode")!;
        string? addin = Arg("--addin");
        using var relay = new Relay();
        try
        {
            if (addin is null)
            {
                Restart();
                AppAsync(relay).GetAwaiter().GetResult();
            }
            else AddinAsync(relay, addin).GetAwaiter().GetResult();
        }
        catch (Exception ex) { Log("FAIL " + ex); failures++; }
        finally { StopService(); KillInstallers(); }
        Console.WriteLine(failures == 0 ? $"UPDATE-LIVE {mode}: PASS" : $"UPDATE-LIVE {mode}: FAIL ({failures})");
        return failures;
    }

    // ── the app's service ────────────────────────────────────────────────────────────────

    private static async Task AppAsync(Relay relay)
    {
        using var stop = new CancellationTokenSource();
        var frames = new Frames();
        Task watch = frames.WatchAsync(stop.Token);

        Log("## 1. nothing downloaded: check now downloads the real release, with a moving percentage");
        Reset(withOld: false); relay.BytesPerSecond = 20_000_000; frames.Clear();
        var status = await CallAsync("checkForUpdateNow");
        Check(status?["Ready"] is true && status["Version"] as string == latest && status["CheckError"] as string == "",
            $"check now: ready {status?["Version"]}, error '{status?["CheckError"]}'");
        Check(frames.Percents(latest).Count >= 5, $"percentages pushed: {string.Join(" ", frames.Percents(latest))}");
        Check(new FileInfo(Installer(latest)).Length > 50_000_000, $"the installer is on disk, {new FileInfo(Installer(latest)).Length} bytes");

        Log("## 2. install: checks again (nothing newer), then the real installer opens");
        relay.BytesPerSecond = 0;
        long began = Clock.ElapsedMilliseconds;
        var install = await CallAsync("installUpdate");
        bool opened = await StartedAsync(latest, 5);
        Check(install?["Ok"] is true && opened, $"{latest} opened {Clock.ElapsedMilliseconds - began} ms after the click (error '{install?["Error"]}')");
        KillInstallers();

        Log("## 3. an older one is downloaded: install gets the newer one first and opens only that");
        Reset(withOld: true); relay.BytesPerSecond = 20_000_000; frames.Clear();
        Task<Dictionary<string, object?>?> one = CallAsync("installUpdate"), two = CallAsync("installUpdate"); // a click in two windows
        install = await one; await two;
        await Task.Delay(1500);
        Check(install?["Ok"] is true && Running(latest) == 1 && Running(OldVersion) == 0,
            $"two clicks: {latest} x{Running(latest)}, {OldVersion} x{Running(OldVersion)}; percentages {string.Join(" ", frames.Percents(latest))}");
        Check(!File.Exists(Installer(OldVersion)), "the older installer is gone after the newer one landed");
        KillInstallers();

        Log("## 4. install without waiting, in the middle of the download");
        Reset(withOld: true); relay.BytesPerSecond = 3_000_000; frames.Clear();
        one = CallAsync("installUpdate");
        await frames.UntilPercentAsync(latest, 5);
        began = Clock.ElapsedMilliseconds;
        await CallAsync("installUpdateWithoutWaiting");
        install = await one;
        long took = Clock.ElapsedMilliseconds - began;
        opened = await StartedAsync(OldVersion, 5);
        Check(install?["Ok"] is true && opened && took < 2000 && Running(latest) == 0, $"{OldVersion} opened, answered {took} ms after the click");
        KillInstallers();

        Log("## 5. the app is closed during the download: it finishes, no installer opens");
        Reset(withOld: true); relay.BytesPerSecond = 15_000_000; frames.Clear();
        var closing = await SendAsync("installUpdate");
        await frames.UntilPercentAsync(latest, 5);
        closing.Dispose();
        for (int i = 0; i < 60 && !File.Exists(Installer(latest)); i++) await Task.Delay(500);
        await Task.Delay(4000);
        Check(File.Exists(Installer(latest)), $"{latest} finished downloading");
        Check(Running(latest) + Running(OldVersion) == 0, "no installer opened");

        Log("## 6. another program (Word) is downloading: its percentage is shown, and it can be skipped");
        Reset(withOld: true); frames.Clear();
        string part = Path.Combine(Updates, "KleiKodeshSetup-v98.0.0.exe.1000000.part");
        using (var held = global::KitveiHakodesh.Core.Updates.UpdateInstallers.TryTakeDownloadLock(Updates)!)
        {
            using (var other = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                one = CallAsync("installUpdate");
                for (int i = 0; i < 4; i++) { other.Write(new byte[200_000]); other.Flush(); await Task.Delay(900); }
                Check(frames.Percents("v98.0.0").Count >= 3, $"its percentages: {string.Join(" ", frames.Percents("v98.0.0"))}");
                await CallAsync("installUpdateWithoutWaiting");
                await one;
                Check(await StartedAsync(OldVersion, 5), $"{OldVersion} opened without waiting for it");
            }
            File.Delete(part);
        }
        KillInstallers();

        Log("## 7. GitHub hangs (connects, never answers): the downloaded one opens by itself");
        Reset(withOld: true); relay.Hang(); Restart();
        stop.Cancel(); await watch;
        began = Clock.ElapsedMilliseconds;
        install = await CallAsync("installUpdate");
        took = Clock.ElapsedMilliseconds - began;
        opened = await StartedAsync(OldVersion, 5);
        Check(install?["Ok"] is true && opened && took is > 5_000 and < 60_000, $"{OldVersion} opened after {took} ms");
        KillInstallers();
        one = CallAsync("installUpdate"); await Task.Delay(2500);
        began = Clock.ElapsedMilliseconds;
        await CallAsync("installUpdateWithoutWaiting"); await one;
        Check(await StartedAsync(OldVersion, 5) && Clock.ElapsedMilliseconds - began < 3000, $"or {Clock.ElapsedMilliseconds - began} ms after \"without waiting\"");
        KillInstallers();

        Log("## 8. the download freezes in the middle: the downloaded one opens after the 2 minute limit");
        Reset(withOld: true); relay.BytesPerSecond = 5_000_000; Restart();
        using var stop2 = new CancellationTokenSource();
        var frames2 = new Frames(); watch = frames2.WatchAsync(stop2.Token);
        one = CallAsync("installUpdate");
        await frames2.UntilPercentAsync(latest, 5);
        relay.Freeze();
        began = Clock.ElapsedMilliseconds;
        install = await one;
        took = Clock.ElapsedMilliseconds - began;
        opened = await StartedAsync(OldVersion, 5);
        Check(install?["Ok"] is true && opened && took is > 100_000 and < 140_000, $"{OldVersion} opened {took / 1000} s after the freeze");
        Check(Directory.GetFiles(Updates, "*.part").Length == 0, "no partial file left");
        stop2.Cancel(); await watch;
    }

    // ── the Word add-in's own updater and progress window (.NET Framework, addin-update-harness.cs) ────

    private static async Task AddinAsync(Relay relay, string harness)
    {
        Log("## A1. the window shows the download, then the newer installer opens");
        Reset(withOld: true); relay.BytesPerSecond = 15_000_000;
        var ui = await HarnessAsync(harness, "wait", null);
        await Task.Delay(1500);
        Check(Running(latest) == 1 && Running(OldVersion) == 0, $"{latest} x{Running(latest)}, {OldVersion} x{Running(OldVersion)}");
        Check(ui.Count(l => l.Contains('%')) >= 5, $"percentages in the window: {ui.Count(l => l.Contains('%'))}");
        Responsive(ui);
        KillInstallers();

        Log("## A2. install without waiting");
        Reset(withOld: true); relay.BytesPerSecond = 3_000_000;
        ui = await HarnessAsync(harness, "skip", null);
        Check(await StartedAsync(OldVersion, 5) && Running(latest) == 0, $"{OldVersion} opened: {ui.LastOrDefault(l => l.Contains("closed"))}");
        Responsive(ui);
        KillInstallers();

        Log("## A3. cancel: nothing opens, no error, no partial file");
        Reset(withOld: true);
        ui = await HarnessAsync(harness, "cancel", null);
        await Task.Delay(3000);
        Check(Running(latest) + Running(OldVersion) == 0 && !ui.Any(l => l.StartsWith("box after")), "nothing opened, no message");
        Check(Directory.GetFiles(Updates, "*.part").Length == 0 && File.Exists(Installer(OldVersion)), "no partial file; the downloaded one is kept");
        Responsive(ui);

        Log("## A4. GitHub hangs: the downloaded one opens by itself");
        Reset(withOld: true); relay.Hang();
        long began = Clock.ElapsedMilliseconds;
        ui = await HarnessAsync(harness, "wait", null);
        Check(await StartedAsync(OldVersion, 5) && Clock.ElapsedMilliseconds - began < 75_000, $"{OldVersion} opened after {(Clock.ElapsedMilliseconds - began) / 1000} s");
        Responsive(ui);
        KillInstallers();

        Log("## A5. the download freezes: the downloaded one opens after the 2 minute limit (.NET Framework)");
        for (int round = 0; round < 2; round++)
        {
            Reset(withOld: true); relay.BytesPerSecond = 5_000_000;
            ui = await HarnessAsync(harness, "wait", line => { if (line.Contains("10%") || line.Contains("11%") || line.Contains("12%")) relay.Freeze(); });
            Check(await StartedAsync(OldVersion, 5) && Running(latest) == 0, $"{OldVersion} opened: {ui.LastOrDefault(l => l.Contains("closed"))}");
            Responsive(ui);
            KillInstallers();
        }

        Log("## A6. Word and the app at the same time: the window shows the app's download");
        Reset(withOld: true); relay.BytesPerSecond = 6_000_000; Restart();
        var app = CallAsync("checkForUpdateNow");
        for (int i = 0; i < 100 && Directory.GetFiles(Updates, "*.part").Length == 0; i++) await Task.Delay(100);
        ui = await HarnessAsync(harness, "wait", null);
        var status = await app;
        await Task.Delay(1500);
        Check(ui.Count(l => l.Contains('%')) >= 5 && Running(latest) == 1, $"percentages {ui.Count(l => l.Contains('%'))}, {latest} x{Running(latest)}, the app's check: '{status?["CheckError"]}'");
    }

    private static void Responsive(List<string> ui)
    {
        string gap = ui.LastOrDefault(l => l.StartsWith("longest UI pause ")) ?? "";
        Check(int.TryParse(gap.Split(' ').ElementAtOrDefault(3), out int ms) && ms < 1000, gap == "" ? "no pause measured" : gap);
    }

    private static async Task<List<string>> HarnessAsync(string exe, string what, Action<string>? onLine)
    {
        var lines = new List<string>();
        using var process = Process.Start(new ProcessStartInfo(exe, what) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = System.Text.Encoding.UTF8 })!;
        _ = process.StandardError.ReadToEndAsync().ContinueWith(t => { if (t.Result.Length > 0) Log("  harness error: " + t.Result); });
        using var limit = new CancellationTokenSource(TimeSpan.FromMinutes(4));
        try
        {
            while (await process.StandardOutput.ReadLineAsync(limit.Token) is { } line) { Log("  " + line); lines.Add(line); onLine?.Invoke(line); }
        }
        catch (OperationCanceledException) { process.Kill(); Check(false, "the harness did not end in 4 minutes"); }
        return lines;
    }

    // ── tools ────────────────────────────────────────────────────────────────────────────

    private static string Installer(string version) => Path.Combine(Updates, $"KleiKodeshSetup-{version}.exe");
    private static Process[] Processes(string version) => Process.GetProcessesByName($"KleiKodeshSetup-{version}");
    private static int Running(string version) => Processes(version).Length;

    private static async Task<bool> StartedAsync(string version, int seconds)
    {
        for (int i = 0; i < seconds * 10; i++) { if (Running(version) > 0) return true; await Task.Delay(100); }
        return false;
    }

    private static void KillInstallers()
    {
        foreach (string version in new[] { latest, OldVersion })
            foreach (Process p in Processes(version)) { try { p.Kill(true); p.WaitForExit(5000); } catch (Exception ex) { Log("kill: " + ex.Message); } }
    }

    private static void Reset(bool withOld)
    {
        KillInstallers();
        Directory.CreateDirectory(Updates);
        foreach (string f in Directory.GetFiles(Updates, "KleiKodeshSetup-*")) File.Delete(f);
        if (withOld) File.Copy(Path.Combine(Environment.SystemDirectory, "cmd.exe"), Installer(OldVersion));
    }

    private static void StopService()
    {
        if (mode == "service") Exec("sc.exe", "stop KitveiHakodeshSvc");
        else if (console is { HasExited: false }) { console.Kill(true); console.WaitForExit(); }
        for (int i = 0; i < 100 && File.Exists(@"\\.\pipe\KitveiHakodesh"); i++) Thread.Sleep(200);
        Thread.Sleep(1000);
    }

    private static void Restart()
    {
        StopService();
        if (mode == "service") Exec("sc.exe", "start KitveiHakodeshSvc");
        else console = Process.Start(new ProcessStartInfo(Path.Combine(InstallFolder, "KitveiHakodeshService.exe")) { UseShellExecute = false, RedirectStandardOutput = false });
        CallAsync("ping").GetAwaiter().GetResult();
        Log("service up");
    }

    private static void Exec(string file, string arguments)
    {
        using var p = Process.Start(new ProcessStartInfo(file, arguments) { UseShellExecute = false, RedirectStandardOutput = true })!;
        p.StandardOutput.ReadToEnd(); p.WaitForExit();
    }

    private static async Task<NamedPipeClientStream> SendAsync(string op)
    {
        var pipe = new NamedPipeClientStream(".", "KitveiHakodesh", PipeDirection.InOut, PipeOptions.Asynchronous);
        await pipe.ConnectAsync(60_000);
        await WriteFrame(pipe, Envelope(op, null), CancellationToken.None);
        return pipe;
    }

    private static async Task<Dictionary<string, object?>?> CallAsync(string op)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromMinutes(5));
        using var pipe = await SendAsync(op);
        byte[] reply = await ReadFrame(pipe, limit.Token) ?? throw new IOException(op + ": closed without an answer");
        var result = Result(reply, out string? error);
        if (error is not null) Log($"  {op}: {error}");
        return result;
    }

    /// <summary>What the apps are pushed (updateProgressStream).</summary>
    private sealed class Frames
    {
        private readonly List<(string Version, int Percent)> seen = [];
        public void Clear() { lock (seen) seen.Clear(); }
        public List<int> Percents(string version) { lock (seen) return seen.Where(f => f.Version == version).Select(f => f.Percent).Distinct().ToList(); }

        public async Task UntilPercentAsync(string version, int percent)
        {
            for (int i = 0; i < 600; i++) { if (Percents(version).Any(p => p >= percent)) return; await Task.Delay(100); }
            throw new TimeoutException($"{version} never reached {percent}%");
        }

        public async Task WatchAsync(CancellationToken ct)
        {
            try
            {
                using var pipe = await SendAsync("updateProgressStream");
                while (await ReadFrame(pipe, ct) is { } frame)
                {
                    var f = Result(frame, out _)!;
                    long total = Convert.ToInt64(f["Total"]);
                    lock (seen) seen.Add(((string)f["DownloadingVersion"]!, total > 0 ? (int)(Convert.ToInt64(f["Received"]) * 100 / total) : 0));
                }
            }
            catch (Exception ex) when (ex is OperationCanceledException or IOException) { }
        }
    }

    /// <summary>GitHub's hosts lead here (hosts file); each connection goes on to the real address, at the asked speed.</summary>
    private sealed class Relay : IDisposable
    {
        private static readonly string[] Names = ["github.com", "api.github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"];
        private static readonly string HostsFile = Path.Combine(Environment.SystemDirectory, @"drivers\etc\hosts");
        private readonly string hostsBefore = File.ReadAllText(HostsFile);
        private readonly List<TcpListener> listeners = [];
        private readonly List<TcpClient> open = [];
        private volatile bool hang, frozen;
        private int bytesPerSecond;

        /// <summary>0 = as fast as it goes. Setting it also ends a hang or freeze.</summary>
        public int BytesPerSecond { set { hang = frozen = false; Volatile.Write(ref bytesPerSecond, value); } }
        /// <summary>From now on connections are taken but never answered; the ones open are dropped.</summary>
        public void Hang() { hang = true; lock (open) { foreach (var c in open) c.Close(); open.Clear(); } }
        /// <summary>Not one more byte arrives, the connection stays open.</summary>
        public void Freeze() { Log("  relay: frozen"); frozen = true; }

        public Relay()
        {
            var lines = new List<string>();
            for (int i = 0; i < Names.Length; i++)
            {
                IPAddress real = Dns.GetHostAddresses(Names[i], AddressFamily.InterNetwork)[0];
                var local = IPAddress.Parse("127.0.0." + (11 + i));
                var listener = new TcpListener(local, 443); listener.Start(); listeners.Add(listener);
                lines.Add($"{local} {Names[i]}");
                _ = AcceptAsync(listener, real);
                Log($"relay: {Names[i]} {local} -> {real}");
            }
            File.WriteAllText(HostsFile, hostsBefore + Environment.NewLine + string.Join(Environment.NewLine, lines) + Environment.NewLine);
            Exec("ipconfig.exe", "/flushdns");
        }

        private async Task AcceptAsync(TcpListener listener, IPAddress real)
        {
            try { while (true) _ = ServeAsync(await listener.AcceptTcpClientAsync(), real); }
            catch (Exception ex) when (ex is SocketException or ObjectDisposedException) { }
        }

        private async Task ServeAsync(TcpClient client, IPAddress real)
        {
            lock (open) open.Add(client);
            if (hang) return;
            try
            {
                using var server = new TcpClient();
                await server.ConnectAsync(real, 443);
                await Task.WhenAny(CopyAsync(client.GetStream(), server.GetStream(), false), CopyAsync(server.GetStream(), client.GetStream(), true));
            }
            catch (Exception ex) when (ex is IOException or SocketException or ObjectDisposedException or InvalidOperationException) { }
            client.Close();
        }

        private async Task CopyAsync(Stream from, Stream to, bool limited)
        {
            byte[] buffer = new byte[65536];
            try
            {
                int read;
                while ((read = await from.ReadAsync(buffer)) > 0)
                {
                    while (limited && frozen) await Task.Delay(100);
                    await to.WriteAsync(buffer.AsMemory(0, read));
                    int speed = Volatile.Read(ref bytesPerSecond);
                    if (limited && speed > 0) await PaceAsync(read, speed);
                }
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        }

        private double due;
        // Task.Delay is coarse (15 ms): sleep only once a real debt has built up.
        private async Task PaceAsync(int bytes, int speed)
        {
            double now = Clock.Elapsed.TotalSeconds;
            due = Math.Max(due, now) + (double)bytes / speed;
            if (due - now > 0.05) await Task.Delay(TimeSpan.FromSeconds(due - now));
        }

        public void Dispose()
        {
            File.WriteAllText(HostsFile, hostsBefore);
            foreach (var l in listeners) l.Stop();
        }
    }
}
