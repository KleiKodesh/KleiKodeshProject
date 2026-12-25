#nullable enable
using System;
using System.IO;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// The Windows read-only mark on a PDF the viewer saves into. A marked file is never written on the
/// app's own decision: the save is refused with <see cref="Error"/>, the page asks the reader, and only
/// their yes (<c>clearReadOnly</c>) takes the mark off. A save that then fails puts it back.
/// </summary>
public static class PdfReadOnlyMark
{
    /// <summary>The reply the page recognises (bridge.ts PDF_READ_ONLY).</summary>
    public const string Error = "read-only";

    public static bool IsSet(string? path)
    {
        try { return !string.IsNullOrWhiteSpace(path) && File.Exists(path) && (File.GetAttributes(path!) & FileAttributes.ReadOnly) != 0; }
        catch { return false; }
    }

    /// <summary>Runs <paramref name="write"/> (null = written, else an error) on a file that may be marked read-only.</summary>
    public static string? Write(string? path, bool clearReadOnly, Func<string?> write)
    {
        if (!IsSet(path)) return write();
        if (!clearReadOnly) return Error;
        try { File.SetAttributes(path!, File.GetAttributes(path!) & ~FileAttributes.ReadOnly); }
        catch (Exception ex) { return ex.Message; }
        bool written = false;
        try
        {
            string? error = write();
            written = error == null;
            return error;
        }
        finally
        {
            if (!written)
                try { File.SetAttributes(path!, File.GetAttributes(path!) | FileAttributes.ReadOnly); } catch { /* the write's own error is the one to report */ }
        }
    }

    /// <summary>The name Save As suggests: the Save dialog refuses a read-only file's name, so for one
    /// the first free "name (2).pdf" is given instead. Any other name comes back as it is.</summary>
    public static string? SuggestName(string? folder, string? name)
    {
        try
        {
            if (string.IsNullOrEmpty(folder) || string.IsNullOrEmpty(name) || !IsSet(Path.Combine(folder!, name!))) return name;
            for (int i = 2; ; i++)
            {
                string free = Path.GetFileNameWithoutExtension(name) + " (" + i + ")" + Path.GetExtension(name);
                if (!File.Exists(Path.Combine(folder!, free))) return free;
            }
        }
        catch (ArgumentException) { return name; } // characters no path can hold: the dialog deals with them
    }
}
