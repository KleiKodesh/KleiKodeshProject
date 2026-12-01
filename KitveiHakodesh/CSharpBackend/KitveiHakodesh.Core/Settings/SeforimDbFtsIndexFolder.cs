using System;
using System.IO;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.Settings;

/// <summary>
/// Where the full-text index folder lives, and the user's choice of a different place.
///
/// The choice is kept in the registry (HKCU\Software\VB and VBA Program Settings\KitveiHakodesh\FtsIndex,
/// value "Folder") so the uninstaller can read it and delete the index too - it may sit on
/// another drive, where deleting the app folder would never reach it. No value = the default,
/// "FtsIndex" beside the app (AppFileLocator.DataRoot). A chosen folder holds an "FtsIndex"
/// subfolder, so the uninstaller never touches the other files in it.
///
/// A chosen folder is NEVER silently replaced by the default when it is unreachable (a removed
/// drive, a disconnected share): the index would quietly rebuild elsewhere and the old copy would
/// be orphaned. <see cref="IsReachable"/> lets the host say so to the user instead.
/// </summary>
public static class SeforimDbFtsIndexFolder
{
    private const string RegistryApp = "KitveiHakodesh";
    private const string RegistrySection = "FtsIndex";
    private const string RegistryValueName = "Folder";

    /// <summary>Name of the index folder, in the default place and inside a chosen folder. The
    /// installer (state.rs) deletes the same name - change both together.</summary>
    public const string IndexFolderName = "FtsIndex";

    /// <summary>Suffix of the temporary sibling a cross-drive move copies into before it is
    /// renamed to the index folder. The installer deletes it too (state.rs).</summary>
    public const string MovingSuffix = ".moving";

    /// <summary>The default index folder, beside the app.</summary>
    public static string DefaultPath => Path.Combine(AppFileLocator.DataRoot, IndexFolderName);

    /// <summary>The saved choice exactly as stored; null when the user never chose one.</summary>
    public static string? GetSavedFolder()
    {
        string value = AppSettingsRegistry.Get(RegistryApp, RegistrySection, RegistryValueName, "");
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    /// <summary>The folder the index is built in and searched from: an "FtsIndex" subfolder of the
    /// chosen folder, else the default.</summary>
    public static string Resolve()
    {
        string? saved = GetSavedFolder();
        return saved is null ? DefaultPath : Path.Combine(saved, IndexFolderName);
    }

    /// <summary>Trims whitespace and surrounding quotes (a pasted "D:\index").</summary>
    public static string Normalize(string? raw) => (raw ?? "").Trim().Trim('"');

    /// <summary>
    /// Changes the folder (null or empty = back to the default) and, when an index exists at the
    /// old place, records that it must MOVE to the new one. The move itself runs when the service
    /// restarts (<see cref="CompletePendingMove"/>), when nothing holds the index open. The
    /// caller validates with <see cref="CanWriteTo"/> first.
    /// </summary>
    public static void Change(string? newFolder)
    {
        string old = Resolve();
        AppSettingsRegistry.Set(RegistryApp, RegistrySection, RegistryValueName, newFolder ?? "");
        if (!SamePath(old, Resolve()) && Directory.Exists(old))
            AppSettingsRegistry.Set(RegistryApp, RegistrySection, MovedFromValueName, old);
    }

    // ── Moving the index to the new folder ────────────────────────────────────────
    private const string MovedFromValueName = "MovedFrom";

    /// <summary>Why the last <see cref="CompletePendingMove"/> could not finish; null when it did,
    /// or when there was nothing to move.</summary>
    public static string? LastMoveError { get; private set; }

    /// <summary>The old index folder still waiting to be moved or deleted; null when there is
    /// none. A marker whose folder is gone is dropped.</summary>
    public static string? PendingMoveSource()
    {
        string from = AppSettingsRegistry.Get(RegistryApp, RegistrySection, MovedFromValueName, "");
        if (string.IsNullOrWhiteSpace(from)) return null;
        bool exists;
        try { exists = Directory.Exists(from); } catch { exists = false; }
        if (exists) return from;
        ClearMarker();
        return null;
    }

    /// <summary>True when a move is waiting, so the host starts it in the background.</summary>
    public static bool HasPendingMove => PendingMoveSource() is not null;

    /// <summary>
    /// Carries the old index over to the folder in use now, leaving nothing behind. Run it in the
    /// background at service start; nothing may open the index until it returns. Same drive = a
    /// rename (instant, atomic). Another drive = copy into "&lt;index&gt;.moving", rename that into
    /// place, then delete the original - so an interrupted copy never looks like an index, and the
    /// original is deleted only after the copy is complete.
    ///
    /// The new folder already holding an index means the old one is redundant (a new index was
    /// built there after an earlier move failed): the old one is deleted. A failure leaves the
    /// old folder in place, <see cref="LastMoveError"/> says why and the marker stays, so the
    /// settings page names the folder; the next start tries again.
    /// </summary>
    public static void CompletePendingMove()
    {
        LastMoveError = null;
        string? from = PendingMoveSource();
        if (from is null) return;

        string to = Resolve();
        if (SamePath(from, to)) { ClearMarker(); return; }

        string temp = to.TrimEnd('\\', '/') + MovingSuffix;
        try
        {
            if (!IsReachable(to)) throw new IOException("the new folder cannot be reached");

            // A copy an earlier run was killed in the middle of.
            if (Directory.Exists(temp)) Directory.Delete(temp, recursive: true);

            if (Directory.Exists(to) && Directory.EnumerateFileSystemEntries(to).GetEnumerator().MoveNext())
            {
                // The new folder has its own index: the old one is the leftover.
                DeleteOldIndex(from);
                return;
            }

            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(to))!);
            if (Directory.Exists(to)) Directory.Delete(to);   // empty - the rename needs it absent

            bool sameDrive = string.Equals(Path.GetPathRoot(Path.GetFullPath(from)),
                                           Path.GetPathRoot(Path.GetFullPath(to)),
                                           StringComparison.OrdinalIgnoreCase);
            if (sameDrive)
            {
                Directory.Move(from, to);
                ClearMarker();
                return;
            }

            try
            {
                CopyDirectory(from, temp);
                Directory.Move(temp, to);
            }
            catch
            {
                // Never leave a half-copied index behind; the original is untouched.
                try { if (Directory.Exists(temp)) Directory.Delete(temp, recursive: true); }
                catch (Exception cleanup) { LastMoveError = "the partial copy could not be removed: " + cleanup.Message; }
                throw;
            }
            // The copy is complete and in place from here on: it is never deleted again. A failed
            // delete of the original only leaves the original as the leftover to report.
            DeleteOldIndex(from);
        }
        catch (Exception ex)
        {
            LastMoveError = LastMoveError is null ? ex.Message : ex.Message + " (" + LastMoveError + ")";
        }
    }

    private static void DeleteOldIndex(string from)
    {
        try
        {
            Directory.Delete(from, recursive: true);
            ClearMarker();
        }
        catch (Exception ex)
        {
            LastMoveError = "the old index could not be deleted: " + ex.Message;
        }
    }

    private static void ClearMarker() =>
        AppSettingsRegistry.Set(RegistryApp, RegistrySection, MovedFromValueName, "");

    private static void CopyDirectory(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (string file in Directory.EnumerateFiles(from))
            File.Copy(file, Path.Combine(to, Path.GetFileName(file)));
        foreach (string dir in Directory.EnumerateDirectories(from))
            CopyDirectory(dir, Path.Combine(to, Path.GetFileName(dir)));
    }

    private static bool SamePath(string a, string b) =>
        string.Equals(Path.GetFullPath(a).TrimEnd('\\', '/'), Path.GetFullPath(b).TrimEnd('\\', '/'),
                      StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// True when the index can live in <paramref name="folder"/>: it exists, or its nearest
    /// existing parent is a real directory it can be created in (an absolute path whose drive is
    /// present). A removed USB drive, a disconnected share or a relative path say false. Never throws
    /// and never creates anything.
    /// </summary>
    public static bool IsReachable(string? folder) => NearestExistingFolder(folder) is not null;

    /// <summary>
    /// <see cref="IsReachable"/> AND the nearest existing folder accepts a new file (a read-only
    /// drive or a locked share fails here instead of at the next start). For validating a choice.
    /// </summary>
    public static bool CanWriteTo(string? folder)
    {
        string? existing = NearestExistingFolder(folder);
        return existing is not null && AppFileLocator.IsWritable(existing);
    }

    private static string? NearestExistingFolder(string? folder)
    {
        if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder)) return null;
        try
        {
            string? probe = Path.GetFullPath(folder!);
            while (probe is not null)
            {
                if (Directory.Exists(probe)) return probe;
                probe = Path.GetDirectoryName(probe);
            }
            return null; // not even the drive root exists
        }
        catch
        {
            return null; // a share that times out, an illegal path
        }
    }
}
