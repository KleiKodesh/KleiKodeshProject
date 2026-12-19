using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// What the backup holds: per notebook (path inside the notebooks folder, '/' separated) its content hash at the last
/// backup and its id in the target; per folder its id. Saved after every action, so a pass cut short (closed app, no
/// network) resumes where it stopped and never sends a notebook twice. JSON: a person may read it when diagnosing.
/// </summary>
public sealed class NotebookBackupState
{
    /// <summary>The backup's top folder in the target (this PC's folder), once made.</summary>
    public string? RootId { get; set; }

    /// <summary>Folder path inside the backup ('' = the PC's folder, "Deleted/..." under the Deleted folder) -> id.</summary>
    public Dictionary<string, string> Folders { get; set; } = new(StringComparer.Ordinal);

    /// <summary>Exact paths (Ordinal, as JSON loads them): a notebook renamed only in letter case is a new one, its old copy moves to Deleted.</summary>
    public Dictionary<string, NotebookBackupStateFile> Files { get; set; } = new(StringComparer.Ordinal);

    /// <summary>The state at <paramref name="path"/>; empty when missing. A damaged file is kept aside (".damaged")
    /// and an empty state returned: the next pass uploads everything again, nothing is lost.</summary>
    public static NotebookBackupState Load(string path)
    {
        if (!File.Exists(path)) return new NotebookBackupState();
        try
        {
            return JsonSerializer.Deserialize(File.ReadAllText(path), NotebookBackupStateJsonContext.Default.NotebookBackupState)
                   ?? new NotebookBackupState();
        }
        catch (JsonException)
        {
            File.Copy(path, path + ".damaged", overwrite: true);
            return new NotebookBackupState();
        }
    }

    /// <summary>Written to a file beside it and moved in: a cut-off write never leaves half a state.</summary>
    public void Save(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temporary = path + ".writing";
        File.WriteAllText(temporary, JsonSerializer.Serialize(this, NotebookBackupStateJsonContext.Default.NotebookBackupState));
        File.Move(temporary, path, overwrite: true);
    }
}

public sealed class NotebookBackupStateFile
{
    public string RemoteId { get; set; } = "";
    public string ContentHash { get; set; } = "";
    /// <summary>The file's length and write time when hashed: the same two next pass = the same hash, no read.</summary>
    public long Length { get; set; }
    public long WrittenTicks { get; set; }
}

[JsonSourceGenerationOptions(WriteIndented = true)]
[JsonSerializable(typeof(NotebookBackupState))]
internal sealed partial class NotebookBackupStateJsonContext : JsonSerializerContext;
