using System;
using System.IO;
using System.Threading;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using KitveiHakodesh.Core.UserAnnotations;

namespace KitveiHakodesh.Core.Settings;

/// <summary>
/// The rules for pointing the app at a different seforim database: normalize what the user
/// typed, refuse an empty or missing path, carry the user's annotations over to the new
/// library, then persist the choice in the shared registry value. Also answers whether the
/// current database is mid-update by another app. What a host does AFTER a switch (the service
/// restarts itself) is the host's.
/// </summary>
public static class SeforimDbLibrarySwitcher
{
    public enum SwitchOutcome
    {
        Switched,
        EmptyPath,
        FileNotFound,
    }

    /// <summary>Trims whitespace and surrounding quotes (a pasted "C:\...\seforim.db").</summary>
    public static string NormalizePath(string? rawPath) => (rawPath ?? "").Trim().Trim('"');

    /// <summary>The database a chosen path means: a folder (a portable Otzaria's, say) stands for
    /// the seforim.db in it, when it has one; anything else is returned as it is.</summary>
    public static string DatabaseOf(string path) =>
        path.Length > 0 && Directory.Exists(path) ? OtzariaDbLocation.FindInFolder(path) ?? path : path;

    /// <summary>
    /// Validates <paramref name="path"/>, carries annotations over from the current library and
    /// saves the choice. <paramref name="onCarryOverFailed"/> receives an annotation-copy failure,
    /// which never blocks the switch (the user keeps the old file in place);
    /// <paramref name="onCarriedOver"/> reports the merge counts per table. Cancelled = not switched (throws).
    /// </summary>
    public static SwitchOutcome SwitchTo(
        string path,
        Action<UserAnnotationDbCarryOver.Result>? onCarriedOver = null,
        Action<Exception>? onCarryOverFailed = null,
        CancellationToken cancel = default)
    {
        if (string.IsNullOrWhiteSpace(path)) return SwitchOutcome.EmptyPath;
        if (!File.Exists(path)) return SwitchOutcome.FileNotFound;

        try
        {
            var merged = UserAnnotationDbCarryOver.MergeInto(SeforimDbPathResolver.Resolve().Path, path);
            if (merged is not null) onCarriedOver?.Invoke(merged);
        }
        catch (Exception ex)
        {
            onCarryOverFailed?.Invoke(ex);
        }

        cancel.ThrowIfCancellationRequested(); // the copying takes time: another library may have been chosen meanwhile
        OwnSeforimLibrary.RememberReplaced(path);
        SeforimDbPathResolver.SavePath(path);
        return SwitchOutcome.Switched;
    }

    /// <summary>True when another app's update of <paramref name="path"/> was interrupted (a
    /// rollback journal or Otzaria's .applying marker is present). Detected only, never
    /// repaired: deleting the journal would corrupt the database; Otzaria rolls it back or
    /// completes it on its next run.
    ///
    /// A marker younger than <see cref="InterruptedAfter"/> is an update (or a plain write
    /// transaction) IN PROGRESS, not an interrupted one — SQLite creates and deletes a
    /// -journal around every write — so it does not count.</summary>
    public static bool IsUpdateInterrupted(string? path) =>
        path is not null && (IsStaleMarker(path + "-journal") || IsStaleMarker(path + ".applying"));

    /// <summary>How long a -journal / .applying marker must sit untouched before it means an
    /// update died rather than one running right now.</summary>
    private static readonly TimeSpan InterruptedAfter = TimeSpan.FromSeconds(60);

    private static bool IsStaleMarker(string markerPath)
    {
        try
        {
            var info = new FileInfo(markerPath);
            return info.Exists && DateTime.UtcNow - info.LastWriteTimeUtc > InterruptedAfter;
        }
        catch (IOException) { return false; }          // vanished / locked mid-check: not stale
        catch (UnauthorizedAccessException) { return false; }
    }
}
