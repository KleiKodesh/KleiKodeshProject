using KitveiHakodesh.Core.Settings;
using KitveiHakodeshService.Hosting;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshService.KitveiHakodesh;

/// <summary>
/// Self-update, owned by the service (the hosts no longer check or download anything).
///
/// Once a week: ask GitHub for the latest release; when it is newer than the installed
/// version, download its installer (or reuse it when that exact file is already here). It is
/// NOT launched here: the app asks the service whether an update is ready (getUpdateStatus),
/// asks the user, and on "install now" the service starts the installer as the logged-on user
/// on their desktop (installUpdate). The installer then asks to close Word and the app.
///
/// Only the INSTALLED exe does this: the Windows service, or the console copy the app starts
/// from the install folder when the service is not registered (no admin needed). A dev build
/// or an unzipped copy never updates: the installer installs into the user's profile and
/// registers the Word add-in, which a copy someone merely unzipped must never trigger.
///
/// The service is demand-start and may not run for days, so "weekly" is a stamp on disk,
/// not a timer: every start (and every few hours while running) compares it with now.
/// Besides that, every app registration (registerOwner) checks at once.
/// </summary>
internal sealed class UpdaterService(
    Updater updater, KitveiHakodeshService.Biographies.BiographiesService biographies, ILogger<UpdaterService> logger) : BackgroundService
{
    private static readonly TimeSpan CheckInterval = TimeSpan.FromDays(7);
    private static readonly TimeSpan WakeInterval = TimeSpan.FromHours(6);
    /// <summary>Lets the service settle (index builds, first requests) before any network work.</summary>
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(2);

    private static string StampPath => Path.Combine(Updater.DownloadFolder, "last-check.txt");

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!WindowsServiceMode.IsInstalledCopy) return;

        try { await Task.Delay(StartupDelay, stoppingToken); }
        catch (OperationCanceledException) { return; }

        // A registration during the startup delay stays pending and runs the first pass.
        bool requested = updater.CheckRequested.Wait(0);
        while (!stoppingToken.IsCancellationRequested)
        {
            if (requested || IsDue()) await RunPassAsync(stoppingToken);
            try { requested = await updater.CheckRequested.WaitAsync(WakeInterval, stoppingToken); }
            catch (OperationCanceledException) { return; }
        }
    }

    private async Task RunPassAsync(CancellationToken ct)
    {
        bool appChecked = await CheckAppAsync(ct);
        bool dataChecked = await CheckBiographiesAsync(ct);
        // Stamped only once every part that ran succeeded; a failed one retries at the next wake.
        if (appChecked && dataChecked) WriteStamp();
    }

    /// <summary>
    /// The biographies data (Biographies.db) between app releases, under the library-updates
    /// switch (data, like the downloaded library). True when done or switched off.
    /// </summary>
    private async Task<bool> CheckBiographiesAsync(CancellationToken ct)
    {
        if (AppSettingsRegistry.GetTurnOffLibraryUpdates()) return true;
        try
        {
            await biographies.UpdateAsync(ct);
            return true;
        }
        catch (OperationCanceledException) { return false; }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Biographies update failed");
            return false;
        }
    }

    /// <summary>The app's own update. False when it ran and failed (offline, GitHub down).</summary>
    private async Task<bool> CheckAppAsync(CancellationToken ct)
    {
        // The shared "turn off automatic updates" switch (the Word add-in and the settings page
        // write the same value). Not stamped: turning it back on checks at the next wake.
        if (AppSettingsRegistry.GetTurnOffUpdates())
        {
            logger.LogInformation("Update check skipped: automatic updates are turned off");
            return false;
        }

        try
        {
            // Download only. Installing is the user's decision: the app asks the service whether
            // an update is ready (getUpdateStatus), asks the user, and only then installUpdate
            // launches the installer.
            string? installer = await updater.FindOrDownloadNewerInstallerAsync(ct);
            if (installer is not null)
                logger.LogInformation("Update ready to install: {Installer}", installer);
            return true;
        }
        catch (OperationCanceledException) { return false; }
        catch (Exception ex)
        {
            // Offline, GitHub down, a partial download: not stamped, so the next wake retries.
            logger.LogWarning(ex, "Update check failed");
            return false;
        }
    }

    private static bool IsDue()
    {
        try
        {
            if (!File.Exists(StampPath)) return true;
            string text = File.ReadAllText(StampPath).Trim();
            return !DateTime.TryParse(text, null, System.Globalization.DateTimeStyles.RoundtripKind, out DateTime last)
                || DateTime.UtcNow - last >= CheckInterval;
        }
        catch { return true; }
    }

    private static void WriteStamp()
    {
        try
        {
            Directory.CreateDirectory(Updater.DownloadFolder);
            File.WriteAllText(StampPath, DateTime.UtcNow.ToString("o"));
        }
        catch { /* a missing stamp only means checking again sooner */ }
    }
}
