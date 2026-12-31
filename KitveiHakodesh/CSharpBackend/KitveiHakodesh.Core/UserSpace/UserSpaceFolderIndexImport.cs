using System.Buffers;
using System.Globalization;
using System.Text.Json;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;
using global::FastDocView;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The file side of importing a folder index that another installation or computer built (issue #504): finds the indexes in a folder
/// the user picked, and makes a COPY of one fit this computer. An index knows its files by full path in its documents log only
/// (searches go by document number), so the same files in another folder or on another drive need the paths in that log rewritten,
/// not their text read again. Whether a file is the same one is told by its stamp (size and write time), which copying a file keeps:
/// the pass after the import reads only the files that differ. The original is only read. Taking the copy in among the open indexes
/// is <see cref="UserSpaceFolderIndexes.ImportAsync"/>.
/// </summary>
internal static class UserSpaceFolderIndexImport
{
    /// <summary>The index directories in what the user picked: one index, the folder that holds them, a folder chosen for them in the
    /// settings, the service's folder or the app's.</summary>
    internal static List<(string Directory, UserSpaceFolderIndexMeta Meta)> Search(string picked)
    {
        var found = new List<(string, UserSpaceFolderIndexMeta)>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void Look(string directory)
        {
            if (directory.EndsWith(UserSpaceFolderIndexLocations.MovingSuffix, StringComparison.OrdinalIgnoreCase) || !seen.Add(Path.GetFullPath(directory))) return;
            try
            {
                if (UserSpaceFolderIndexMeta.TryRead(directory) is { Folder.Length: > 0 } meta && Directory.Exists(UserSpaceFolderIndexPaths.EngineDirectory(directory)))
                    found.Add((directory, meta));
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
            {
                HandledErrorLog.Report($"Folder index import: could not read the meta file in {directory}", e);
            }
        }
        Look(picked);
        string[] names = [UserSpaceFolderIndexLocations.SubfolderName(UserSpaceFolderIndexLocations.UserSpace), UserSpaceFolderIndexLocations.SubfolderName(UserSpaceFolderIndexLocations.HebrewBooks)];
        foreach (string holder in new[] { picked }
            .Concat(names.Select(n => Path.Combine(picked, n)))
            .Concat(names.Select(n => Path.Combine(picked, "KitveiHakodeshService", n))))
            if (Directory.Exists(holder))
                foreach (string directory in Directory.EnumerateDirectories(holder)) Look(directory);
        return found;
    }

    /// <summary>The place an index belongs to: the one it was made for; one from before places existed is known by where it was kept.</summary>
    internal static string PlaceOf(string directory, UserSpaceFolderIndexMeta meta) =>
        UserSpaceFolderIndexLocations.IsKnown(meta.Location) ? meta.Location
        : Path.GetFileName(Path.GetDirectoryName(Path.GetFullPath(directory))) == UserSpaceFolderIndexLocations.SubfolderName(UserSpaceFolderIndexLocations.HebrewBooks)
            ? UserSpaceFolderIndexLocations.HebrewBooks : UserSpaceFolderIndexLocations.Of(meta);

    internal static UserSpaceFolderIndexFound Describe(string directory, UserSpaceFolderIndexMeta meta)
    {
        // a folder on a drive kept by identity is shown by where it was last seen, never by its letter-free alias
        string shown = meta.LastMountPath.Length > 0 ? meta.LastMountPath : meta.Folder;
        bool isHebrewBooks = PlaceOf(directory, meta) == UserSpaceFolderIndexLocations.HebrewBooks;
        // the HebrewBooks page searches the folder of its setting, wherever the books were on the other computer
        string target = isHebrewBooks ? AppSettingsRegistry.GetHebrewBooksLocalFolder() : "";
        if (target.Length == 0) target = shown;
        if (target.EndsWith(':')) target += "\\";   // a whole drive: "C:" alone is that drive's current folder
        return new UserSpaceFolderIndexFound
        {
            Directory = directory, Folder = shown, IsHebrewBooks = isHebrewBooks,
            SizeBytes = new DirectoryInfo(directory).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length),
            TargetFolder = Directory.Exists(target) ? target : "",
        };
    }

    /// <summary>Copies an index. Throws when another installation wrote it meanwhile: such a copy may hold parts of two states.</summary>
    internal static void Copy(string source, string copy)
    {
        string commit = Path.Combine(UserSpaceFolderIndexPaths.EngineDirectory(source), "meta.json");
        byte[] before = File.ReadAllBytes(commit);
        UserSpaceFolderIndexLocations.CopyDirectory(source, copy);
        if (!before.AsSpan().SequenceEqual(File.ReadAllBytes(commit)))
            throw new IOException($"The index in {source} was changed while it was copied: close the app that uses it and try again.");
    }

    /// <summary>Makes the copy in <paramref name="directory"/> an index of <paramref name="toFolder"/> instead of <paramref name="fromFolder"/>
    /// (both as their indexes store them). False: an older layout, which would have to be built again.</summary>
    internal static bool Relocate(string directory, string fromFolder, string toFolder)
    {
        string engineDirectory = UserSpaceFolderIndexPaths.EngineDirectory(directory);
        NativeAbi.UseMessagePack();
        using UserSpaceIndex index = UserSpaceIndex.OpenOrRebuild(engineDirectory, new IndexOptions(), out bool rebuilt);
        if (rebuilt) return false;
        string from = UserSpaceFolderIndexPaths.EngineForm(fromFolder), to = UserSpaceFolderIndexPaths.EngineForm(toFolder);
        if (from == to) return true;
        List<string> paths = index.Documents().Select(d => d.Path).ToList();
        if (paths.Count == 0) return true;
        index.OpenWriter(0).Dispose();   // moves a documents list still inside the commit payload into its log
        string payload = index.Index.GetInfo().Payload ?? throw new InvalidDataException($"No documents log is named by the index in {directory}");
        string relocated = RewriteLog(engineDirectory, payload, from, to);
        using (SeforimIndexWriter writer = index.Index.OpenWriter(0)) writer.Commit(relocated);
        // named by the folders as given: the engine's form loses the leading "\\\\" of a network path
        foreach (string path in paths)
            if (Moved(path, from, to) is not null)
            {
                string rest = path[from.Length..].Replace('/', '\\');
                MoveSidecar(directory, fromFolder.TrimEnd('\\') + rest, toFolder.TrimEnd('\\') + rest);
            }
        return true;
    }

    /// <summary><paramref name="path"/> (engine form) under <paramref name="to"/> instead of <paramref name="from"/>; null when it is not under it.</summary>
    internal static string? Moved(string path, string from, string to) =>
        path.StartsWith(from, StringComparison.OrdinalIgnoreCase) && path.Length > from.Length && path[from.Length] == '/' ? to + path[from.Length..] : null;

    /// <summary>Writes the documents log (the engine binding's UserSpaceIndex.cs, Registry: a JSON line per document, the last one of a path
    /// counts) anew with the paths moved, and returns the commit payload that names it. The old log stays: the index names it until the commit.</summary>
    private static string RewriteLog(string engineDirectory, string payload, string from, string to)
    {
        using JsonDocument named = JsonDocument.Parse(payload);
        string oldLog = named.RootElement.GetProperty("documents").GetString()!;
        long left = named.RootElement.GetProperty("length").GetInt64();
        string newLog = "documents-" + Guid.NewGuid().ToString("N") + ".log";
        using var output = new FileStream(Path.Combine(engineDirectory, newLog), FileMode.CreateNew, FileAccess.Write);
        using var input = new StreamReader(Path.Combine(engineDirectory, oldLog));
        var line = new ArrayBufferWriter<byte>();
        while (left > 0)
        {
            string text = input.ReadLine() ?? throw new InvalidDataException("The documents log is shorter than the index says.");
            left -= System.Text.Encoding.UTF8.GetByteCount(text) + 1;
            using JsonDocument document = JsonDocument.Parse(text);
            line.Clear();
            using (var writer = new Utf8JsonWriter(line))
            {
                writer.WriteStartObject();
                foreach (JsonProperty property in document.RootElement.EnumerateObject())
                    if (property.NameEquals("path")) writer.WriteString("path", Moved(property.Value.GetString()!, from, to) ?? property.Value.GetString());
                    else property.WriteTo(writer);
                writer.WriteEndObject();
            }
            output.Write(line.WrittenSpan);
            output.WriteByte((byte)'\n');
        }
        output.Flush(flushToDisk: true);
        return "{\"documents\":\"" + newLog + "\",\"length\":" + output.Length.ToString(CultureInfo.InvariantCulture) + "}";
    }

    /// <summary>A file's kept FastDocView index is found by the file's path: moved along, so the file is not indexed again when a hit of it is shown.</summary>
    private static void MoveSidecar(string directory, string oldPath, string newPath)
    {
        string from = UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(directory, oldPath);
        string to = UserSpaceFolderIndexPaths.FastDocViewSidecarDirectory(directory, newPath);
        if (from == to || !Directory.Exists(from) || Directory.Exists(to)) return;
        try
        {
            Directory.Move(from, to);
            string oldFile = Path.Combine(to, Path.GetFileName(new WordIndexPolicy { CacheDirectory = to }.IndexPathFor(oldPath)));
            string newFile = new WordIndexPolicy { CacheDirectory = to }.IndexPathFor(newPath);
            if (File.Exists(oldFile)) File.Move(oldFile, newFile);
            // the record beside it names the document at its old path, and FastDocView drops the index of a document that is gone
            foreach (string file in Directory.EnumerateFiles(to)) if (file != newFile) File.Delete(file);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            HandledErrorLog.Report($"Folder index import: the kept FastDocView index of {newPath} is made again when it is needed", e);
        }
    }
}
