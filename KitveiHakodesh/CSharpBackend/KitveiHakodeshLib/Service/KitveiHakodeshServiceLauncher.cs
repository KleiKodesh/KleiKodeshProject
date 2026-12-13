using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Settings;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib.Service
{
    /// <summary>
    /// Brings the KitveiHakodesh service up when no instance is listening on the pipe - and,
    /// for the installed product, installs or repairs it when that is what stands in the way.
    ///
    /// The service is a hard dependency of every hosted process. The installed version always
    /// wins: no console copy may serve while the product's service is registered. In order:
    ///   1. Registered with Windows (KitveiHakodeshSvc) and not running: start it (no prompt -
    ///      starting is granted to every user), even when a console copy is listening - the
    ///      service ends that copy as it comes up. Running or coming up: wait for its pipe.
    ///   2. Not registered, listening already (a console copy, dev): nothing to do.
    ///   3. Not started, and the product's service exe is installed
    ///      (%LocalAppData%\KleiKodesh\KitveiHakodeshService): install / repair it - its
    ///      <c>--install</c> run elevated (one UAC prompt) re-registers it, enabled - then start
    ///      it. Not asked, declined or failed: run that exe as a console copy for this user
    ///      meanwhile; the service ends that copy once it starts.
    ///   4. Registered but nothing installed to repair it from: fail with the reason.
    ///   5. Neither (a dev checkout, a portable copy): spawn the exe as a console process tied to
    ///      this one (KHS_OWNER_PID), exactly as the dev server does. No prompt ever.
    ///
    /// The UAC prompt is raised unasked ONCE per user: the window's warm-up on the first launch
    /// that finds the product installed but unregistered (AppSettingsRegistry
    /// ServiceInstallPromptShown). Data requests only start or spawn (allowElevation false).
    /// After that the user asks: the settings page's "install the service" row
    /// (<see cref="InstallServiceAsync"/>) or the banner's "try again" (host action retryService
    /// -> <see cref="AllowAnotherRepairAttempt"/>). Never two prompts at once: one gate in this
    /// process, a machine-wide mutex across processes.
    /// The failure carries a <see cref="KitveiHakodeshServiceUnavailableReason"/> so the page can
    /// say what is wrong.
    /// </summary>
    public sealed class KitveiHakodeshServiceLauncher
    {
        /// <summary>Points at the service executable explicitly (installer, dev rig).</summary>
        public const string ExecutableEnvironmentVariable = "KHS_SERVICE_EXE";

        /// <summary>The name the installer registers the service under (ServiceRegistration in the service).</summary>
        public const string InstalledServiceName = "KitveiHakodeshSvc";

        private const string ExecutableName = "KitveiHakodeshService.exe";
        private const string InstalledServiceFolder = "KitveiHakodeshService";
        private static readonly TimeSpan StartupTimeout = TimeSpan.FromSeconds(20);

        // Process-wide: several AppViewers (Word task panes) share one service and one prompt.
        private static readonly SemaphoreSlim Gate = new SemaphoreSlim(1, 1);
        private static readonly TimeSpan StartFailureMemory = TimeSpan.FromSeconds(10);
        private static DateTime _lastStartFailureUtc = DateTime.MinValue;
        private static bool _elevationAttempted;
        private static KitveiHakodeshServiceUnavailableReason? _lastElevationFailure;
        // The user pressed the banner's "try again": the next elevation ignores the one-prompt flag.
        private static bool _userAskedForPrompt;

        private readonly string _pipeName;

        public KitveiHakodeshServiceLauncher(string pipeName = null)
        {
            _pipeName = !string.IsNullOrEmpty(pipeName) ? pipeName : KitveiHakodeshServicePipeChannel.ResolvePipeName();
        }

        /// <summary>Lets the next failure ask for elevation again (the user pressed "try again").</summary>
        public static void AllowAnotherRepairAttempt()
        {
            _lastStartFailureUtc = DateTime.MinValue;
            _elevationAttempted = false;
            _lastElevationFailure = null;
            _userAskedForPrompt = true;
        }

        /// <summary>
        /// True when a service instance is listening on the pipe right now - checked WITHOUT
        /// connecting. File.Exists on a pipe path opens the pipe, and the installed service
        /// takes its very first connection as the user it serves; a probe that connects and
        /// leaves must never be that connection. Listing the pipe directory does not connect.
        /// </summary>
        public bool IsListening()
        {
            try
            {
                foreach (string pipe in Directory.EnumerateFiles(@"\\.\pipe\"))
                    if (string.Equals(Path.GetFileName(pipe), _pipeName, StringComparison.OrdinalIgnoreCase))
                        return true;
            }
            catch { /* listing refused - treat as not listening */ }
            return false;
        }

        /// <summary>
        /// Starts the service in the background, first thing in a start, so it is up (~170 ms) long
        /// before the page asks for data; started only after WebView2 is ready, the page's first
        /// requests waited for it. Never elevates: the viewer's own call, after its window exists, is
        /// the one that may show the install prompt, and it returns at once when this start already
        /// succeeded (the launcher serialises both).
        /// </summary>
        public static void StartEarly()
        {
            var launcher = new KitveiHakodeshServiceLauncher();
            Task.Run(async () =>
            {
                try { await launcher.EnsureRunningAsync(CancellationToken.None, allowElevation: false); }
                catch (Exception ex) { ServiceLaunchLog.Log("StartEarly", ex); /* the viewer's own attempt reports it to the page */ }
            });
        }

        /// <summary>
        /// Makes sure a service instance is listening (see the class remarks for the order).
        /// Throws <see cref="KitveiHakodeshServiceUnavailableException"/> with the reason when it
        /// cannot.
        /// </summary>
        public async Task EnsureRunningAsync(CancellationToken cancellationToken, bool allowElevation = true)
        {
            // Listening is enough only when the listener can be the installed service - or there
            // is none to prefer. A console copy serving beside a stopped registration is replaced.
            bool registered = false;
            if (IsListening())
            {
                registered = _pipeName == KitveiHakodeshServicePipeChannel.DefaultPipeName && IsRegistered();
                if (!registered || IsInstalledServiceRunning()) return;
                ServiceLaunchLog.Log("pipe '" + _pipeName + "' listening, but the registered service is not running (" + DescribeRegistration() + "): a console copy serves - starting the service");
            }

            // A start that just failed is not retried by every request queued behind it, each
            // waiting the full startup timeout: they fail fast for a few seconds instead.
            if (DateTime.UtcNow - _lastStartFailureUtc < StartFailureMemory)
                throw Unavailable(KitveiHakodeshServiceUnavailableReason.StartFailed,
                    "The KitveiHakodesh service failed to start a moment ago.");

            await Gate.WaitAsync(cancellationToken).ConfigureAwait(false);
            // Machine-wide too: Word and the standalone app must not both prompt or both spawn.
            // Disposing it releases the mutex on the thread that took it (see ThreadOwnedMutex).
            using (var machineGate = new ThreadOwnedMutex(@"Global\KitveiHakodeshService-launch-" + _pipeName, TimeSpan.FromMinutes(3)))
            {
            try
            {
                if (!await machineGate.Acquired.ConfigureAwait(false))
                    ServiceLaunchLog.Log("machine-wide launch mutex not acquired in 3 min (another process stuck launching) - going ahead");
                // Inside the gates, after the fail-fast check: once per real attempt, not per failed request.
            ServiceLaunchLog.Log("EnsureRunning: pipe '" + _pipeName + "' listening=" + IsListening() + " allowElevation=" + allowElevation +
                " registration: " + DescribeRegistration() + " installedExe=" + (InstalledExecutable() ?? "none") + " foundExe=" + (FindExecutable() ?? "none"));

                // A private pipe name means a spawner asked for an instance of its own.
                if (_pipeName != KitveiHakodeshServicePipeChannel.DefaultPipeName)
                {
                    if (IsListening()) { ServiceLaunchLog.Log("private pipe now listening (another caller started it)"); return; }
                    await SpawnAsync(FindExecutable(), cancellationToken).ConfigureAwait(false);
                    return;
                }

                registered = IsRegistered();
                if (registered)
                {
                    // The installed version first, whatever is listening: SCM status, not the
                    // pipe, says it is up (a console copy's pipe would satisfy a pipe check), then
                    // a pipe. While it ends the copy it replaces (up to ~17 s) that may still be the
                    // copy's pipe: a request caught mid-swap fails once and the page retries it.
                    if (await StartRegisteredAndWaitRunningAsync(cancellationToken).ConfigureAwait(false)
                        && await WaitForPipeAsync(cancellationToken).ConfigureAwait(false)) { ServiceLaunchLog.Log("installed service running, pipe open"); return; }
                    ServiceLaunchLog.Log("installed service not up: " + DescribeRegistration() + " pipe listening=" + IsListening());
                    // Still coming up (a long shutdown of the copy it replaces): never "repair" a
                    // service that is on its way - that would stop, delete and recreate it.
                    if (IsInstalledServiceRunning())
                    {
                        if (await WaitForPipeAsync(cancellationToken).ConfigureAwait(false)) { ServiceLaunchLog.Log("installed service pipe opened late"); return; }
                        throw Unavailable(KitveiHakodeshServiceUnavailableReason.StartFailed,
                            "The KitveiHakodesh service is running but did not open its pipe in time.");
                    }
                }
                // Another caller (here or in another process) may have brought a copy up meanwhile.
                else if (IsListening()) { ServiceLaunchLog.Log("pipe now listening (another caller started a copy)"); return; }

                string installedExe = InstalledExecutable();
                if (installedExe != null)
                {
                    // Registered but will not start (disabled, a broken or moved registration),
                    // or never registered: install / repair it from the installed exe, then start
                    // it. Unasked only once per user (the first launch); afterwards only when the
                    // user asks - the banner button or the settings row. A data request never.
                    if (allowElevation && (_userAskedForPrompt || !AppSettingsRegistry.GetServiceInstallPromptShown()))
                    {
                        // Marked BEFORE the prompt: a crash or kill mid-prompt must not ask forever.
                        AppSettingsRegistry.SetServiceInstallPromptShown();
                        ServiceLaunchLog.Log("asking for elevation to install / repair the service from " + installedExe);
                        try
                        {
                            await RunElevatedInstallAsync(installedExe, cancellationToken).ConfigureAwait(false);
                            if (await StartRegisteredAndWaitRunningAsync(cancellationToken).ConfigureAwait(false)
                                && await WaitForPipeAsync(cancellationToken).ConfigureAwait(false)) { ServiceLaunchLog.Log("repaired service running, pipe open"); return; }
                            ServiceLaunchLog.Log("after repair the service is still not up: " + DescribeRegistration());
                        }
                        catch (KitveiHakodeshServiceUnavailableException ex) { ServiceLaunchLog.Log("install / repair", ex); /* declined or failed: fall back below */ }
                    }
                    else
                        ServiceLaunchLog.Log("no elevation now (allowElevation=" + allowElevation + ", prompt already shown=" + AppSettingsRegistry.GetServiceInstallPromptShown() + "): running a console copy");

                    // No service: a console copy of the installed exe serves this user meanwhile,
                    // so the app keeps working. Its file index walks the folders instead of reading
                    // the MFT, and with no USN journal access it rebuilds in full at each start;
                    // automatic updates run only in the service. Once the service runs it ends
                    // that copy and takes over.
                    if (IsListening()) { ServiceLaunchLog.Log("pipe now listening (another caller started a copy)"); return; }
                    await SpawnAsync(installedExe, cancellationToken).ConfigureAwait(false);
                    return;
                }

                // Registered, but no service exe anywhere: it was deleted - say so, not "won't start".
                if (registered && FindExecutable() == null)
                    throw Unavailable(KitveiHakodeshServiceUnavailableReason.NotInstalled,
                        "The KitveiHakodesh service exe is missing from this computer (probably deleted).");
                if (registered)
                    throw Unavailable(KitveiHakodeshServiceUnavailableReason.StartFailed,
                        "The KitveiHakodesh service is registered but will not start.");

                // A dev checkout or a portable copy: no Windows service, a console instance.
                string executable = FindExecutable();
                if (executable == null)
                    throw Unavailable(KitveiHakodeshServiceUnavailableReason.NotInstalled,
                        "The KitveiHakodesh service is not installed and " + ExecutableName + " was not found.");
                if (IsListening()) { ServiceLaunchLog.Log("pipe now listening (another caller started a copy)"); return; }
                await SpawnAsync(executable, cancellationToken).ConfigureAwait(false);
            }
            // Every failed start is remembered, so queued data requests fail fast instead of each
            // waiting out the start timeout. The banner's repair button clears it
            // (AllowAnotherRepairAttempt), so it never blocks the repair.
            catch (KitveiHakodeshServiceUnavailableException ex) when (ex.Reason == KitveiHakodeshServiceUnavailableReason.StartFailed)
            {
                _lastStartFailureUtc = DateTime.UtcNow;
                throw;
            }
            finally
            {
                // The banner's "try again" grants one prompt; it must not outlive this attempt
                // (a later unasked warm-up in this process would otherwise prompt again).
                _userAskedForPrompt = false;
                Gate.Release();
            }
            }
        }

        // ── Installed Windows service ─────────────────────────────────────────────

        /// <summary>
        /// The product is installed but its Windows service is not the one serving right now
        /// (never registered, the prompt declined, disabled...): a console copy serves instead,
        /// without the file index. The settings page shows an "install the service" row then.
        /// </summary>
        public static bool CanInstallService() =>
#if DEBUG
            false; // a Debug build runs its own copy on a private pipe, never the installed one
#else
            InstalledExecutable() != null && !IsInstalledServiceRunning();
#endif

        /// <summary>
        /// The settings page's "install the service": one UAC prompt, re-register from the
        /// installed exe, start it. The service ends the console copy as it comes up. Throws
        /// with the reason when declined or failed.
        /// </summary>
        public async Task InstallServiceAsync(CancellationToken cancellationToken)
        {
            string installedExe = InstalledExecutable();
            if (installedExe == null)
                throw Unavailable(KitveiHakodeshServiceUnavailableReason.NotInstalled,
                    "The product is not installed on this machine.");

            AllowAnotherRepairAttempt();
            await Gate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await RunElevatedInstallAsync(installedExe, cancellationToken).ConfigureAwait(false);
                // SCM status, not the pipe: a pipe check is satisfied by ANY listener, and here
                // the console copy is one. Start the service and wait for the SCM to say so.
                if (!await StartRegisteredAndWaitRunningAsync(cancellationToken).ConfigureAwait(false))
                    throw Unavailable(KitveiHakodeshServiceUnavailableReason.StartFailed,
                        "The KitveiHakodesh service was installed but will not start.");
            }
            finally { Gate.Release(); }
        }

        /// <summary>
        /// Starts the registered service and waits for the SCM to report it Running. The status
        /// is re-read while waiting, and a service that becomes Stopped meanwhile is started:
        /// right after it stops itself (last owner gone, database-path change) Windows reports
        /// StopPending for a moment, and a single read would wait out the whole timeout and
        /// then "repair" a perfectly good registration. False only when Windows refuses the
        /// start, or it never reaches Running in time.
        /// </summary>
        private static async Task<bool> StartRegisteredAndWaitRunningAsync(CancellationToken cancellationToken)
        {
            DateTime deadline = DateTime.UtcNow + StartupTimeout;
            DateTime began = DateTime.UtcNow;
            ServiceControllerStatus? last = null;
            int starts = 0;
            try
            {
                using (var controller = new ServiceController(InstalledServiceName))
                {
                    while (DateTime.UtcNow < deadline)
                    {
                        controller.Refresh();
                        ServiceControllerStatus status = controller.Status;
                        if (status != last)
                        {
                            ServiceLaunchLog.Log("SCM status " + status + " after " + (int)(DateTime.UtcNow - began).TotalMilliseconds + " ms");
                            last = status;
                        }
                        if (status == ServiceControllerStatus.Running) return true;
                        if (status == ServiceControllerStatus.Stopped)
                        {
                            // Stopped again after a start: it came up and exited (crashed, or stopped itself) - service.log says why.
                            if (starts > 0) ServiceLaunchLog.Log("service stopped again after start #" + starts + " - " + LastExitDescription() + " (see logs\\service.log)");
                            starts++;
                            controller.Start();
                        }
                        await Task.Delay(150, cancellationToken).ConfigureAwait(false);
                    }
                    ServiceLaunchLog.Log("service did not reach Running in " + StartupTimeout.TotalSeconds + " s (last status " + last + ", " + starts + " start(s)) - " + LastExitDescription());
                }
            }
            catch (Exception ex) when (ex is InvalidOperationException || ex is Win32Exception)
            {
                // InvalidOperationException wraps the Win32 reason (disabled 1058, access denied 5, exe missing 2, logon 1069...).
                ServiceLaunchLog.Log("starting the registered service (status " + last + ", " + DescribeRegistration() + ")", ex);
            }
            return false;
        }

        private static bool IsInstalledServiceRunning()
        {
            try
            {
                using (var controller = new ServiceController(InstalledServiceName))
                    return controller.Status == ServiceControllerStatus.Running
                        || controller.Status == ServiceControllerStatus.StartPending;
            }
            catch { return false; } // not registered, or the SCM refused the query
        }

        /// <summary>True when the product's Windows service (KitveiHakodeshSvc) is registered, i.e. this is an installed copy.</summary>
        public static bool IsRegistered()
        {
            try
            {
                using (var controller = new ServiceController(InstalledServiceName))
                {
                    _ = controller.Status; // throws when not registered
                    return true;
                }
            }
            catch (InvalidOperationException) { return false; }
        }

        /// <summary>For the log: the registration as the SCM reports it (status, start type, exe path).</summary>
        private static string DescribeRegistration()
        {
            try
            {
                using (var controller = new ServiceController(InstalledServiceName))
                {
                    string status = controller.Status.ToString();
                    string startType;
                    try { startType = controller.StartType.ToString(); } catch (Exception ex) { startType = "?" + ex.Message; }
                    string image = "?";
                    try
                    {
                        using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + InstalledServiceName))
                        {
                            string path = key?.GetValue("ImagePath") as string;
                            if (path != null)
                            {
                                string t = path.Trim();
                                string exe;
                                if (t.StartsWith("\""))
                                {
                                    int q = t.IndexOf('"', 1);
                                    exe = q > 0 ? t.Substring(1, q - 1) : t.Trim('"');
                                }
                                else
                                {
                                    int e = t.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
                                    exe = e > 0 ? t.Substring(0, e + 4) : t;
                                }
                                image = path + (File.Exists(exe) ? "" : " [EXE MISSING]");
                            }
                        }
                    }
                    catch (Exception ex) { image = "?" + ex.Message; }
                    return "registered, status " + status + ", start " + startType + ", image " + image;
                }
            }
            catch (InvalidOperationException) { return "not registered"; }
            catch (Exception ex) { return "SCM query failed: " + ex.Message; }
        }

        /// <summary>For the log: the service's last exit code as the SCM keeps it (sc query's WIN32_EXIT_CODE / SERVICE_EXIT_CODE).</summary>
        private static string LastExitDescription()
        {
            try
            {
                var psi = new ProcessStartInfo("sc.exe", "query " + InstalledServiceName)
                {
                    UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
                };
                using (Process p = Process.Start(psi))
                {
                    Task<string> read = p.StandardOutput.ReadToEndAsync();
                    if (!read.Wait(3000)) { try { p.Kill(); } catch { } return "sc query timed out"; }
                    string output = read.Result;
                    var parts = new System.Collections.Generic.List<string>();
                    foreach (string line in output.Split('\n'))
                    {
                        string t = line.Trim();
                        if (t.StartsWith("WIN32_EXIT_CODE") || t.StartsWith("SERVICE_EXIT_CODE") || t.StartsWith("STATE"))
                            parts.Add(System.Text.RegularExpressions.Regex.Replace(t, @"\s+", " "));
                    }
                    return parts.Count > 0 ? string.Join("; ", parts) : "sc query gave nothing";
                }
            }
            catch (Exception ex) { return "sc query failed: " + ex.Message; }
        }

        /// <summary>
        /// Runs <c>KitveiHakodeshService.exe --install</c> elevated: registers (or re-registers)
        /// the service. One UAC prompt, at most once per process until the user asks to retry.
        /// </summary>
        private static async Task RunElevatedInstallAsync(string installedExe, CancellationToken cancellationToken)
        {
            if (_elevationAttempted)
                throw Unavailable(_lastElevationFailure ?? KitveiHakodeshServiceUnavailableReason.StartFailed,
                    "The KitveiHakodesh service could not be installed or repaired in this session.");
            _elevationAttempted = true;
            _userAskedForPrompt = false;

            var startInfo = new ProcessStartInfo(installedExe, "--install")
            {
                Verb = "runas",
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Hidden,
                WorkingDirectory = Path.GetDirectoryName(installedExe),
                // .NET Framework passes an owner window to ShellExecuteEx only with ErrorDialog
                // set. Without one Windows opens the prompt in the background, as a flashing
                // taskbar button - users saw "nothing happens" on the repair button.
                ErrorDialog = true,
                ErrorDialogParentHandle = Process.GetCurrentProcess().MainWindowHandle,
            };
            try
            {
                int exitCode = await Task.Run(() =>
                {
                    using (Process process = Process.Start(startInfo))
                    {
                        if (process == null) return -1;
                        // Generous: re-registering waits for the old instance to stop (up to 30 s)
                        // and retires DocumentLocatorSvc (up to 30 s more). A timeout is not
                        // treated as failure - the caller still tries to start the service.
                        return process.WaitForExit(120_000) ? process.ExitCode : 0;
                    }
                }, cancellationToken).ConfigureAwait(false);

                ServiceLaunchLog.Log("elevated --install exited with code " + exitCode);
                if (exitCode != 0)
                {
                    _lastElevationFailure = KitveiHakodeshServiceUnavailableReason.InstallFailed;
                    throw Unavailable(KitveiHakodeshServiceUnavailableReason.InstallFailed,
                        "Installing the KitveiHakodesh service failed (exit code " + exitCode + ").");
                }
            }
            catch (Win32Exception ex) when (ex.NativeErrorCode == 1223) // ERROR_CANCELLED: the user said no
            {
                _lastElevationFailure = KitveiHakodeshServiceUnavailableReason.InstallDeclined;
                throw Unavailable(KitveiHakodeshServiceUnavailableReason.InstallDeclined,
                    "Installing the KitveiHakodesh service was declined.");
            }
            catch (Win32Exception ex)
            {
                _lastElevationFailure = KitveiHakodeshServiceUnavailableReason.InstallFailed;
                throw new KitveiHakodeshServiceUnavailableException(KitveiHakodeshServiceUnavailableReason.InstallFailed,
                    "Could not run the KitveiHakodesh service installer.", ex);
            }
        }

        /// <summary>
        /// The service exe of the INSTALLED product, or null when the product is not installed on
        /// this machine. Looked up at the install root, %LocalAppData%\KleiKodesh (the installer's
        /// AddinInstaller.InstallPath), whatever folder THIS host runs from: a host that lives in
        /// a subfolder, a portable copy or a dev build on a machine with the product installed must
        /// still install / repair that service, never run beside it. Only that exe is ever
        /// registered; a portable or dev copy's own exe never asks for admin rights.
        /// </summary>
        public static string InstalledExecutable()
        {
            string candidate = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "KleiKodesh", InstalledServiceFolder, ExecutableName);
            return File.Exists(candidate) ? candidate : null;
        }

        // ── Console instance (dev / portable) ─────────────────────────────────────

        private async Task SpawnAsync(string executable, CancellationToken cancellationToken)
        {
            if (executable == null)
                throw Unavailable(KitveiHakodeshServiceUnavailableReason.NotInstalled,
                    ExecutableName + " was not found. Set " + ExecutableEnvironmentVariable + " or place it beside the application.");

            var startInfo = new ProcessStartInfo(executable)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WorkingDirectory = Path.GetDirectoryName(executable) ?? Environment.CurrentDirectory,
            };
            startInfo.EnvironmentVariables[KitveiHakodeshServicePipeChannel.PipeNameEnvironmentVariable] = _pipeName;
            startInfo.EnvironmentVariables["KHS_OWNER_PID"] = Process.GetCurrentProcess().Id.ToString();
            Process spawned;
            try { spawned = Process.Start(startInfo); }
            catch (Win32Exception ex)
            {
                ServiceLaunchLog.Log("spawning console copy " + executable, ex);
                throw new KitveiHakodeshServiceUnavailableException(
                    KitveiHakodeshServiceUnavailableReason.StartFailed, "Could not start " + executable + ".", ex);
            }
            using (spawned)
            {
                DateTime began = DateTime.UtcNow;
                ServiceLaunchLog.Log("spawned console copy pid " + (spawned?.Id.ToString() ?? "?") + ": " + executable + " pipe '" + _pipeName + "'");
                if (await WaitForPipeAsync(cancellationToken, spawned).ConfigureAwait(false))
                {
                    ServiceLaunchLog.Log("console copy pid " + spawned?.Id + " opened its pipe after " + (int)(DateTime.UtcNow - began).TotalMilliseconds + " ms");
                    return;
                }
                if (spawned != null && spawned.HasExited && spawned.ExitCode != 0)
                    throw Unavailable(KitveiHakodeshServiceUnavailableReason.StartFailed,
                        "The KitveiHakodesh service copy (pid " + spawned.Id + ") exited with code " + spawned.ExitCode +
                        " (0x" + spawned.ExitCode.ToString("X8") + ") after " + (int)(DateTime.UtcNow - began).TotalMilliseconds +
                        " ms without opening pipe '" + _pipeName + "' - see logs\\service.log.");
                throw Unavailable(KitveiHakodeshServiceUnavailableReason.StartFailed,
                    "The KitveiHakodesh service was started (pid " + spawned?.Id + ", still running) but did not open pipe '" + _pipeName + "' in " + StartupTimeout.TotalSeconds + " s.");
            }
        }

        /// <param name="spawned">A copy this host started: the wait ends at once when it exits.</param>
        private async Task<bool> WaitForPipeAsync(CancellationToken cancellationToken, Process spawned = null)
        {
            var deadline = DateTime.UtcNow + StartupTimeout;
            while (DateTime.UtcNow < deadline)
            {
                if (IsListening()) return true;
                // Exit code 0 is a copy that stepped aside on purpose (the installed service runs or
                // was just started, another copy serves): keep waiting for that pipe.
                if (spawned != null && spawned.HasExited && spawned.ExitCode != 0) return IsListening();
                await Task.Delay(100, cancellationToken).ConfigureAwait(false);
            }
            ServiceLaunchLog.Log("pipe '" + _pipeName + "' not listening after " + StartupTimeout.TotalSeconds + " s");
            return false;
        }

        private static KitveiHakodeshServiceUnavailableException Unavailable(
            KitveiHakodeshServiceUnavailableReason reason, string message)
        {
            ServiceLaunchLog.LogCapped("UNAVAILABLE " + reason + ": " + message);
            return new KitveiHakodeshServiceUnavailableException(reason, message);
        }

        /// <summary>
        /// Where a console instance's executable is looked for, in order: the environment
        /// variable; beside the application; in a KitveiHakodeshService folder beside it; and,
        /// for a source checkout, the service project's own build output.
        /// </summary>
        public static string FindExecutable()
        {
            string fromEnvironment = Environment.GetEnvironmentVariable(ExecutableEnvironmentVariable);
            if (!string.IsNullOrEmpty(fromEnvironment) && File.Exists(fromEnvironment)) return fromEnvironment;

            string baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
            foreach (string candidate in new[]
            {
                Path.Combine(baseDirectory, ExecutableName),
                Path.Combine(baseDirectory, InstalledServiceFolder, ExecutableName),
            })
            {
                if (File.Exists(candidate)) return candidate;
            }

            // Source checkout: <...>\CSharpBackend\<SomeApp>\bin\<cfg>\ -> the service's bin.
            var directory = new DirectoryInfo(baseDirectory);
            for (int depth = 0; directory != null && depth < 8; depth++, directory = directory.Parent)
            {
                if (!directory.Name.Equals("CSharpBackend", StringComparison.OrdinalIgnoreCase)) continue;
                foreach (string configuration in new[] { "Debug", "Release" })
                {
                    string candidate = Path.Combine(directory.FullName, "KitveiHakodeshService", "bin",
                        configuration, "net10.0-windows", ExecutableName);
                    if (File.Exists(candidate)) return candidate;
                }
                break;
            }
            return null;
        }

        /// <summary>
        /// A named Mutex taken and released on its own dedicated thread. A Mutex must be released
        /// by the thread that took it, and the launch gate is held across awaits that resume on
        /// another thread ("Object synchronization method was called from an unsynchronized block
        /// of code"). A Mutex, not a Semaphore, so a holder that crashed is seen at once
        /// (AbandonedMutexException) instead of blocking the next caller until the timeout.
        /// </summary>
        private sealed class ThreadOwnedMutex : IDisposable
        {
            private readonly Mutex _mutex;
            private readonly ManualResetEventSlim _release = new ManualResetEventSlim(false);
            private readonly TaskCompletionSource<bool> _acquired =
                new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            private readonly Thread _owner;

            public ThreadOwnedMutex(string name, TimeSpan timeout)
            {
                _mutex = new Mutex(false, name);
                _owner = new Thread(() =>
                {
                    bool held;
                    try { held = _mutex.WaitOne(timeout); }
                    catch (AbandonedMutexException) { held = true; }
                    catch (Exception ex) { _acquired.TrySetException(ex); return; }
                    _acquired.TrySetResult(held);
                    _release.Wait();
                    if (held) _mutex.ReleaseMutex();
                }) { IsBackground = true, Name = "KHS launch gate" };
                _owner.Start();
            }

            /// <summary>True once held; false when the timeout passed (the caller goes ahead anyway).</summary>
            public Task<bool> Acquired => _acquired.Task;

            public void Dispose()
            {
                _release.Set();
                _owner.Join();
                _mutex.Dispose();
                _release.Dispose();
            }
        }
    }
}
