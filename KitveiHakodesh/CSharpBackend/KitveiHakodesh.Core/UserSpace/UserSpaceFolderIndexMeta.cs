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
    /// <summary>Which chosen place the index is kept in (<see cref="UserSpaceFolderIndexLocations"/>); "" = added before places
    /// existed (then known from the folder).</summary>
    public string Location { get; set; } = "";
    /// <summary>Taken BEFORE the last complete pass over the folder (full listing or change scan); null until the first pass
    /// finished - the next pass then lists the whole folder again (files already indexed with the same stamp are skipped).</summary>
    public UserSpaceFolderChangeMarker? Marker { get; set; }
    /// <summary>The volume the folder is on when it is not the system drive ("" = kept by its path): the folder is then stored
    /// under the volume's letter-free alias ("\\?\Volume{GUID}\...") and searched, listed and passed only while it is connected.</summary>
    public string VolumeId { get; set; } = "";
    public long VolumeSerial { get; set; }
    public string VolumeLabel { get; set; } = "";
    /// <summary>Where the folder was last seen under a letter: shown (with the label) while its drive is not connected - never the
    /// letter-free alias.</summary>
    public string LastMountPath { get; set; } = "";
    /// <summary>The user paused this index: no pass and no PDF reading run until it is resumed (kept across restarts).</summary>
    public bool Paused { get; set; }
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

    /// <summary>Written under a temporary name first, then moved over the old file: a crash never leaves half a file. On the disk before the
    /// move: after a power cut the new name could else hold an empty file, and the index would not open.</summary>
    public void Write(string indexDirectory)
    {
        Directory.CreateDirectory(indexDirectory);
        string file = UserSpaceFolderIndexPaths.MetaFile(indexDirectory);
        string temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write))
        {
            JsonSerializer.Serialize(stream, this, UserSpaceFolderIndexMetaJsonContext.Default.UserSpaceFolderIndexMeta);
            stream.Flush(flushToDisk: true);
        }
        File.Move(temporary, file, overwrite: true);
    }
}

[JsonSourceGenerationOptions(WriteIndented = true)]
[JsonSerializable(typeof(UserSpaceFolderIndexMeta))]
internal sealed partial class UserSpaceFolderIndexMetaJsonContext : JsonSerializerContext;
