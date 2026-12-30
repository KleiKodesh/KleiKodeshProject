#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>
/// Undo and redo of the page's file commands, as in Explorer (Windows offers its own to no other program). Every command is kept as what
/// Windows says it did; undoing does the opposite of that, which is a command again and so what redo takes back. On one thread.
/// </summary>
public static class ExplorerHistory
{
    private const int Kept = 50;
    private static readonly List<List<ExplorerChange>> Undo = new(), Redo = new();

    /// <summary>A command was done. One that cannot be taken back is kept too, empty: undo says so, and does not undo an older one in its place.</summary>
    internal static void Done(ExplorerOperationSink sink)
    {
        if (sink.Changes.Count == 0 && !sink.HasLasting) return;
        Redo.Clear();
        Push(Undo, sink);
    }

    private static void Push(List<List<ExplorerChange>> to, ExplorerOperationSink sink)
    {
        to.Add(sink.HasLasting ? new List<ExplorerChange>() : sink.Changes);
        if (to.Count > Kept) to.RemoveAt(0);
    }

    /// <summary>"" when done, else "nothing" (left to undo), "cannot" (it cannot be taken back), "stopped" (by the user).</summary>
    public static string Back(bool redo, nint owner)
    {
        var (from, to) = redo ? (Redo, Undo) : (Undo, Redo);
        if (from.Count == 0) return "nothing";
        var changes = from[from.Count - 1];
        // Deleted for good, or moved on since by another program.
        if (changes.Count == 0 || changes.Any(c => !ExplorerOperationSink.Exists(c.To))) { from.RemoveAt(from.Count - 1); return "cannot"; }
        using var sink = ExplorerFileOperations.Opposite(changes, owner, out bool finished);
        if (sink.Changes.Count == 0 && !sink.HasLasting) return finished ? "cannot" : "stopped";
        from.RemoveAt(from.Count - 1);
        Push(to, sink);
        return finished ? "" : "stopped";
    }
}
