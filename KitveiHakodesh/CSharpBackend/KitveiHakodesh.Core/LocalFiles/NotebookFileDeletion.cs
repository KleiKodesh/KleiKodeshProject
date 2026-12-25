#nullable enable
using System;
using System.IO;
using System.Runtime.InteropServices;
using FastDocView.Docx;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// Deletes a notebook's .docx: to the user's Recycle Bin or for good. Runs in the user's own process (the host app; in dev
/// the service), never in the Windows service: LocalSystem has its own Recycle Bin. The catalog folders the notebook leaves
/// empty go too, up to the notebooks folder, which stays.
/// </summary>
public static class NotebookFileDeletion
{
    /// <summary>The file is open in another program (Word).</summary>
    public const string Busy = "busy";
    /// <summary>The file's drive has no Recycle Bin (a USB stick, a network folder): only deleting for good is possible there.</summary>
    public const string NoRecycleBin = "noRecycleBin";

    /// <summary>The user answered No to Windows' own question (the Recycle Bin has no room for it): nothing was deleted.</summary>
    public const string Cancelled = "cancelled";

    /// <summary>Null when the file is gone, else <see cref="Busy"/>, <see cref="NoRecycleBin"/>, <see cref="Cancelled"/> or the error's message.</summary>
    public static string? Delete(string? notebooksFolder, string? filePath, bool permanent)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(notebooksFolder) || string.IsNullOrWhiteSpace(filePath)) return "No notebook to delete.";
            string folder = Path.GetFullPath(notebooksFolder!).TrimEnd('\\', '/');
            string path = Path.GetFullPath(filePath!);
            // only a notebook: a .docx under the notebooks folder
            if (!path.StartsWith(folder + "\\", StringComparison.OrdinalIgnoreCase)
                || !string.Equals(Path.GetExtension(path), ".docx", StringComparison.OrdinalIgnoreCase))
                return "Not a notebook: " + path;
            // missing because a save was cut short: it would come back at its next opening, so it is put back and deleted as any other
            DocxSetAside.PutBack(path);
            if (!File.Exists(path)) return null;
            bool onNetworkShare = path.StartsWith(@"\\", StringComparison.Ordinal);
            if (!permanent && (onNetworkShare || new DriveInfo(Path.GetPathRoot(path)!).DriveType != DriveType.Fixed)) return NoRecycleBin;
            if (IsHeldOpen(path)) return Busy;

            if (permanent) File.Delete(path);
            else
            {
                int error = MoveToRecycleBin(path, out bool aborted);
                if (File.Exists(path)) return (aborted || error is 1223 or 0x75) ? Cancelled : "The file was not moved to the Recycle Bin (" + error + ").";
            }
            // what its saves left beside it: nothing of a deleted notebook comes back, and its folder can go. An original a save could not delete goes
            // where the notebook went, for who knows whether it was a good save. A version kept for the user is a document of his own, which he did not delete
            foreach (string left in DocxSetAside.FilesOf(path))
            {
                if (DocxSetAside.IsKept(left)) continue;
                try
                {
                    if (permanent || left.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase)) File.Delete(left);
                    else if (MoveToRecycleBin(left, out _) is var error && File.Exists(left)) throw new IOException("not moved to the Recycle Bin (" + error + ")");
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException) { Console.Error.WriteLine("[Notebooks] left beside a deleted notebook: " + left + ": " + ex.Message); }
            }
            RemoveEmptyFolders(Path.GetDirectoryName(path), folder);
            return null;
        }
        catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is ArgumentException || ex is NotSupportedException)
        {
            return ex.Message;
        }
    }

    /// <summary>Held by another program for half a second: our own reads of the file (a window, an index scan) are shorter.</summary>
    private static bool IsHeldOpen(string path)
    {
        for (int attempt = 0; ; attempt++)
        {
            try { using (new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None)) return false; }
            catch (IOException) when (File.Exists(path))
            {
                if (attempt == 5) return true;
                System.Threading.Thread.Sleep(100);
            }
        }
    }

    private static void RemoveEmptyFolders(string? directory, string notebooksFolder)
    {
        while (directory != null && directory.Length > notebooksFolder.Length)
        {
            try
            {
                // a linked folder (junction): deleting it would take away the link, with whatever is behind it
                if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0) return;
                Directory.Delete(directory, recursive: false);
            }
            catch (IOException) { return; }                     // not empty, or in use
            catch (UnauthorizedAccessException) { return; }
            directory = Path.GetDirectoryName(directory);
        }
    }

    private const uint FO_DELETE = 3;
    private const ushort FOF_SILENT = 0x0004, FOF_NOCONFIRMATION = 0x0010, FOF_ALLOWUNDO = 0x0040, FOF_NOERRORUI = 0x0400,
                         FOF_WANTNUKEWARNING = 0x4000; // asks when Windows would delete it for good instead (no room in the bin)

    /// <summary>
    /// SHFileOperationW. SHFILEOPSTRUCTW is packed to 1 byte in 32-bit processes only (shellapi.h), and the Word add-in may
    /// be one: its fields are written at their offsets instead of through a struct of one layout.
    /// </summary>
    private static int MoveToRecycleBin(string path, out bool aborted)
    {
        int pointer = IntPtr.Size;
        bool is64Bit = pointer == 8;
        IntPtr from = Marshal.StringToHGlobalUni(path + "\0");  // a list: ends with two nulls
        IntPtr operation = Marshal.AllocHGlobal(64);
        try
        {
            for (int at = 0; at < 64; at += 8) Marshal.WriteInt64(operation, at, 0);
            Marshal.WriteIntPtr(operation, 0, OwnForegroundWindow());                // hwnd: Windows' question stands over it
            Marshal.WriteInt32(operation, pointer, (int)FO_DELETE);                 // wFunc, after hwnd
            Marshal.WriteIntPtr(operation, is64Bit ? 16 : 8, from);                  // pFrom
            Marshal.WriteInt16(operation, is64Bit ? 32 : 16,                         // fFlags, after pTo
                unchecked((short)(FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI | FOF_WANTNUKEWARNING)));
            int error = SHFileOperationW(operation);
            aborted = Marshal.ReadInt32(operation, is64Bit ? 36 : 18) != 0;          // fAnyOperationsAborted
            return error;
        }
        finally
        {
            Marshal.FreeHGlobal(operation);
            Marshal.FreeHGlobal(from);
        }
    }

    /// <summary>The foreground window when it is this process's, else none.</summary>
    private static IntPtr OwnForegroundWindow()
    {
        IntPtr window = GetForegroundWindow();
        if (window == IntPtr.Zero) return IntPtr.Zero;
        GetWindowThreadProcessId(window, out uint processId);
        using (var current = System.Diagnostics.Process.GetCurrentProcess()) return processId == (uint)current.Id ? window : IntPtr.Zero;
    }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHFileOperationW(IntPtr operation);
}
