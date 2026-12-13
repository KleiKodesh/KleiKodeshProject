namespace KitveiHakodeshService.LocalFiles;

/// <summary>
/// Builds the local file index shortly after the service starts when there is none yet (first
/// install, a format change), so the first file search does not wait on a full crawl.
/// <para>An index already on disk is NOT opened here (user 2026-12-08): the idle trimmer closes
/// it again seconds after use, so opening it unasked only cost RAM (~70 MB while catching up)
/// and kept the service busy. The first file search opens it and applies the file changes made
/// meanwhile from the saved USN cursors.</para>
/// <para>Delayed half a minute: the FTS and catalog starters, and the app's own first
/// requests, get the disk and CPU first; the file crawl is the least urgent of the three.</para>
/// </summary>
public sealed class LocalFileIndexingStarter(LocalFileIndexService localFiles) : BackgroundService
{
    private static readonly TimeSpan StartDelay = TimeSpan.FromSeconds(30);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // the per-volume indexes of user-space folders on removable drives: open the connected ones, watch volumes come and go
        try { localFiles.Coordinator.Volumes.Start(); }
        catch (Exception exception) { global::KitveiHakodesh.Core.Common.HandledErrorLog.Report("Volume file indexes: start failed", exception); }
        try { await Task.Delay(StartDelay, stoppingToken); }
        catch (OperationCanceledException) { return; }
        if (localFiles.IsBuiltOnDisk) return;
        // Fire-and-forget inside the coordinator; a failed build is logged and the next
        // search retries it, exactly as before.
        localFiles.Warmup();
    }
}
