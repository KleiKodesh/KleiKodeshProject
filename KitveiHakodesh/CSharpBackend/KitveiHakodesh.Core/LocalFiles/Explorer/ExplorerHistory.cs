#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>
/// Undo and redo of the page's file commands, as in Explorer (Windows offers its own to no other program). Every command is kept as what
/// Windows says it did; undoing does the opposite of that, which is a command again and so what redo takes back.
/// </summary>
public static class ExplorerHistory
{
    private const int Kept = 50, LookMs = 5_000;
    private static readonly List<List<ExplorerChange>> Undo = new(), Redo = new();   // locked by Undo

    /// <summary>A command was done. One that cannot be taken back is kept too, empty: undo says so, and does not undo an older one in its place.</summary>
    internal static void Done(ExplorerOperationSink sink)
    {
        if (sink.Changes.Count > 0 || sink.HasLasting) Done(sink.HasLasting ? new() : sink.Changes);
    }

    /// <summary>A command of Windows' own menu changed files, without telling what.</summary>
    public static void DoneElsewhere() => Done(new List<ExplorerChange>());

    private static void Done(List<ExplorerChange> changes) { lock (Undo) { Redo.Clear(); Push(Undo, changes); } }

    private static void Push(List<List<ExplorerChange>> to, List<ExplorerChange> changes)
    {
        to.Add(changes);
        if (to.Count > Kept) to.RemoveAt(0);
    }

    /// <summary>"" when done, else "nothing" (left to undo), "cannot" (it cannot be taken back), "stopped" (by the user), or, unless
    /// <paramref name="sure"/>, "holdsOther": a folder that would be deleted holds files the page does not show.</summary>
    public static string Back(bool redo, bool sure, nint owner)
    {
        var (from, to) = redo ? (Redo, Undo) : (Undo, Redo);
        List<ExplorerChange> changes;
        lock (Undo)
        {
            if (from.Count == 0) return "nothing";
            changes = from[from.Count - 1];
            from.RemoveAt(from.Count - 1);
        }
        // Deleted for good, or moved on since by another program.
        if (changes.Count == 0 || changes.Any(c => !ExplorerOperationSink.Exists(c.To))) return "cannot";
        if (!sure && ExplorerFileOperations.HoldsOtherFiles(changes.Where(c => c.From == null).Select(c => c.To).ToList(), LookMs) != "no")
        {
            lock (Undo) Push(from, changes);
            return "holdsOther";
        }
        ExplorerFolderWatch.Release(changes.Select(c => c.To));
        ExplorerOperationSink sink;
        bool finished;
        try { sink = ExplorerFileOperations.Opposite(changes, owner, out finished); }
        // Where it came from is gone too. Nothing was begun.
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or System.Runtime.InteropServices.COMException) { return "cannot"; }
        using (sink)
        {
            // Stopped in the middle: what was not taken back can still be.
            var left = changes.Where(c => !sink.Handled.Contains(c.To) && ExplorerOperationSink.Exists(c.To)).ToList();
            lock (Undo)
            {
                if (left.Count > 0) Push(from, left);
                if (sink.Changes.Count > 0 || sink.HasLasting) Push(to, sink.HasLasting ? new() : sink.Changes);
            }
            return finished ? "" : "stopped";
        }
    }
}
