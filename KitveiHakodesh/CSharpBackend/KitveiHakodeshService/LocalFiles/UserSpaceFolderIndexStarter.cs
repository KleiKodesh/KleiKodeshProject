namespace KitveiHakodeshService.LocalFiles;

/// <summary>
/// Opens the user's folder indexes when the service starts and brings each up to date with its folder (Core
/// <see cref="global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes"/>), so no search waits for it. On shutdown the running
/// pass stops (what it committed stays; the next start resumes) and every index is closed.
/// </summary>
public sealed class UserSpaceFolderIndexStarter(global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes indexes) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken)
    {
        indexes.Start();
        return Task.CompletedTask;
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await Task.Run(indexes.Dispose, CancellationToken.None);
        await base.StopAsync(cancellationToken);
    }
}
