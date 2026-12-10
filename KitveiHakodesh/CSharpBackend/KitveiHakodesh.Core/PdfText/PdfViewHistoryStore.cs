using System.Text.Json;
using System.Text.Json.Nodes;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>A <see cref="PdfViewHistoryStore"/> request: the PDF's fingerprint and, for a save, the properties to merge (a JSON object).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfViewHistoryArgs
{
    public string Fingerprint { get; set; } = "";
    public string? Properties { get; set; }
}

/// <summary>
/// Where each PDF was left (page, zoom, scroll, rotation, modes, side panel - the reader's view history, as PDF.js's own
/// ViewHistory keeps it), saved in the service beside the app (<c>PdfViewHistory\history.json</c>), so every window, the
/// desktop app and the Word add-in reopen a file at the same place. Keyed by the PDF's fingerprint; the
/// <see cref="MaxFiles"/> most recently used files are kept. The properties are the reader's (a JSON object), stored as
/// they come and merged per name.
/// </summary>
public static class PdfViewHistoryStore
{
    private const int MaxFiles = 200;
    private static readonly object Lock = new();
    private static string FilePath => AppFileLocator.ResolveWritablePath(Path.Combine("PdfViewHistory", "history.json"));

    /// <summary>The file's stored properties as a JSON object, or null when none are stored.</summary>
    public static string? Get(string fingerprint)
    {
        lock (Lock)
        {
            JsonArray files = Read();
            return Find(files, fingerprint)?.ToJsonString();
        }
    }

    /// <summary>Merges <paramref name="propertiesJson"/> (a JSON object) into the file's entry, which becomes the most
    /// recent; the oldest files beyond <see cref="MaxFiles"/> are dropped.</summary>
    public static void Set(string fingerprint, string propertiesJson)
    {
        if (string.IsNullOrEmpty(fingerprint)) throw new ArgumentException("A fingerprint is required.", nameof(fingerprint));
        if (JsonNode.Parse(propertiesJson) is not JsonObject properties) throw new ArgumentException("The properties must be a JSON object.", nameof(propertiesJson));
        lock (Lock)
        {
            JsonArray files = Read();
            JsonObject? entry = Find(files, fingerprint);
            if (entry is not null) files.Remove(entry);
            entry ??= new JsonObject { ["fingerprint"] = fingerprint };
            foreach (var (name, value) in properties.ToList())
            {
                properties.Remove(name);
                entry[name] = value;
            }
            files.Add((JsonNode)entry);   // the JsonNode overload: the generic one is not AOT-safe
            while (files.Count > MaxFiles) files.RemoveAt(0);
            Write(files);
        }
    }

    private static JsonObject? Find(JsonArray files, string fingerprint) =>
        files.OfType<JsonObject>().FirstOrDefault(f => (string?)f["fingerprint"] == fingerprint);

    private static JsonArray Read()
    {
        string path = FilePath;
        if (!File.Exists(path)) return [];
        try
        {
            return JsonNode.Parse(File.ReadAllText(path)) as JsonArray ?? [];
        }
        catch (Exception ex) when (ex is JsonException or IOException)
        {
            HandledErrorLog.Report($"PDF view history {path}: unreadable, started anew", ex);
            return [];
        }
    }

    private static void Write(JsonArray files)
    {
        string path = FilePath;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temp = path + ".tmp";
        File.WriteAllText(temp, files.ToJsonString());
        File.Move(temp, path, overwrite: true);
    }
}
