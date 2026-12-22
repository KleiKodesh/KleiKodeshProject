using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// Where the folder indexes live and how a path is spelled for them. Everything is beside the app
/// (<see cref="AppFileLocator.DataRoot"/>\UserSpaceIndexes), one subfolder per indexed folder, named by a hash of the folder's
/// path: the engine's index, the kept FastDocView sidecars of its files and a small meta file naming the folder.
/// Paths are compared and stored in ONE form: the file system's real casing (<see cref="RealCasing"/>), then the engine's stored
/// form (<see cref="UserSpaceIndex.NormalizePath"/>) - the engine's path filter is case-sensitive.
/// </summary>
public static class UserSpaceFolderIndexPaths
{
    public static string IndexesRoot => TestIndexesRoot ?? Path.Combine(AppFileLocator.DataRoot, "UserSpaceIndexes");

    /// <summary>Selftests: the folder indexes' folder instead of the one beside the app.</summary>
    internal static string? TestIndexesRoot;

    /// <summary>The folder index's own directory (everything of one indexed folder is under it).</summary>
    public static string DirectoryOf(string root, string folder) => Path.Combine(root, Hash(folder));

    public static string EngineDirectory(string indexDirectory) => Path.Combine(indexDirectory, "engine");

    public static string MetaFile(string indexDirectory) => Path.Combine(indexDirectory, "folder-index.json");

    /// <summary>The FastDocView sidecar directory of ONE file: one directory per file, because FastDocView trims every sidecar
    /// directory it writes to (LRU, 500 files / 16 MB): a directory holding a single sidecar is never trimmed.</summary>
    public static string FastDocViewSidecarDirectory(string indexDirectory, string filePath) =>
        Path.Combine(indexDirectory, "FastDocViewSidecars", Hash(filePath));

    /// <summary>The path as the engine stores it (separators '/', case kept).</summary>
    public static string EngineForm(string realCasingPath) => UserSpaceIndex.NormalizePath(realCasingPath);

    /// <summary>The engine's stored form back to a Windows path.</summary>
    public static string WindowsForm(string enginePath) =>
        // a folder on a drive kept by identity is stored under its letter-free alias "\\?\Volume{GUID}\..." ("?/Volume{GUID}/...")
        enginePath.StartsWith("?/", StringComparison.Ordinal) ? "\\\\" + enginePath.Replace('/', '\\') : enginePath.Replace('/', '\\');

    /// <summary>Full path, no trailing separator, every existing segment in the file system's own casing (the drive letter upper
    /// case). Segments that do not exist are kept as given.</summary>
    public static string RealCasing(string path)
    {
        string full = Path.GetFullPath(path).TrimEnd('\\', '/');
        string? root = Path.GetPathRoot(full);
        if (string.IsNullOrEmpty(root)) return full;
        string current = root.Length >= 2 && root[1] == ':' ? char.ToUpperInvariant(root[0]) + root.Substring(1) : root;
        foreach (string segment in full.Substring(root.Length).Split('\\', StringSplitOptions.RemoveEmptyEntries))
        {
            string? real = null;
            try
            {
                if (Directory.Exists(current))
                    real = new DirectoryInfo(current).EnumerateFileSystemInfos(segment).FirstOrDefault()?.Name;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                HandledErrorLog.Report($"Folder index: could not read the casing of {segment} in {current}", e);
            }
            current = Path.Combine(current, real ?? segment);
        }
        return current.TrimEnd('\\', '/');
    }

    /// <summary>True when <paramref name="path"/> is <paramref name="folder"/> or under it (Windows rules: case-insensitive).</summary>
    public static bool IsSameOrUnder(string path, string folder) => UserSpaceFolderTextSearch.IsSameOrUnder(path, folder);

    private static string Hash(string path) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(path).TrimEnd('\\', '/').ToUpperInvariant())))[..24].ToLowerInvariant();
}
