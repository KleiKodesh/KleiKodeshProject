using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.Json;
using KitveiHakodesh.Core.Common;
using Microsoft.Win32;

namespace KitveiHakodesh.Core.HebrewBooks.DtSearch;

/// <summary>
/// Finds, starts and asks the user's hbsearch.exe (Y-PLONI/hbsearch: a 32-bit process over the dtSearch engine, so it cannot be
/// loaded into this 64-bit service). The installed Windows service (OtzariaHebrewBooksSearch, HTTP on 127.0.0.1:8080) is used when
/// it answers and the user named no other exe or library; otherwise this starts its own copy on a free loopback port
/// (`--serve --listen 127.0.0.1 --port N [--data-root R]`), tied to this process by a job object (it dies with the service), and
/// restarts it when the exe or the library changes. HebrewBooks' own build (3.0.114, plugin v0.6.0) has no --listen: it serves
/// http://+:port/, which Windows allows an ordinary user only on a port reserved for them, so it gets <see cref="ReservedPort"/>,
/// reserved once with the user's consent (<see cref="AllowPortAsync"/>, the netsh command hbsearch itself names). Its log goes to logs\hbsearch.log beside the app.
/// It is the user's own program: it runs with the user's rights, never as the installed service's SYSTEM account (<see cref="StartAsUser"/>).
/// Our copy does not run for nothing: unused for <see cref="StopWhenIdleFor"/> it is stopped, and the next search starts it again (as
/// VS Code does with its editor worker: editorWorkerService.ts, WorkerManager._checkStopIdleWorker).
/// hbsearch itself keeps its settings in %APPDATA%\HebrewBooks (its code, not ours).
/// </summary>
public static class HebrewBooksDtSearchHost
{
    private const string ServiceName = "OtzariaHebrewBooksSearch";
    private const string InstallerDataRootKey = @"Software\Otzaria\HebrewBooksSearch";
    private const int InstalledPort = 8080;
    /// <summary>The port of an hbsearch without --listen (below Windows' range of ports given out at random).</summary>
    private const int ReservedPort = 18980;
    private static readonly TimeSpan StartTimeout = TimeSpan.FromSeconds(20);

    /// <summary>The service's own picker (dev, no WebView2 host): Win32 \0-separated filter and title.</summary>
    public const string ExePickerFilter = "hbsearch.exe\0hbsearch.exe\0תוכניות (*.exe)\0*.exe\0כל הקבצים (*.*)\0*.*\0\0";
    public const string ExePickerTitle = "בחר את hbsearch.exe (חיפוש DT של היברו-בוקס)";

    internal static readonly HttpClient Http = new(new SocketsHttpHandler { UseProxy = false, PooledConnectionIdleTimeout = TimeSpan.FromSeconds(30) })
    {
        Timeout = Timeout.InfiniteTimeSpan,
    };

    /// <summary>Starts hbsearch as the user the service serves. Set by the installed service, which is SYSTEM itself; null = this process is the user's.</summary>
    public static Func<string, IReadOnlyList<string>, HebrewBooksDtSearchProcess>? StartAsUser { get; set; }

    private static HebrewBooksDtSearchProcess Start(string exe, IReadOnlyList<string> arguments)
    {
        if (StartAsUser is { } startAsUser) return startAsUser(exe, arguments);
        using (var me = System.Security.Principal.WindowsIdentity.GetCurrent())
            if (me.IsSystem) throw new InvalidOperationException("hbsearch.exe is not started with the system account's rights.");
        var start = new ProcessStartInfo
        {
            FileName = exe, WorkingDirectory = Path.GetDirectoryName(exe) ?? "", UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardError = true, RedirectStandardOutput = true,
        };
        foreach (string argument in arguments) start.ArgumentList.Add(argument);
        var process = Process.Start(start) ?? throw new InvalidOperationException("hbsearch.exe did not start: " + exe);
        return new HebrewBooksDtSearchProcess(process, process.StandardOutput, process.StandardError);
    }

    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static Process? _own;
    private static string _ownExe = "";
    private static string _ownRoot = "";
    private static int _ownPort;
    private static IntPtr _job;

    /// <summary>VS Code's STOP_WORKER_DELTA_TIME_MS.</summary>
    private static readonly TimeSpan StopWhenIdleFor = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan IdleCheckEvery = TimeSpan.FromSeconds(30);
    private static Timer? _idleCheck;
    private static int _inUse;
    private static long _lastUsed = Environment.TickCount64;

    /// <summary>Held while hbsearch is asked something: it is not stopped as idle meanwhile.</summary>
    internal static IDisposable Use() { Interlocked.Increment(ref _inUse); return new UseEnd(); }

    private sealed class UseEnd : IDisposable
    {
        public void Dispose()
        {
            Volatile.Write(ref _lastUsed, Environment.TickCount64);
            Interlocked.Decrement(ref _inUse);
        }
    }

    private static void StopIfIdle()
    {
        if (!Gate.Wait(0)) return;   // starting or stopping right now: the next check looks again
        try
        {
            if (_own == null || Volatile.Read(ref _inUse) > 0) return;
            if (Environment.TickCount64 - Volatile.Read(ref _lastUsed) < StopWhenIdleFor.TotalMilliseconds) return;
            Console.Error.WriteLine($"[hbsearch] stopped: not used for {StopWhenIdleFor.TotalMinutes:0.#} minutes");
            StopOwnLocked();
        }
        finally { Gate.Release(); }
    }
    /// <summary>The exe last asked whether it has --listen, by path and time of change.</summary>
    private static (string Exe, DateTime Changed, bool Listens) _asked;

    /// <summary>The installed service's hbsearch.exe ("" = not installed): the WinSW wrapper's folder, runtime\hbsearch.exe.</summary>
    public static string InstalledExePath()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + ServiceName);
            string? image = key?.GetValue("ImagePath") as string;
            if (string.IsNullOrWhiteSpace(image)) return "";
            image = Environment.ExpandEnvironmentVariables(image.Trim());
            // "C:\...\HebrewBooksSearchService.exe" [args]
            string wrapper = image.StartsWith('"') ? image[1..Math.Max(1, image.IndexOf('"', 1))] : image.Split(' ')[0];
            string? dir = Path.GetDirectoryName(wrapper);
            if (dir == null) return "";
            string exe = Path.Combine(dir, "runtime", "hbsearch.exe");
            return File.Exists(exe) ? exe : "";
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"[hbsearch] reading the installed service failed: {e}");
            return "";
        }
    }

    /// <summary>The address of an hbsearch that answers for <paramref name="config"/>, starting our own copy when needed.</summary>
    public static async Task<(string BaseUrl, bool Installed)> EnsureAsync(HebrewBooksDtSearchConfig config, CancellationToken ct)
    {
        string installed = InstalledExePath();
        string exe = string.IsNullOrWhiteSpace(config.ExePath) ? installed : config.ExePath.Trim();
        string root = config.DataRoot?.Trim() ?? "";
        bool sameAsInstalled = installed.Length > 0 && exe.Length > 0 && string.Equals(Path.GetFullPath(exe), Path.GetFullPath(installed), StringComparison.OrdinalIgnoreCase);
        // the installed service serves the library its installer chose: used when the user asked for nothing else
        if ((exe.Length == 0 || sameAsInstalled) && root.Length == 0 && await HealthAsync(Url(InstalledPort), ct) != null)
            return (Url(InstalledPort), true);
        if (exe.Length == 0) throw new InvalidOperationException("hbsearch.exe was not found: choose it.");
        if (!File.Exists(exe)) throw new FileNotFoundException("hbsearch.exe is not there: " + exe, exe);
        await Gate.WaitAsync(ct);
        try
        {
            if (_own is { HasExited: false } && string.Equals(_ownExe, exe, StringComparison.OrdinalIgnoreCase)
                && string.Equals(_ownRoot, root, StringComparison.OrdinalIgnoreCase))
                return (Url(_ownPort), false);
            StopOwnLocked();
            // without its library hbsearch finds nothing (3.0.114 ends at once), and the page asks again every few seconds: not started for that
            if (ResolveDataRoot(config, false).Length == 0) throw new HebrewBooksDtSearchNoLibraryException();
            bool listens = await HasListenAsync(exe, ct);
            int port = listens ? FreePort() : ReservedPort;
            if (!listens) CheckReservedPort();
            var arguments = new List<string> { "--serve", "--port", port.ToString(System.Globalization.CultureInfo.InvariantCulture) };
            if (listens) arguments.AddRange(["--listen", "127.0.0.1"]);
            if (root.Length > 0) arguments.AddRange(["--data-root", root]);
            var started = Start(exe, arguments);
            var process = started.Process;
            AssignToJob(process);
            PipeLog(started);
            _own = process; _ownExe = exe; _ownRoot = root; _ownPort = port;
            _idleCheck = new Timer(_ => StopIfIdle(), null, IdleCheckEvery, IdleCheckEvery);
            Console.Error.WriteLine($"[hbsearch] started {exe} on port {port}" + (root.Length > 0 ? $" for {root}" : ""));
            var until = DateTime.UtcNow + StartTimeout;
            while (DateTime.UtcNow < until)
            {
                // the port is free (checked above), so what hbsearch could not have is the permission for it
                if (process.HasExited && !listens && process.ExitCode == CannotListenExitCode) throw new HebrewBooksDtSearchPortException();
                if (process.HasExited)
                    throw new InvalidOperationException($"hbsearch.exe exited at start (code {process.ExitCode}; logs\\hbsearch.log has its words)");
                if (await HealthAsync(Url(port), ct) != null) return (Url(port), false);
                await Task.Delay(250, ct);
            }
            throw new TimeoutException("hbsearch.exe did not answer within " + StartTimeout.TotalSeconds + " s");
        }
        finally { Gate.Release(); }
    }

    /// <summary>Stops our own copy (the installed service is never touched).</summary>
    public static async Task StopOwnAsync()
    {
        await Gate.WaitAsync();
        try { StopOwnLocked(); } finally { Gate.Release(); }
    }

    /// <summary>The state for the index tab: never throws (errors land in <see cref="HebrewBooksDtSearchStatus.Error"/>).</summary>
    public static async Task<HebrewBooksDtSearchStatus> StatusAsync(HebrewBooksDtSearchConfig config, bool start, CancellationToken ct)
    {
        using var use = Use();
        string installed = InstalledExePath();
        var status = new HebrewBooksDtSearchStatus
        {
            InstalledExePath = installed,
            ExePath = string.IsNullOrWhiteSpace(config.ExePath) ? installed : config.ExePath.Trim(),
        };
        try
        {
            string baseUrl;
            if (start) (baseUrl, status.UsesInstalledService) = await EnsureAsync(config, ct);
            else if (_own is { HasExited: false }) baseUrl = Url(_ownPort);
            else if (string.IsNullOrWhiteSpace(config.DataRoot) && await HealthAsync(Url(InstalledPort), ct) != null) { baseUrl = Url(InstalledPort); status.UsesInstalledService = true; }
            else return status;
            using var health = await HealthAsync(baseUrl, ct);
            if (health == null) return status;
            var h = health.RootElement;
            status.Running = true;
            // HebrewBooks' own hbsearch (plugin v0.6.0) answers only {"ok":true,"service":"hbsearch"}: no "searchable" = it can be asked
            status.Searchable = h.TryGetProperty("searchable", out var s) ? s.ValueKind == JsonValueKind.True : h.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True;
            status.WarmingUp = status.Searchable && h.TryGetProperty("ready", out var r) && r.ValueKind == JsonValueKind.False;
            if (h.TryGetProperty("reason", out var reason) && reason.ValueKind == JsonValueKind.String) status.Reason = reason.GetString() ?? "";
            status.DataRoot = ResolveDataRoot(config, status.UsesInstalledService);
            if (status.DataRoot.Length == 0 && !status.UsesInstalledService)
            {
                // its drive was taken out: our copy does not wait for it
                await StopOwnAsync();
                status.Running = status.Searchable = status.WarmingUp = false;
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (HebrewBooksDtSearchPortException) { status.NeedsPortPermission = true; }
        catch (HebrewBooksDtSearchNoLibraryException) { }   // not searchable, no library: the page asks for the drive
        catch (Exception e)
        {
            Console.Error.WriteLine($"[hbsearch] status failed: {e}");
            status.Error = e.Message;
        }
        return status;
    }

    /// <summary>
    /// The library the hits' PDFs are read from (hbsearch's /health names no paths): the user's choice; else, for the installed
    /// service, the folder its installer recorded; else hbsearch's own saved choice (its settings.json) or the drive scan it does
    /// itself (&lt;drive&gt;\HebrewBooks\App\Katalog.db). "" = not found.
    /// </summary>
    public static string ResolveDataRoot(HebrewBooksDtSearchConfig config, bool installedService)
    {
        if (!string.IsNullOrWhiteSpace(config.DataRoot)) return IsLibrary(config.DataRoot.Trim()) ? config.DataRoot.Trim() : "";
        if (installedService)
        {
            try
            {
                using var key = Registry.LocalMachine.OpenSubKey(InstallerDataRootKey);
                if (key?.GetValue("DataRoot") is string fromInstaller && IsLibrary(fromInstaller)) return fromInstaller;
            }
            catch (Exception e) { Console.Error.WriteLine($"[hbsearch] reading the installer's library folder failed: {e}"); }
        }
        try
        {
            // hbsearch's own settings (another app's file, read only): Paths.LastDataRootPath
            string settings = Path.Combine(Settings.UserProfile.RoamingAppData, "HebrewBooks", "settings.json");
            if (File.Exists(settings))
            {
                using var doc = JsonDocument.Parse(File.ReadAllBytes(settings));
                if (doc.RootElement.TryGetProperty("Paths", out var paths) && paths.TryGetProperty("LastDataRootPath", out var last)
                    && last.ValueKind == JsonValueKind.String && IsLibrary(last.GetString() ?? ""))
                    return last.GetString()!;
            }
        }
        catch (Exception e) { Console.Error.WriteLine($"[hbsearch] reading hbsearch's settings failed: {e}"); }
        foreach (var drive in DriveInfo.GetDrives())
        {
            try
            {
                if (!drive.IsReady || drive.DriveType is not (DriveType.Fixed or DriveType.Removable or DriveType.Network)) continue;
                string candidate = Path.Combine(drive.RootDirectory.FullName, "HebrewBooks");
                if (IsLibrary(candidate)) return candidate;
            }
            catch (Exception e) { Console.Error.WriteLine($"[hbsearch] scanning {drive.Name} failed: {e.Message}"); }
        }
        return "";
    }

    public static bool IsLibrary(string root) =>
        root.Length > 0 && File.Exists(Path.Combine(root, HebrewBooksDtSearchCatalogDbQueries.CatalogRelativePath));

    internal static string Url(int port) => "http://127.0.0.1:" + port.ToString(System.Globalization.CultureInfo.InvariantCulture) + "/";

    /// <summary>/health when it is hbsearch that answers, else null.</summary>
    internal static async Task<JsonDocument?> HealthAsync(string baseUrl, CancellationToken ct)
    {
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(2));
            using var response = await Http.GetAsync(baseUrl + "health", timeout.Token);
            if (!response.IsSuccessStatusCode) return null;
            var doc = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(timeout.Token));
            if (doc.RootElement.TryGetProperty("service", out var service) && service.GetString() == "hbsearch") return doc;
            doc.Dispose();
            return null;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception) { return null; }   // nothing answers there: not running
    }

    private static void StopOwnLocked()
    {
        var process = _own;
        _own = null;
        _idleCheck?.Dispose();
        _idleCheck = null;
        if (process == null) return;
        try { if (!process.HasExited) { process.Kill(entireProcessTree: true); process.WaitForExit(3000); } }   // its port is free again
        catch (Exception e) { Console.Error.WriteLine($"[hbsearch] stopping our copy failed: {e}"); }
        process.Dispose();
    }

    // ── An hbsearch without --listen ──

    /// <summary>Whether this hbsearch can be told to serve this computer only: its --help names the option.</summary>
    private static async Task<bool> HasListenAsync(string exe, CancellationToken ct)
    {
        var changed = File.GetLastWriteTimeUtc(exe);
        if (_asked.Exe == exe && _asked.Changed == changed) return _asked.Listens;
        var started = Start(exe, ["--help"]);
        using var process = started.Process;
        AssignToJob(process);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(StartTimeout);
        try
        {
            var output = started.Output.ReadToEndAsync(timeout.Token);
            var errors = started.Errors.ReadToEndAsync(timeout.Token);
            string help = await output + await errors;
            await process.WaitForExitAsync(timeout.Token);
            if (!help.Contains("--serve", StringComparison.Ordinal)) throw new InvalidOperationException("this is not an hbsearch that can serve searches: " + exe);
            _asked = (exe, changed, help.Contains("--listen ", StringComparison.Ordinal));
            return _asked.Listens;
        }
        catch (OperationCanceledException)
        {
            try { process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { }   // it has just ended
            ct.ThrowIfCancellationRequested();
            throw new TimeoutException("hbsearch.exe did not answer within " + StartTimeout.TotalSeconds + " s");
        }
    }

    /// <summary>hbsearch's exit code when it could not serve on its port (its Program.cs, TryListen).</summary>
    private const int CannotListenExitCode = 4;

    /// <summary>Asks Windows for the port just as hbsearch will: throws when it is taken, or when this user has no permission for it yet.
    /// The installed service is not the user, so a refusal says nothing there: hbsearch, started as the user, finds out (<see cref="CannotListenExitCode"/>).</summary>
    private static void CheckReservedPort()
    {
        const int accessDenied = 5;
        using var probe = new HttpListener();
        probe.Prefixes.Add(ReservedPrefix);
        try { probe.Start(); }
        catch (HttpListenerException e) when (e.ErrorCode == accessDenied) { if (StartAsUser == null) throw new HebrewBooksDtSearchPortException(); }
        catch (HttpListenerException e) { throw new InvalidOperationException($"Port {ReservedPort}, which this hbsearch needs, is not free: {e.Message}", e); }
    }

    private static readonly string ReservedPrefix = "http://+:" + ReservedPort.ToString(System.Globalization.CultureInfo.InvariantCulture) + "/";

    /// <summary>Reserves the port for this Windows user, once and for good; Windows asks for an administrator's consent. False = declined.</summary>
    public static async Task<bool> AllowPortAsync(CancellationToken ct)
    {
        const int cancelledByUser = 1223;
        using var user = System.Security.Principal.WindowsIdentity.GetCurrent();
        var start = new ProcessStartInfo
        {
            FileName = Path.Combine(Environment.SystemDirectory, "netsh.exe"),
            Arguments = $"http add urlacl url={ReservedPrefix} sddl=D:(A;;GX;;;{user.User!.Value})",
            UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden,
        };
        try
        {
            using var process = Process.Start(start) ?? throw new InvalidOperationException("netsh did not start");
            await process.WaitForExitAsync(ct);
            if (process.ExitCode != 0) throw new InvalidOperationException($"Windows did not reserve port {ReservedPort} (netsh exit code {process.ExitCode})");
            return true;
        }
        catch (System.ComponentModel.Win32Exception e) when (e.NativeErrorCode == cancelledByUser) { return false; }
    }

    private static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private static void PipeLog(HebrewBooksDtSearchProcess started)
    {
        string log = AppFileLocator.ResolveWritablePath(Path.Combine("logs", "hbsearch.log"));
        Directory.CreateDirectory(Path.GetDirectoryName(log)!);
        var writer = new StreamWriter(new FileStream(log, FileMode.Create, FileAccess.Write, FileShare.ReadWrite)) { AutoFlush = true };
        var sync = new object();
        int open = 2;   // the two streams: the file closes when both have ended
        void Write(string? line)
        {
            lock (sync)
            {
                if (open == 0) return;
                if (line != null) { writer.WriteLine(line); return; }
                if (--open == 0) writer.Dispose();
            }
        }
        async Task Copy(TextReader from)
        {
            try { while (await from.ReadLineAsync() is { } line) Write(line); }
            catch (Exception e) when (e is IOException or ObjectDisposedException) { }   // hbsearch was stopped
            finally { Write(null); from.Dispose(); }
        }
        _ = Task.Run(() => Copy(started.Output));
        _ = Task.Run(() => Copy(started.Errors));
    }

    // ── Job object: our copy is killed when this process ends, however it ends ──

    private static void AssignToJob(Process process)
    {
        if (_job == IntPtr.Zero)
        {
            IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
            if (job == IntPtr.Zero) { Console.Error.WriteLine($"[hbsearch] CreateJobObject failed: {Marshal.GetLastPInvokeError()}"); return; }
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, (uint)Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()))
            {
                Console.Error.WriteLine($"[hbsearch] SetInformationJobObject failed: {Marshal.GetLastPInvokeError()}");
                CloseHandle(job);
                return;
            }
            _job = job;   // held for the process's life: its close (our exit) kills the job's processes
        }
        if (!AssignProcessToJobObject(_job, process.Handle))
            Console.Error.WriteLine($"[hbsearch] AssignProcessToJobObject failed: {Marshal.GetLastPInvokeError()}");
    }

    private const uint JobObjectLimitKillOnJobClose = 0x2000;
    private const int JobObjectExtendedLimitInformation = 9;

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObjectW(IntPtr attributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);
}
