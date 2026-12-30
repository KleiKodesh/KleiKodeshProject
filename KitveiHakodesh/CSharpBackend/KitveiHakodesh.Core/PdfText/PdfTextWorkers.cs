using System.Diagnostics;
using System.Runtime.InteropServices;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.UserSpace;

namespace KitveiHakodesh.Core.PdfText;

/// <summary>
/// Page texts of PDFs read in helper processes, several at once (a folder index's PDFs). PDFium is one engine per process and
/// not thread-safe (<see cref="PdfiumTextExtractor"/> reads one page at a time under one lock), so reading PDFs side by side
/// needs a PDFium per process: each helper is this program again, started with <see cref="WorkerArgument"/>, reading one PDF at
/// a time with the same <see cref="PdfiumTextExtractor.ExtractFile"/> (the same text, byte for byte) at idle CPU priority.
/// <list type="bullet">
/// <item><b>Who can.</b> Only a host whose Main answers <see cref="WorkerArgument"/> with <see cref="RunWorker"/> sets
/// <see cref="HostRunsWorkers"/>; elsewhere, on a machine of fewer than 4 logical CPUs, or when a helper cannot be started, the
/// PDFs are read in this process as before (<see cref="Parallelism"/> 1).</item>
/// <item><b>Protocol.</b> stdin / stdout, binary: request = probe pages + path; reply = the pages (UTF-16 as is, null kept) or
/// the error's kind and text, with the handled errors the helper reported meanwhile.</item>
/// <item><b>Stop.</b> A cancelled read kills its helper at once (it lets go of the file and the drive); a helper idle for
/// <see cref="IdleMs"/> is ended; one whose parent is gone ends at the end of its input.</item>
/// <item><b>Crash.</b> A helper that dies on a PDF (a PDFium crash no longer takes the app down) is replaced and the PDF read
/// once more; a second death is that PDF's failure.</item>
/// </list>
/// </summary>
public sealed partial class PdfTextWorkers : IDisposable
{
    /// <summary>The argument that makes this program a helper (<see cref="RunWorker"/>).</summary>
    public const string WorkerArgument = "--pdf-text-worker";

    /// <summary>Set by a host whose Main runs <see cref="RunWorker"/> for <see cref="WorkerArgument"/> (the service, the bench).</summary>
    public static bool HostRunsWorkers { get; set; }

    private const int IdleMs = 30_000;
    private const byte ReplyPages = 0, ReplyError = 1;
    private const byte ErrorInvalidData = 0, ErrorIo = 1, ErrorAccess = 2, ErrorOther = 3;

    private readonly object _gate = new();
    private readonly Stack<Worker> _idle = new();
    private readonly Timer _idleTimer;
    private bool _disposed;
    /// <summary>Set once a helper could not be started: the rest is read in this process.</summary>
    private volatile bool _broken;

    /// <summary>Helpers that run at once, the places shared with the other files read for the folder indexes
    /// (<see cref="UserSpaceFolderIndexReaders"/>); 1 = read in this process.</summary>
    public int Parallelism { get; }

    public PdfTextWorkers()
    {
        int helpers = UserSpaceFolderIndexReaders.Count;
        Parallelism = HostRunsWorkers && helpers >= 2 && HelperCommand(WorkerArgument) is not null ? helpers : 1;
        _idleTimer = new Timer(_ => EndIdle(), null, Timeout.Infinite, Timeout.Infinite);
    }

    /// <summary>As <see cref="PdfiumTextExtractor.ExtractFile"/> (the same result and exceptions), in a helper when there are
    /// helpers. Blocks until a helper is free. Cancelling kills the helper reading this PDF.</summary>
    public string?[] ExtractFile(string path, int probePages, CancellationToken cancel)
    {
        UserSpaceFolderIndexReaders.Free.Wait(cancel);
        try
        {
            if (Parallelism == 1 || _broken) return PdfiumTextExtractor.ExtractFile(path, probePages, cancel);
            for (int attempt = 0; ; attempt++)
            {
                cancel.ThrowIfCancellationRequested();
                Worker? worker = Take();
                if (worker is null) return PdfiumTextExtractor.ExtractFile(path, probePages, cancel);
                bool keep = false;
                try
                {
                    string?[] pages = worker.Extract(path, probePages, cancel);
                    keep = true;
                    return pages;
                }
                catch (WorkerFailedException) when (!cancel.IsCancellationRequested && attempt == 0) { }   // died: read once more on a new one
                catch (WorkerFailedException exception) when (!cancel.IsCancellationRequested)
                {
                    throw new InvalidDataException("The PDF reader stopped twice reading this file (its helper process ended).", exception);
                }
                catch (WorkerFailedException) { throw new OperationCanceledException(cancel); }
                catch (Exception exception) when (exception.InnerException is WorkerReport) { keep = true; throw; }   // the PDF's own error
                finally
                {
                    if (keep) Return(worker);
                    else worker.Kill();
                }
            }
        }
        finally { UserSpaceFolderIndexReaders.Free.Release(); }
    }

    private Worker? Take()
    {
        lock (_gate)
        {
            if (_disposed) throw new OperationCanceledException();
            if (_idle.Count > 0) return _idle.Pop();
        }
        try { return Worker.Start(HelperCommand(WorkerArgument)!); }
        catch (Exception exception)
        {
            _broken = true;
            HandledErrorLog.Report("PDF text: a helper process could not be started (PDFs are read in this process)", exception);
            return null;
        }
    }

    private void Return(Worker worker)
    {
        lock (_gate)
        {
            if (_disposed || worker.HasExited) { worker.Kill(); return; }
            worker.LastUsed = Environment.TickCount64;
            _idle.Push(worker);
            _idleTimer.Change(IdleMs, Timeout.Infinite);
        }
    }

    private void EndIdle()
    {
        lock (_gate)
        {
            if (_disposed) return;
            long now = Environment.TickCount64;
            var keep = _idle.Where(w => now - w.LastUsed < IdleMs).Reverse().ToList();
            foreach (Worker worker in _idle.Where(w => now - w.LastUsed >= IdleMs)) worker.End();
            _idle.Clear();
            foreach (Worker worker in keep) _idle.Push(worker);
            if (_idle.Count > 0) _idleTimer.Change(IdleMs, Timeout.Infinite);
        }
    }

    /// <summary>Ends the idle helpers; a read still running is cancelled by its own token (the caller's shutdown).</summary>
    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            foreach (Worker worker in _idle) worker.End();
            _idle.Clear();
        }
        _idleTimer.Dispose();
    }

    /// <summary>This program again, as a helper: its own exe, or "dotnet app.dll" when run through dotnet.</summary>
    internal static ProcessStartInfo? HelperCommand(string argument)
    {
        string? exe = Environment.ProcessPath;
        if (string.IsNullOrEmpty(exe)) return null;
        var start = new ProcessStartInfo(exe)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true,
            WorkingDirectory = AppContext.BaseDirectory,
        };
        if (string.Equals(Path.GetFileNameWithoutExtension(exe), "dotnet", StringComparison.OrdinalIgnoreCase))
        {
            string[] line = Environment.GetCommandLineArgs();   // [0] = the app's dll when run through dotnet
            string? dll = line.Length > 0 && line[0].EndsWith(".dll", StringComparison.OrdinalIgnoreCase) ? line[0] : null;
            if (dll is null) return null;
            start.ArgumentList.Add(dll);
        }
        start.ArgumentList.Add(argument);
        return start;
    }

    // ── the helper's side ──────────────────────────────────────────────────

    /// <summary>The helper's Main: reads requests from stdin until it ends, one PDF at a time, at idle priority: other programs come
    /// first. Not the OS background mode, which holds a process to about 40 MB of memory: PDFium needs 100-140 MB, and the page
    /// faults made the reading 11 times slower (60 PDFs with 4 helpers: 456 s against 30-40 s).</summary>
    public static int RunWorker()
    {
        SetPriorityClass(GetCurrentProcess(), IdlePriorityClass);
        var reports = new List<(string Where, string Text)>();
        HandledErrorLog.Sink = (where, exception) => { lock (reports) reports.Add((where, exception?.ToString() ?? "")); };
        using Stream input = Console.OpenStandardInput();
        using Stream output = Console.OpenStandardOutput();
        using var reader = new BinaryReader(input);
        using var writer = new BinaryWriter(new BufferedStream(output, 1 << 16));
        while (true)
        {
            int probePages;
            string path;
            try
            {
                probePages = reader.ReadInt32();
                path = ReadText(reader)!;
            }
            catch (EndOfStreamException) { return 0; }   // the parent closed the pipe (or is gone)
            string?[]? pages = null;
            Exception? failure = null;
            try { pages = PdfiumTextExtractor.ExtractFile(path, probePages); }
            catch (Exception exception) { failure = exception; }
            if (pages is not null)
            {
                writer.Write(ReplyPages);
                writer.Write(pages.Length);
                foreach (string? page in pages) WriteText(writer, page);
            }
            else
            {
                writer.Write(ReplyError);
                writer.Write(failure switch
                {
                    InvalidDataException => ErrorInvalidData,
                    IOException => ErrorIo,
                    UnauthorizedAccessException => ErrorAccess,
                    _ => ErrorOther,
                });
                WriteText(writer, failure!.Message);
                WriteText(writer, failure.ToString());
            }
            lock (reports)
            {
                writer.Write(reports.Count);
                foreach (var (where, text) in reports) { WriteText(writer, where); WriteText(writer, text); }
                reports.Clear();
            }
            writer.Flush();
        }
    }

    /// <summary>UTF-16 as is (a lone surrogate PDFium returns survives, which UTF-8 would not); -1 = null.</summary>
    internal static void WriteText(BinaryWriter writer, string? text)
    {
        if (text is null) { writer.Write(-1); return; }
        writer.Write(text.Length);
        writer.Write(MemoryMarshal.AsBytes(text.AsSpan()));
    }

    internal static string? ReadText(BinaryReader reader)
    {
        int length = reader.ReadInt32();
        if (length < 0) return null;
        byte[] bytes = reader.ReadBytes(checked(length * 2));
        if (bytes.Length != length * 2) throw new EndOfStreamException();
        return new string(MemoryMarshal.Cast<byte, char>(bytes));
    }

    // ── one helper process ────────────────────────────────────────────────

    /// <summary>The helper's pipe broke (it died or was killed).</summary>
    private sealed class WorkerFailedException(string message, Exception? inner = null) : Exception(message, inner);

    /// <summary>A handled error the helper reported, passed on as it was written there.</summary>
    private sealed class WorkerReport(string text) : Exception(text)
    {
        public override string ToString() => Message;
    }

    private sealed class Worker
    {
        private readonly Process _process;
        private readonly BinaryWriter _requests;
        private readonly BinaryReader _replies;
        public long LastUsed;

        private Worker(Process process)
        {
            _process = process;
            _requests = new BinaryWriter(process.StandardInput.BaseStream);
            _replies = new BinaryReader(new BufferedStream(process.StandardOutput.BaseStream, 1 << 16));
        }

        public static Worker Start(ProcessStartInfo start)
        {
            Process process = Process.Start(start) ?? throw new InvalidOperationException("no process started");
            return new Worker(process);
        }

        public bool HasExited { get { try { return _process.HasExited; } catch (InvalidOperationException) { return true; } } }

        public string?[] Extract(string path, int probePages, CancellationToken cancel)
        {
            // a cancel kills the helper: its blocked read below then ends with a broken pipe
            using CancellationTokenRegistration stop = cancel.Register(Kill);
            try
            {
                _requests.Write(probePages);
                WriteText(_requests, path);
                _requests.Flush();
                byte kind = _replies.ReadByte();
                string?[]? pages = null;
                Exception? failure = null;
                if (kind == ReplyPages)
                {
                    pages = new string?[_replies.ReadInt32()];
                    for (int i = 0; i < pages.Length; i++) pages[i] = ReadText(_replies);
                }
                else
                {
                    byte error = _replies.ReadByte();
                    string message = ReadText(_replies) ?? "";
                    var detail = new WorkerReport(ReadText(_replies) ?? "");
                    failure = error switch
                    {
                        ErrorInvalidData => new InvalidDataException(message, detail),
                        ErrorIo => new IOException(message, detail),
                        ErrorAccess => new UnauthorizedAccessException(message, detail),
                        _ => new InvalidOperationException(message, detail),
                    };
                }
                int reports = _replies.ReadInt32();
                for (int i = 0; i < reports; i++)
                {
                    string where = ReadText(_replies) ?? "";
                    HandledErrorLog.Report(where, new WorkerReport(ReadText(_replies) ?? ""));
                }
                if (failure is not null) throw failure;
                return pages!;
            }
            catch (Exception exception) when (exception is IOException or EndOfStreamException or ObjectDisposedException
                                              && exception is not FileNotFoundException && !IsReplyFailure(exception))
            {
                throw new WorkerFailedException("the PDF text helper process ended", exception);
            }
        }

        /// <summary>An IOException built from the helper's reply (the PDF's own error), not a broken pipe.</summary>
        private static bool IsReplyFailure(Exception exception) => exception.InnerException is WorkerReport;

        /// <summary>Ends the helper now and waits until it is gone (its file handles closed).</summary>
        public void Kill()
        {
            try
            {
                if (!_process.HasExited) _process.Kill();
                _process.WaitForExit(5_000);
            }
            catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception) { }
            _process.Dispose();
        }

        /// <summary>Ends an idle helper: its input closed, it returns from <see cref="RunWorker"/>; killed if it does not.</summary>
        public void End()
        {
            try { _process.StandardInput.Close(); } catch (Exception exception) when (exception is IOException or InvalidOperationException) { }
            try { if (!_process.WaitForExit(2_000)) _process.Kill(); } catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception) { }
            _process.Dispose();
        }
    }

    private const uint IdlePriorityClass = 0x00000040;

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetPriorityClass(nint process, uint priorityClass);

    [LibraryImport("kernel32.dll")]
    private static partial nint GetCurrentProcess();
}
