using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// PDF files PDFium keeps open between calls (the folder search's snippets and page images ask for pages of the same few books
/// in quick succession; opening a big book costs PDFium a few hundred ms). Each file is read only where PDFium needs it
/// (FPDF_LoadCustomDocument). A file not used for <see cref="IdleMs"/>, or changed on disk, is closed; at most
/// <see cref="MaxOpen"/> stay open. Everything runs under <see cref="PdfiumTextExtractor.Gate"/>.
/// Speed: a big book is never read whole (the read callback asks only for what PDFium needs), and the 0.3-0.5 s open is paid once
/// per book, not per call (see vue-frontend/src/features/user-space/README.md "PDF results").
/// </summary>
internal static class PdfiumOpenFiles
{
    private const int MaxOpen = 4;
    private const int IdleMs = 30_000;

    private sealed unsafe class OpenFile(SafeFileHandle file, GCHandle handle, PdfiumNative.FileAccess* access, nint document, long length, DateTime written)
    {
        public readonly SafeFileHandle File = file;
        public readonly GCHandle Handle = handle;
        public readonly PdfiumNative.FileAccess* Access = access;
        public readonly nint Document = document;
        public readonly long Length = length;
        public readonly DateTime Written = written;
        public long LastUsed = Environment.TickCount64;
    }

    private static readonly Dictionary<string, OpenFile> Open = new(StringComparer.OrdinalIgnoreCase);
    private static Timer? _idleTimer;

    /// <summary>Runs <paramref name="read"/> on the file's open document, under the PDFium lock. Throws IOException /
    /// UnauthorizedAccessException when the file cannot be opened, InvalidDataException when PDFium cannot read it.</summary>
    public static T Use<T>(string path, Func<nint, T> read)
    {
        lock (PdfiumTextExtractor.Gate)
        {
            OpenFile file = Get(path);
            file.LastUsed = Environment.TickCount64;
            return read(file.Document);
        }
    }

    /// <summary>Opens the files (the first few) ahead of the calls that will read them.</summary>
    public static void Warm(IEnumerable<string> paths)
    {
        foreach (string path in paths.Take(MaxOpen))
        {
            try { Use(path, _ => 0); }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or InvalidDataException or DllNotFoundException)
            {
                Common.HandledErrorLog.Report($"PDF {path} could not be opened ahead of its page images", exception);
            }
        }
    }

    private static OpenFile Get(string path)
    {
        var info = new FileInfo(path);
        if (Open.TryGetValue(path, out OpenFile? file))
        {
            info.Refresh();
            if (info.Exists && info.Length == file.Length && info.LastWriteTimeUtc == file.Written) return file;
            Close(path, file);   // changed on disk since it was opened
        }
        if (Open.Count >= MaxOpen)
        {
            var oldest = Open.MinBy(f => f.Value.LastUsed);
            Close(oldest.Key, oldest.Value);
        }
        file = OpenNew(path, info);
        Open[path] = file;
        _idleTimer ??= new Timer(_ => CloseIdle(), null, IdleMs, IdleMs);
        return file;
    }

    private static unsafe OpenFile OpenNew(string path, FileInfo info)
    {
        var handleFile = System.IO.File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, FileOptions.RandomAccess);
        long length = RandomAccess.GetLength(handleFile);
        if (length > uint.MaxValue) { handleFile.Dispose(); throw new InvalidDataException("The PDF is larger than PDFium reads (4 GB)."); }
        var handle = GCHandle.Alloc(handleFile);
        var access = (PdfiumNative.FileAccess*)NativeMemory.Alloc((nuint)sizeof(PdfiumNative.FileAccess));
        access->FileLength = (uint)length;
        access->GetBlock = &ReadBlock;
        access->Param = GCHandle.ToIntPtr(handle);
        PdfiumTextExtractor.EnsureInitialised();
        nint document = PdfiumNative.LoadCustomDocument(access, null);
        if (document == 0)
        {
            uint error = PdfiumNative.GetLastError();
            NativeMemory.Free(access);
            handle.Free();
            handleFile.Dispose();
            throw new InvalidDataException($"PDFium could not open the PDF: {PdfiumNative.ErrorText(error)}");
        }
        return new OpenFile(handleFile, handle, access, document, length, info.LastWriteTimeUtc);
    }

    private static unsafe void Close(string path, OpenFile file)
    {
        Open.Remove(path);
        PdfiumNative.CloseDocument(file.Document);
        NativeMemory.Free(file.Access);
        file.Handle.Free();
        file.File.Dispose();
    }

    private static void CloseIdle()
    {
        lock (PdfiumTextExtractor.Gate)
        {
            long now = Environment.TickCount64;
            foreach (var (path, file) in Open.ToList())
                if (now - file.LastUsed >= IdleMs) Close(path, file);
            if (Open.Count == 0) { _idleTimer?.Dispose(); _idleTimer = null; }
        }
    }

    /// <summary>PDFium's file read (FPDF_FILEACCESS.m_GetBlock): non-zero on success.</summary>
    [UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
    private static unsafe int ReadBlock(nint param, uint position, byte* buffer, uint size)
    {
        try
        {
            var file = (SafeFileHandle)GCHandle.FromIntPtr(param).Target!;
            var span = new Span<byte>(buffer, (int)size);
            long offset = position;
            while (span.Length > 0)
            {
                int got = RandomAccess.Read(file, span, offset);
                if (got <= 0) return 0;
                span = span[got..];
                offset += got;
            }
            return 1;
        }
        // nothing may escape into PDFium: a failed read is PDFium's "no data"
        catch (Exception) { return 0; }
    }
}
