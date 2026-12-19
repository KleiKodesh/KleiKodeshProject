using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// Where notebook backups go (Google Drive; a fake in the checks). One-way: the backup only receives copies, it never
/// changes a notebook. Ids are the target's own (a Drive file id). Every call throws on failure; a file or folder the
/// user removed by hand throws <see cref="NotebookBackupRemoteMissingException"/>.
/// </summary>
public interface INotebookBackupTarget
{
    /// <summary>The id of the folder <paramref name="name"/> in <paramref name="parentId"/> (null: the top of the backup
    /// space), made when missing.</summary>
    Task<string> EnsureFolderAsync(string? parentId, string name, CancellationToken cancel);

    /// <summary>Uploads a new file; returns its id.</summary>
    Task<string> UploadNewAsync(string parentId, string name, string localPath, CancellationToken cancel);

    /// <summary>Replaces the content of file <paramref name="fileId"/> (the target keeps the earlier version when it can).</summary>
    Task UpdateContentAsync(string fileId, string localPath, CancellationToken cancel);

    /// <summary>Moves file <paramref name="fileId"/> into folder <paramref name="newParentId"/> under <paramref name="newName"/>.</summary>
    Task MoveAsync(string fileId, string newParentId, string newName, CancellationToken cancel);
}

/// <summary>A file or folder the backup remembers is gone from the target (removed there by hand).</summary>
public sealed class NotebookBackupRemoteMissingException(string id) : System.Exception("Not found in the backup: " + id)
{
    public string Id { get; } = id;
}

/// <summary>One notebook in the notebooks folder: its path inside the folder ('/' separated) and its content hash.</summary>
public sealed record NotebookBackupLocalFile(string RelativePath, string FullPath, string ContentHash, long Length, long WrittenTicks);

/// <summary>What one backup pass does to one notebook.</summary>
public enum NotebookBackupActionKind
{
    /// <summary>A notebook the backup does not have yet.</summary>
    Upload,
    /// <summary>A notebook whose content changed since its last backup.</summary>
    Update,
    /// <summary>A notebook gone from the folder: its backup moves to the "Deleted" folder (kept, never erased).</summary>
    MoveToDeleted,
}

public sealed record NotebookBackupAction(NotebookBackupActionKind Kind, string RelativePath);

/// <summary>The outcome of one backup pass.</summary>
public sealed class NotebookBackupRunResult
{
    public int Uploaded { get; set; }
    public int Updated { get; set; }
    public int MovedToDeleted { get; set; }
    public int Unchanged { get; set; }
    /// <summary>Notebooks not read this time (held by another program, a lock file, unreadable): tried again next pass.</summary>
    public List<string> Skipped { get; set; } = new();
    /// <summary>Actions that failed: "path: message". The others went on; the failed ones are tried again next pass.</summary>
    public List<string> Errors { get; set; } = new();
    /// <summary>Deletes held back because the notebooks folder is missing or empty (an unplugged drive, a moved folder).</summary>
    public bool DeletesHeldBack { get; set; }
}
