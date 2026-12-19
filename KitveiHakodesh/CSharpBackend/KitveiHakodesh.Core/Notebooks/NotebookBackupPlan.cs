using System;
using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// What one backup pass must do, from the notebooks found now and what the backup holds. One-way: nothing here ever
/// changes a notebook. A notebook missing now has its backup moved to "Deleted" (kept), except when NO notebook was
/// found while the backup holds some: then the folder is missing or unplugged, not emptied, and deletes wait.
/// </summary>
public static class NotebookBackupPlan
{
    public static List<NotebookBackupAction> Make(
        IReadOnlyCollection<NotebookBackupLocalFile> local, NotebookBackupState state, bool folderFound, out bool deletesHeldBack)
    {
        var actions = new List<NotebookBackupAction>();
        var present = new HashSet<string>(StringComparer.Ordinal);
        foreach (var file in local.OrderBy(f => f.RelativePath, StringComparer.Ordinal))
        {
            present.Add(file.RelativePath);
            if (!state.Files.TryGetValue(file.RelativePath, out var backedUp))
                actions.Add(new(NotebookBackupActionKind.Upload, file.RelativePath));
            else if (!string.Equals(backedUp.ContentHash, file.ContentHash, StringComparison.Ordinal))
                actions.Add(new(NotebookBackupActionKind.Update, file.RelativePath));
        }

        var gone = state.Files.Keys.Where(path => !present.Contains(path)).OrderBy(p => p, StringComparer.Ordinal).ToList();
        deletesHeldBack = gone.Count > 0 && (!folderFound || local.Count == 0);
        if (!deletesHeldBack)
            actions.AddRange(gone.Select(path => new NotebookBackupAction(NotebookBackupActionKind.MoveToDeleted, path)));
        return actions;
    }
}
