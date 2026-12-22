using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// What a .part file is a part of, written beside it. On restart the part is resumed only
    /// when this record names the SAME asset — same release, name, size and digest — and the
    /// server's ETag still matches (sent as If-Range). Anything else means the bytes belong to
    /// a different file, and appending to them would build a corrupt archive.
    ///
    /// JSON because a person may open it while diagnosing a stuck download; it is never wire.
    /// </summary>
    public sealed class SeforimLibraryDownloadResumeRecord
    {
        public string ReleaseTag { get; set; } = "";
        public string AssetName { get; set; } = "";
        public long Size { get; set; }
        public string? Sha256 { get; set; }

        /// <summary>The file host's strong ETag from the first response; null until seen.</summary>
        public string? ETag { get; set; }

        /// <summary>Set when the part is fetched in parallel ranges: the file is preallocated to
        /// <see cref="Size"/>, so its length says nothing; <see cref="DoneChunks"/> does.</summary>
        public long ChunkBytes { get; set; }

        /// <summary>Indexes of the <see cref="ChunkBytes"/>-sized ranges already written in full.</summary>
        public List<int>? DoneChunks { get; set; }

        /// <summary>Same release, name and size; and, when both sides know a sha256, the same sha256.
        /// One side without a sha256 (the Talmud scans found by the API on one run and by the release
        /// page on the next) still resumes: the If-Range ETag keeps the bytes to the same file, and
        /// the sha256 check after the download, when one is known, decides.</summary>
        public bool Describes(string releaseTag, SeforimLibraryReleaseAsset asset) =>
            string.Equals(ReleaseTag, releaseTag, StringComparison.Ordinal)
            && string.Equals(AssetName, asset.Name, StringComparison.Ordinal)
            && Size == asset.Size
            && (Sha256 == null || asset.Sha256 == null || string.Equals(Sha256, asset.Sha256, StringComparison.OrdinalIgnoreCase));

        /// <summary>The record at <paramref name="path"/>, or null when missing or unreadable.</summary>
        public static SeforimLibraryDownloadResumeRecord? Load(string path)
        {
            try
            {
                if (!File.Exists(path)) return null;
                return JsonSerializer.Deserialize(File.ReadAllText(path),
                    SeforimLibraryDownloadResumeRecordJsonContext.Default.SeforimLibraryDownloadResumeRecord);
            }
            catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
            {
                return null;
            }
        }

        /// <summary>Written beside, then moved over the record: a crash in the middle of a save (the app killed, the
        /// power cut) leaves the last whole record, never a torn one that <see cref="Load"/> reads as missing - which
        /// would throw the whole part away.</summary>
        public void Save(string path)
        {
            string next = path + ".new";
            File.WriteAllText(next, JsonSerializer.Serialize(this,
                SeforimLibraryDownloadResumeRecordJsonContext.Default.SeforimLibraryDownloadResumeRecord));
            File.Move(next, path, overwrite: true);
        }
    }

    [JsonSourceGenerationOptions(WriteIndented = true)]
    [JsonSerializable(typeof(SeforimLibraryDownloadResumeRecord))]
    internal sealed partial class SeforimLibraryDownloadResumeRecordJsonContext : JsonSerializerContext;
}
