using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshService.Diagnostics;

/// <summary>
/// logs\service.log in the app root: the service's own side of "the service can't be reached".
/// How it ran (Windows service / console copy, pid, user, session, owner pid, pipe), every
/// ILogger warning and error, the Information lines of the start / stop categories, why it stopped - the call stack of whoever asked it to stop
/// - its exit code, and crashes (unhandled and unobserved exceptions). The host writes its side to
/// logs\service-launch.log. The installed service (SYSTEM) and console copies append to the same
/// file: opened per line with shared access, each line carries the pid. Cut when past 4 MB.
/// Never throws: a log must not take down the service it explains.
/// </summary>
public static class ServiceFileLog
{
    private const long MaxBytes = 4L * 1024 * 1024;
    private static readonly object Gate = new();
    private static readonly int Pid = Environment.ProcessId;
    private static string? _path;

    private static string LogPath
    {
        get
        {
            if (_path is not null) return _path;
            try
            {
                string dir = Path.Combine(AppFileLocator.AppRoot, "logs");
                Directory.CreateDirectory(dir);
                _path = Path.Combine(dir, "service.log");
            }
            catch { _path = ""; }
            return _path;
        }
    }

    public static void Log(string message)
    {
        try
        {
            string p = LogPath;
            if (p.Length == 0) return;
            byte[] bytes = Encoding.UTF8.GetBytes(
                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "  [pid " + Pid + "] " + message + Environment.NewLine);
            lock (Gate)
            {
                for (int attempt = 0; attempt < 5; attempt++)
                {
                    try
                    {
                        using var fs = new FileStream(p, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
                        fs.Write(bytes, 0, bytes.Length);
                        return;
                    }
                    catch (IOException) { Thread.Sleep(5); }
                }
            }
        }
        catch { /* see the class remarks */ }
    }

    /// <summary>First thing in Main: the banner, and hooks for crashes and process exit.</summary>
    public static void Begin(string[] args, string mode)
    {
        try { string p = LogPath; if (p.Length > 0 && File.Exists(p) && new FileInfo(p).Length > MaxBytes) File.Delete(p); }
        catch { }

        string session;
        try { session = Process.GetCurrentProcess().SessionId.ToString(); } catch { session = "?"; }
        Log("==== service start (" + mode + ") exe " + Environment.ProcessPath + " args [" + string.Join(" ", args) + "]" +
            " user " + Environment.UserDomainName + "\\" + Environment.UserName + " session " + session +
            " owner pid " + (Environment.GetEnvironmentVariable("KHS_OWNER_PID") ?? "-") +
            " pipe " + (Environment.GetEnvironmentVariable("KHS_PIPE_NAME") ?? "(default)") +
            " app root " + SafeAppRoot() + " os " + Environment.OSVersion.Version);

        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
            Log("CRASH unhandled exception (terminating=" + e.IsTerminating + "): " + e.ExceptionObject);
        TaskScheduler.UnobservedTaskException += (_, e) =>
            Log("unobserved task exception: " + e.Exception);
        AppDomain.CurrentDomain.ProcessExit += (_, _) =>
            Log("==== process exit, code " + Environment.ExitCode);
    }

    /// <summary>
    /// Logs who stopped a host: StopApplication runs ApplicationStopping's callbacks on the
    /// caller's thread, so the stack names the component that decided to stop (owner gone, idle,
    /// database change, unbound wait...). Also logs Started / Stopped.
    /// </summary>
    public static void WatchLifetime(IHost host, string name)
    {
        try
        {
            var lifetime = host.Services.GetRequiredService<IHostApplicationLifetime>();
            lifetime.ApplicationStarted.Register(() => Log(name + " started"));
            lifetime.ApplicationStopping.Register(() =>
                Log(name + " STOPPING, requested from:" + Environment.NewLine + new StackTrace(1, false)));
            lifetime.ApplicationStopped.Register(() => Log(name + " stopped"));
        }
        catch (Exception ex) { Log("WatchLifetime(" + name + ") failed: " + ex); }
    }

    private static string SafeAppRoot()
    {
        try { return AppFileLocator.AppRoot; } catch (Exception ex) { return "?" + ex.Message; }
    }
}

/// <summary>ILogger lines (see IsEnabled) into <see cref="ServiceFileLog"/>.</summary>
public sealed class ServiceFileLoggerProvider : ILoggerProvider
{
    public ILogger CreateLogger(string categoryName) => new ServiceLogger(categoryName);
    public void Dispose() { }

    private sealed class ServiceLogger(string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        // Warnings and up from everything; Information only from the categories that explain
        // starting and stopping - per-request Information lines would cost a file append each.
        public bool IsEnabled(LogLevel logLevel) =>
            logLevel >= LogLevel.Warning
            || (logLevel == LogLevel.Information && IsLifecycleCategory(category));

        private static bool IsLifecycleCategory(string c) =>
            c.StartsWith("Microsoft.Hosting.Lifetime", StringComparison.Ordinal)
            || c.StartsWith("KitveiHakodeshService.Hosting.", StringComparison.Ordinal)
            || c == "KitveiHakodeshService.Http.OwnerRegistry"
            || c == "KitveiHakodeshService.Http.OwnerWatcher"
            || c == "KitveiHakodeshService.Ipc.PipeServer";

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (!IsEnabled(logLevel)) return;
            string text = logLevel.ToString().ToUpperInvariant() + " " + category + ": " + formatter(state, exception);
            if (exception is not null) text += Environment.NewLine + exception;
            ServiceFileLog.Log(text);
        }
    }
}
