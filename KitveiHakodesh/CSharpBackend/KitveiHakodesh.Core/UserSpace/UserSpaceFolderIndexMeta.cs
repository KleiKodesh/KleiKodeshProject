using System.Text.Json;
using System.Text.Json.Serialization;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The small file beside a folder index (<see cref="UserSpaceFolderIndexPaths.MetaFile"/>): which folder it indexes and where
/// its change scan continues from. JSON, so a person can see which folder a hashed directory belongs to.
/// </summary>
public sealed class UserSpaceFolderIndexMeta
{
    /// <summary>The indexed folder, real casing, Windows form.</summary>
    public string Folder { get; set; } = "";
    /// <summary>Taken BEFORE the last complete pass over the folder (full listing or change scan); null until the first pass
    /// finished - the next pass then lists the whole folder again (files already indexed with the same stamp are skipped).</summary>
    public UserSpaceFolderChangeMarker? Marker { get; set; }
    /// <summary>Unix milliseconds of the last complete pass; 0 = none yet.</summary>
    public long LastPassUtcMs { get; set; }
    /// <summary>PDFs (Windows form) found new or changed whose page texts are not in the index yet: the queue of the background
    /// extraction (<see cref="UserSpaceFolderIndexPdfText"/>). Kept here so it survives a restart (the change scan reports a file once).</summary>
    // a set (paths compared ignoring case): the extraction asks per PDF whether it still waits, and thousands may wait.
    public HashSet<string> PdfsWaitingForText
    {
        get => _pdfsWaitingForText;
        set => _pdfsWaitingForText = new HashSet<string>(value ?? [], StringComparer.OrdinalIgnoreCase);
    }
    private HashSet<string> _pdfsWaitingForText = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>Files (Windows form) whose indexing failed, with their stamp (size:write time) then: a file the index does not hold
    /// counts as new to a change scan by file times, and these must not be retried on every pass - only once they change.</summary>
    public Dictionary<string, string> FailedFiles
    {
        get => _failedFiles;
        set => _failedFiles = new Dictionary<string, string>(value ?? new Dictionary<string, string>(), StringComparer.OrdinalIgnoreCase);
    }
    private Dictionary<string, string> _failedFiles = new(StringComparer.OrdinalIgnoreCase);

    public static UserSpaceFolderIndexMeta? TryRead(string indexDirectory)
    {
        string file = UserSpaceFolderIndexPaths.MetaFile(indexDirectory);
        if (!File.Exists(file)) return null;
        return JsonSerializer.Deserialize(File.ReadAllText(file), UserSpaceFolderIndexMetaJsonContext.Default.UserSpaceFolderIndexMeta);
    }

    /// <summary>Written under a temporary name first, then moved over the old file: a crash never leaves half a file.</summary>
    public void Write(string indexDirectory)
    {
        Directory.CreateDirectory(indexDirectory);
        string file = UserSpaceFolderIndexPaths.MetaFile(indexDirectory);
        string temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(this, UserSpaceFolderIndexMetaJsonContext.Default.UserSpaceFolderIndexMeta));
        File.Move(temporary, file, overwrite: true);
    }
}

[JsonSourceGenerationOptions(WriteIndented = true)]
[JsonSerializable(typeof(UserSpaceFolderIndexMeta))]
internal sealed partial class UserSpaceFolderIndexMetaJsonContext : JsonSerializerContext;
