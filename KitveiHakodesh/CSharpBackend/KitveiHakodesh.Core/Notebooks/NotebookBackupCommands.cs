using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.GoogleDrive;
using MessagePack;

namespace KitveiHakodesh.Core.Notebooks;

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupStatus
{
    /// <summary>This version has the Google client set up (false: the feature is not offered).</summary>
    public bool Available { get; set; }
    public bool SignedIn { get; set; }
    /// <summary>A sign-in waits for the browser.</summary>
    public bool SigningIn { get; set; }
    /// <summary>The last sign-in's failure ("denied": the user said no), or null.</summary>
    public string? SignInError { get; set; }
    public bool Running { get; set; }
    /// <summary>When the last pass ended (ms since 1970), 0 = none since the service started.</summary>
    public long LastRunAt { get; set; }
    public NotebookBackupPassSummary? LastRun { get; set; }
    /// <summary>This computer's folder name in the backup.</summary>
    public string ThisComputer { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupPassSummary
{
    public int Uploaded { get; set; }
    public int Updated { get; set; }
    public int MovedToDeleted { get; set; }
    public int Unchanged { get; set; }
    public List<string> Skipped { get; set; } = new();
    public List<string> Errors { get; set; } = new();
    public bool DeletesHeldBack { get; set; }
    /// <summary>The whole pass failed (offline, signed out): its message.</summary>
    public string? Failure { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupFolderArgs
{
    public string Folder { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupSignInResult
{
    /// <summary>The address the page opens in the user's browser.</summary>
    public string Url { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupComputers
{
    /// <summary>The computers with a backup in this Drive (this one included, when it has one).</summary>
    public List<string> Names { get; set; } = new();
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupRestoreArgs
{
    public string Folder { get; set; } = "";
    public string Computer { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class NotebookBackupRestoreResult
{
    /// <summary>Notebooks the folder lacked, written where they belong.</summary>
    public int Restored { get; set; }
    /// <summary>Notebooks the folder has with other content: the backup saved beside them ("... (from backup).docx").</summary>
    public int SavedBeside { get; set; }
    /// <summary>Notebooks the folder has with the same content: left alone.</summary>
    public int Same { get; set; }
    public List<string> Errors { get; set; } = new();
}

/// <summary>
/// The notebook backup's commands for the page (one Dispatcher case each): status, connect / disconnect Google Drive,
/// back up now, and restore. Restore NEVER overwrites: a notebook the folder lacks is written, one it has with other
/// content gets the backup beside it under another name, so the user compares and chooses.
/// </summary>
public static class NotebookBackupCommands
{
    private static readonly GoogleDriveBackupTarget Drive = new();
    private static NotebookBackupPassSummary? _lastRun;
    private static long _lastRunAt;
    private static int _running;

    /// <summary>This computer's folder in the backup: its Windows name.</summary>
    public static string ThisComputer => Environment.MachineName;

    public static NotebookBackupStatus Status() => new()
    {
        Available = GoogleDriveSignIn.IsConfigured,
        SignedIn = GoogleDriveSignIn.IsSignedIn,
        SigningIn = GoogleDriveSignIn.IsWaiting,
        SignInError = GoogleDriveSignIn.LastError,
        Running = Volatile.Read(ref _running) > 0,
        LastRunAt = _lastRunAt,
        LastRun = _lastRun,
        ThisComputer = ThisComputer,
    };

    public static NotebookBackupSignInResult SignIn() => new() { Url = GoogleDriveSignIn.Start() };

    public static async Task<NotebookBackupStatus> SignOutAsync(CancellationToken cancel)
    {
        GoogleDriveSignIn.CancelWaiting();
        await GoogleDriveSignIn.SignOutAsync(cancel).ConfigureAwait(false);
        // The ids belong to this sign-in's files; another account starts its backup anew. A running pass finishes first.
        await NotebookBackupRun.OnePass.WaitAsync(cancel).ConfigureAwait(false);
        try
        {
            string state = NotebookBackupRun.DefaultStatePath;
            if (File.Exists(state)) File.Delete(state);
        }
        finally { NotebookBackupRun.OnePass.Release(); }
        _lastRun = null;
        _lastRunAt = 0;
        return Status();
    }

    /// <summary>One backup pass of <paramref name="args"/>' folder; nothing when not signed in.</summary>
    public static async Task<NotebookBackupStatus> RunAsync(NotebookBackupFolderArgs args, CancellationToken cancel)
    {
        if (!GoogleDriveSignIn.IsConfigured || !GoogleDriveSignIn.IsSignedIn || string.IsNullOrWhiteSpace(args.Folder)) return Status();
        Interlocked.Increment(ref _running);
        var summary = new NotebookBackupPassSummary();
        try
        {
            var result = await new NotebookBackupRun(Drive, NotebookBackupRun.DefaultStatePath).RunAsync(args.Folder, ThisComputer, cancel).ConfigureAwait(false);
            summary.Uploaded = result.Uploaded;
            summary.Updated = result.Updated;
            summary.MovedToDeleted = result.MovedToDeleted;
            summary.Unchanged = result.Unchanged;
            summary.Skipped = result.Skipped;
            summary.Errors = result.Errors;
            summary.DeletesHeldBack = result.DeletesHeldBack;
        }
        catch (GoogleDriveSignedOutException ex) { summary.Failure = ex.Message; }
        catch (Exception ex) when (ex is System.Net.Http.HttpRequestException or IOException or UnauthorizedAccessException) { summary.Failure = ex.Message; }
        finally { Interlocked.Decrement(ref _running); }
        _lastRun = summary;
        _lastRunAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        return Status();
    }

    public static async Task<NotebookBackupComputers> ComputersAsync(CancellationToken cancel)
    {
        string? top = await TopFolderAsync(cancel).ConfigureAwait(false);
        if (top is null) return new NotebookBackupComputers();
        var children = await Drive.ChildrenAsync(top, cancel).ConfigureAwait(false);
        return new NotebookBackupComputers { Names = children.Where(c => c.IsFolder).Select(c => c.Name).Distinct().OrderBy(n => n, StringComparer.CurrentCulture).ToList() };
    }

    /// <summary>Copies one computer's backup into the notebooks folder, never over a notebook (see the class).</summary>
    public static async Task<NotebookBackupRestoreResult> RestoreAsync(NotebookBackupRestoreArgs args, CancellationToken cancel)
    {
        var result = new NotebookBackupRestoreResult();
        if (string.IsNullOrWhiteSpace(args.Folder)) throw new ArgumentException("No notebooks folder.", nameof(args));
        string folder = Path.GetFullPath(args.Folder);
        string? top = await TopFolderAsync(cancel).ConfigureAwait(false);
        var computer = top is null ? null
            : (await Drive.ChildrenAsync(top, cancel).ConfigureAwait(false)).FirstOrDefault(c => c.IsFolder && c.Name == args.Computer);
        if (computer is null) return result;
        await RestoreFolderAsync(computer.Id, folder, args.Computer, topLevel: true, result, cancel).ConfigureAwait(false);
        return result;
    }

    private static async Task RestoreFolderAsync(string folderId, string localFolder, string computer, bool topLevel, NotebookBackupRestoreResult result, CancellationToken cancel)
    {
        foreach (var item in await Drive.ChildrenAsync(folderId, cancel).ConfigureAwait(false))
        {
            // The name made safe for Windows (no "..", no slashes); a notebook's stem and ".docx" apart, so a cut never drops the ending.
            bool isDocx = !item.IsFolder && item.Name.EndsWith(".docx", StringComparison.OrdinalIgnoreCase);
            string name = isDocx ? NotebookFiles.FileNamePart(item.Name[..^5]) : NotebookFiles.FileNamePart(item.Name);
            if (name.Length == 0) continue;
            if (item.IsFolder)
            {
                // The top level's Deleted folder holds notebooks the user deleted: not brought back.
                if (topLevel && item.Name == NotebookBackupRun.DeletedFolderName) continue;
                await RestoreFolderAsync(item.Id, Path.Combine(localFolder, name), computer, topLevel: false, result, cancel).ConfigureAwait(false);
                continue;
            }
            if (!isDocx) continue;
            string stem = name;
            name += ".docx";
            string target = Path.Combine(localFolder, name);
            try
            {
                Directory.CreateDirectory(localFolder);
                if (!File.Exists(target)) { await Drive.DownloadAsync(item.Id, target, cancel).ConfigureAwait(false); result.Restored++; continue; }
                if (item.Md5 is not null && string.Equals(item.Md5, Md5Of(target), StringComparison.OrdinalIgnoreCase)) { result.Same++; continue; }
                // Beside it under a free name: "(from backup PC)", then "(from backup PC 2)", ... An earlier copy with
                // this content counts as already restored; any other earlier copy is kept (the user may have edited it).
                string label = $"{stem} (from backup {NotebookFiles.FileNamePart(computer)}";
                string beside = "";
                bool already = false;
                for (int n = 1; ; n++)
                {
                    beside = Path.Combine(localFolder, label + (n == 1 ? "" : " " + n) + ").docx");
                    if (!File.Exists(beside)) break;
                    if (item.Md5 is not null && string.Equals(item.Md5, Md5Of(beside), StringComparison.OrdinalIgnoreCase)) { already = true; break; }
                }
                if (already) { result.Same++; continue; }
                await Drive.DownloadAsync(item.Id, beside, cancel).ConfigureAwait(false);
                result.SavedBeside++;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Net.Http.HttpRequestException or NotebookBackupRemoteMissingException)
            {
                result.Errors.Add(target + ": " + ex.Message);
            }
        }
    }

    private static async Task<string?> TopFolderAsync(CancellationToken cancel) =>
        (await Drive.ChildrenAsync(null, cancel).ConfigureAwait(false)).FirstOrDefault(c => c.IsFolder && c.Name == NotebookBackupRun.TopFolderName)?.Id;

    private static string Md5Of(string path)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        return Convert.ToHexString(MD5.HashData(file));
    }
}
