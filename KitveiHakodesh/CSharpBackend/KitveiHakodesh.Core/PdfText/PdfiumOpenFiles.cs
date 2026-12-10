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
    /// <summary>How often idle files are looked for: a file closes at most this long after its <see cref="IdleMs"/>.</summary>
    private const int IdleCheckMs = 5_000;

    internal sealed unsafe class OpenFile(SafeFileHandle file, GCHandle handle, PdfiumNative.FileAccess* access, nint document, long length, DateTime written)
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

    /// <summary>The last exception the read callback swallowed (nothing may escape into PDFium); reported in full after the
    /// native call that caused it. Under <see cref="PdfiumTextExtractor.Gate"/>.</summary>
    private static Exception? _readError;

    /// <summary>Runs <paramref name="read"/> on the file's open document, under the PDFium lock. Throws IOException /
    /// UnauthorizedAccessException when the file cannot be opened, InvalidDataException when PDFium cannot read it.</summary>
    public static T Use<T>(string path, Func<nint, T> read)
    {
        lock (PdfiumTextExtractor.Gate)
        {
            try
            {
                OpenFile file = Get(path);
                file.LastUsed = Environment.TickCount64;
                return read(file.Document);
            }
            finally { ReportReadError(path); }
        }
    }

    /// <summary>As <see cref="Use"/>, for a one-off read (a file's outline, read once per version): a file already open is read
    /// there; else it is opened, read and closed at once, so it takes none of the <see cref="MaxOpen"/> places the page images
    /// keep their books in.</summary>
    public static T UseOnce<T>(string path, Func<nint, T> read)
    {
        lock (PdfiumTextExtractor.Gate)
        {
            try
            {
                var info = new FileInfo(path);
                if (Open.TryGetValue(path, out OpenFile? open) && info.Exists && info.Length == open.Length && info.LastWriteTimeUtc == open.Written)
                {
                    open.LastUsed = Environment.TickCount64;
                    return read(open.Document);
                }
                OpenFile file = OpenNew(path, info);
                try { return read(file.Document); }
                finally { Release(file); }
            }
            finally { ReportReadError(path); }
        }
    }

    /// <summary>Closes the file now if it is open (a temporary copy about to be deleted: it must not hold one of the
    /// <see cref="MaxOpen"/> places until it goes idle).</summary>
    public static void Forget(string path)
    {
        lock (PdfiumTextExtractor.Gate)
        {
            if (Open.TryGetValue(path, out OpenFile? file)) Close(path, file);
        }
    }

    /// <summary>A document opened for one long read of its own (a folder index's page texts): not among the files kept open, read
    /// from the file only where PDFium needs it, and closed by <see cref="Dispose"/>. The caller takes
    /// <see cref="PdfiumTextExtractor.Gate"/> around each call on <see cref="Document"/> (one page per turn) and then
    /// <see cref="ReportReadErrors"/> under it.</summary>
    internal sealed class OwnedDocument : IDisposable
    {
        private readonly OpenFile _file;
        private readonly string _path;
        private int _closed;
        internal OwnedDocument(OpenFile file, string path) { _file = file; _path = path; }
        public nint Document => _file.Document;
        /// <summary>Reports what the read callback swallowed during the last call; under the lock.</summary>
        public void ReportReadErrors() => ReportReadError(_path);
        public void Dispose()
        {
            if (Interlocked.Exchange(ref _closed, 1) == 1) return;
            lock (PdfiumTextExtractor.Gate)
            {
                Release(_file);
                ReportReadError(_path);
            }
        }
    }

    /// <summary>Opens <paramref name="path"/> as an <see cref="OwnedDocument"/>. Throws as <see cref="Use"/>.</summary>
    public static OwnedDocument OpenOwned(string path)
    {
        lock (PdfiumTextExtractor.Gate)
        {
            try { return new OwnedDocument(OpenNew(path, new FileInfo(path)), path); }
            finally { ReportReadError(path); }
        }
    }

    private static void ReportReadError(string path)
    {
        if (_readError is not { } error) return;
        _readError = null;
        Common.HandledErrorLog.Report($"PDF {path}: reading the file for PDFium failed", error);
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
        _idleTimer ??= new Timer(_ => CloseIdle(), null, IdleCheckMs, IdleCheckMs);
        return file;
    }

    private static unsafe OpenFile OpenNew(string path, FileInfo info)
    {
        PdfiumTextExtractor.EnsureInitialised();   // first: a missing DLL throws before anything is held
        var handleFile = System.IO.File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, FileOptions.RandomAccess);
        GCHandle handle = default;
        PdfiumNative.FileAccess* access = null;
        try
        {
            long length = RandomAccess.GetLength(handleFile);
            if (length > uint.MaxValue) throw new InvalidDataException("The PDF is larger than PDFium reads (4 GB).");
            handle = GCHandle.Alloc(handleFile);
            access = (PdfiumNative.FileAccess*)NativeMemory.Alloc((nuint)sizeof(PdfiumNative.FileAccess));
            access->FileLength = (uint)length;
            access->GetBlock = &ReadBlock;
            access->Param = GCHandle.ToIntPtr(handle);
            nint document = PdfiumNative.LoadCustomDocument(access, null);
            if (document == 0)
                throw new InvalidDataException($"PDFium could not open the PDF: {PdfiumNative.ErrorText(PdfiumNative.GetLastError())}");
            return new OpenFile(handleFile, handle, access, document, length, info.LastWriteTimeUtc);
        }
        catch
        {
            if (access != null) NativeMemory.Free(access);
            if (handle.IsAllocated) handle.Free();
            handleFile.Dispose();
            throw;
        }
    }

    private static void Close(string path, OpenFile file)
    {
        Open.Remove(path);
        Release(file);
    }

    private static unsafe void Release(OpenFile file)
    {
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
        // nothing may escape into PDFium: a failed read is PDFium's "no data", reported after the call (ReportReadError)
        catch (Exception exception) { _readError = exception; return 0; }
    }
}
