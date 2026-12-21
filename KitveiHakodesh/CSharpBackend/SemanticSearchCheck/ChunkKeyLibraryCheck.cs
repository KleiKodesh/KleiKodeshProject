using KitveiHakodesh.Core.SemanticSearch;

/// <summary>The real seforim.db as the app reads it for the C# semantic port (<see cref="SeforimDbChunkKeyLibrary"/>:
/// a book's rows, whole or a window of them, read from the database as asked).</summary>
internal static class ChunkKeyLibraryCheck
{
    public static int Run(string db, string refExe, string storePath)
    {
        using var library = new SeforimDbChunkKeyLibrary(db);
        var info = new FileInfo(db);
        return ChunkKeyParityCheck.RunLibrary(library, refExe, storePath, $"{info.Length}:{info.LastWriteTimeUtc.Ticks}");
    }
}
