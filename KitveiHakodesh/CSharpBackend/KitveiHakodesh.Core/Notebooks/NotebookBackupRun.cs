using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FastDocView.Docx;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// One-way backup of the notebooks folder: each notebook is copied to the target under this PC's folder
/// ("KleiKodesh notebooks backup\&lt;PC name&gt;\&lt;the notebook's folders&gt;"), changed ones replace their copy (the
/// target keeps earlier versions), and deleted ones move to that PC folder's "Deleted" folder. Nothing ever comes back
/// from the target: editing the copy there (Google Docs rewrites the whole file) cannot touch a notebook. A notebook
/// Word or another program holds unreadable, and Word's "~$" lock files, are skipped and tried next pass.
/// One pass at a time per process.
/// </summary>
public sealed class NotebookBackupRun(INotebookBackupTarget target, string statePath)
{
    public const string TopFolderName = "KleiKodesh notebooks backup";
    public const string DeletedFolderName = "Deleted";

    /// <summary>Where the backup's state lives: beside the app (AppRoot\notebook-backup).</summary>
    public static string DefaultStatePath => Path.Combine(AppRootFolder.Subfolder("notebook-backup"), "state.json");

    /// <summary>One pass at a time; sign-out takes it too, so it never deletes the state under a running pass.</summary>
    internal static readonly SemaphoreSlim OnePass = new(1, 1);

    /// <summary>Backs up <paramref name="notebooksFolder"/>; <paramref name="pcFolderName"/> names this PC's folder in
    /// the target (each PC its own, so two PCs never write over each other's copies).</summary>
    public async Task<NotebookBackupRunResult> RunAsync(string notebooksFolder, string pcFolderName, CancellationToken cancel)
    {
        await OnePass.WaitAsync(cancel).ConfigureAwait(false);
        try { return await PassAsync(notebooksFolder, pcFolderName, cancel).ConfigureAwait(false); }
        finally { OnePass.Release(); }
    }

    private async Task<NotebookBackupRunResult> PassAsync(string notebooksFolder, string pcFolderName, CancellationToken cancel)
    {
        var result = new NotebookBackupRunResult();
        var state = NotebookBackupState.Load(statePath);
        bool folderFound = Directory.Exists(notebooksFolder);
        var local = folderFound ? Scan(Path.GetFullPath(notebooksFolder), state, result) : new List<NotebookBackupLocalFile>();
        var byPath = local.ToDictionary(f => f.RelativePath, StringComparer.Ordinal);

        // A skipped notebook is still there: neither new nor deleted this pass.
        var skippedKeys = new HashSet<string>(result.Skipped, StringComparer.Ordinal);
        var plannedState = new NotebookBackupState { RootId = state.RootId, Folders = state.Folders };
        foreach (var (path, file) in state.Files)
            if (!skippedKeys.Contains(path)) plannedState.Files[path] = file;

        var actions = NotebookBackupPlan.Make(local, plannedState, folderFound, out bool heldBack);
        result.DeletesHeldBack = heldBack;
        result.Unchanged = local.Count - actions.Count(a => a.Kind != NotebookBackupActionKind.MoveToDeleted);

        foreach (var action in actions)
        {
            cancel.ThrowIfCancellationRequested();
            try
            {
                await ApplyOnceAgainIfMissingAsync(action, byPath, state, pcFolderName, cancel).ConfigureAwait(false);
                switch (action.Kind)
                {
                    case NotebookBackupActionKind.Upload: result.Uploaded++; break;
                    case NotebookBackupActionKind.Update: result.Updated++; break;
                    default: result.MovedToDeleted++; break;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException and not GoogleDrive.GoogleDriveSignedOutException)
            {
                result.Errors.Add(action.RelativePath + ": " + ex.Message);
            }
            state.Save(statePath);
        }
        // Hashes of unchanged notebooks whose write time moved (a Save without edits) are kept, so the next pass reads none of them again.
        foreach (var file in local)
            if (state.Files.TryGetValue(file.RelativePath, out var held) && held.ContentHash == file.ContentHash)
                (held.Length, held.WrittenTicks) = (file.Length, file.WrittenTicks);
        state.Save(statePath);
        return result;
    }

    /// <summary>The notebooks now: every .docx under the folder but Word's "~$" lock files. A notebook whose length and
    /// write time are those of its last backup keeps that hash unread.</summary>
    private static List<NotebookBackupLocalFile> Scan(string folder, NotebookBackupState state, NotebookBackupRunResult result)
    {
        var files = new List<NotebookBackupLocalFile>();
        var options = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.Hidden | FileAttributes.System };
        foreach (string fullPath in Directory.EnumerateFiles(folder, "*.docx", options))
        {
            string name = Path.GetFileName(fullPath);
            string relative = Path.GetRelativePath(folder, fullPath).Replace('\\', '/');
            if (name.StartsWith("~$", StringComparison.Ordinal)) continue;
            try
            {
                var info = new FileInfo(fullPath);
                long ticks = info.LastWriteTimeUtc.Ticks;
                string hash = state.Files.TryGetValue(relative, out var held) && held.Length == info.Length && held.WrittenTicks == ticks
                    ? held.ContentHash
                    : NotebookContentHash.Of(fullPath);
                files.Add(new NotebookBackupLocalFile(relative, fullPath, hash, info.Length, ticks));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                result.Skipped.Add(relative);
            }
        }
        // missing under its name while a save swaps it, or because one was cut short (it comes back at its next opening): not deleted.
        var found = files.Select(f => f.RelativePath).Concat(result.Skipped).ToHashSet(StringComparer.Ordinal);
        foreach (string relative in state.Files.Keys.Where(key => !found.Contains(key)))
        {
            string fullPath = Path.Combine(folder, relative);
            bool isMissing;
            try { isMissing = !DocxSetAside.IsThereOrComesBack(fullPath); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { isMissing = false; }      // its folder does not answer: not known to be deleted
            if (!isMissing) result.Skipped.Add(relative);
        }
        return files;
    }

    /// <summary>A copy or folder the user removed from the target by hand is forgotten and the action done once more
    /// (the notebook is uploaded anew).</summary>
    private async Task ApplyOnceAgainIfMissingAsync(NotebookBackupAction action, Dictionary<string, NotebookBackupLocalFile> local,
        NotebookBackupState state, string pcFolderName, CancellationToken cancel)
    {
        try { await ApplyAsync(action, local, state, pcFolderName, cancel).ConfigureAwait(false); }
        catch (NotebookBackupRemoteMissingException missing)
        {
            Forget(state, missing.Id);
            bool copyGone = !state.Files.ContainsKey(action.RelativePath);
            if (action.Kind == NotebookBackupActionKind.MoveToDeleted && copyGone) return;   // nothing left to keep
            var again = action.Kind == NotebookBackupActionKind.Update && copyGone
                ? action with { Kind = NotebookBackupActionKind.Upload }                    // its copy is gone: a new one
                : action;
            await ApplyAsync(again, local, state, pcFolderName, cancel).ConfigureAwait(false);
        }
    }

    private async Task ApplyAsync(NotebookBackupAction action, Dictionary<string, NotebookBackupLocalFile> local,
        NotebookBackupState state, string pcFolderName, CancellationToken cancel)
    {
        string relative = action.RelativePath;
        string name = relative.Split('/')[^1];
        string folderPath = relative.Contains('/') ? relative[..relative.LastIndexOf('/')] : "";
        switch (action.Kind)
        {
            case NotebookBackupActionKind.Upload:
            {
                var file = local[relative];
                string parent = await FolderAsync(state, pcFolderName, folderPath, cancel).ConfigureAwait(false);
                string id = await target.UploadNewAsync(parent, name, file.FullPath, cancel).ConfigureAwait(false);
                state.Files[relative] = new NotebookBackupStateFile { RemoteId = id, ContentHash = file.ContentHash, Length = file.Length, WrittenTicks = file.WrittenTicks };
                break;
            }
            case NotebookBackupActionKind.Update:
            {
                var file = local[relative];
                var held = state.Files[relative];
                await target.UpdateContentAsync(held.RemoteId, file.FullPath, cancel).ConfigureAwait(false);
                (held.ContentHash, held.Length, held.WrittenTicks) = (file.ContentHash, file.Length, file.WrittenTicks);
                break;
            }
            case NotebookBackupActionKind.MoveToDeleted:
            {
                var held = state.Files[relative];
                string deletedFolder = DeletedFolderName + (folderPath.Length > 0 ? "/" + folderPath : "");
                string parent = await FolderAsync(state, pcFolderName, deletedFolder, cancel).ConfigureAwait(false);
                await target.MoveAsync(held.RemoteId, parent, name, cancel).ConfigureAwait(false);
                state.Files.Remove(relative);
                break;
            }
        }
    }

    /// <summary>The id of a folder inside this PC's backup folder ('/' separated; '' = the PC folder), made level by level.</summary>
    private async Task<string> FolderAsync(NotebookBackupState state, string pcFolderName, string folderPath, CancellationToken cancel)
    {
        if (state.RootId is null)
        {
            string top = await target.EnsureFolderAsync(null, TopFolderName, cancel).ConfigureAwait(false);
            state.RootId = await target.EnsureFolderAsync(top, pcFolderName, cancel).ConfigureAwait(false);
            state.Folders.Clear();
        }
        string id = state.RootId;
        string walked = "";
        foreach (string part in folderPath.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            walked = walked.Length == 0 ? part : walked + "/" + part;
            if (!state.Folders.TryGetValue(walked, out string? known))
            {
                known = await target.EnsureFolderAsync(id, part, cancel).ConfigureAwait(false);
                state.Folders[walked] = known;
            }
            id = known;
        }
        return id;
    }

    /// <summary>Drops a missing id: a file's entry, or a folder (and every folder under it: their ids are found again).</summary>
    private static void Forget(NotebookBackupState state, string id)
    {
        if (id == state.RootId) { state.RootId = null; state.Folders.Clear(); }
        foreach (var path in state.Folders.Where(f => f.Value == id).Select(f => f.Key).ToList())
            foreach (var under in state.Folders.Keys.Where(k => k == path || k.StartsWith(path + "/", StringComparison.Ordinal)).ToList())
                state.Folders.Remove(under);
        foreach (var path in state.Files.Where(f => f.Value.RemoteId == id).Select(f => f.Key).ToList())
            state.Files.Remove(path);
    }
}
