using System.Diagnostics;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.PdfText;

namespace KitveiHakodesh.Core.PdfCompress;

public enum PdfCompressPhase { Waiting, Compressing, Writing, Checking }

/// <summary>
/// One PDF compressed and checked in a process of its own: this program again, started with <see cref="Argument"/>, as the readers of
/// PDF texts are (<see cref="PdfTextWorkers"/>). At idle priority, and ended at once when it is cancelled, in the middle of a page too.
/// It writes only the temporary file. stdin: the two paths, then open for as long as the service lives; stdout: progress, handled
/// errors, and the result last.
/// </summary>
public sealed class PdfCompressHelper : IDisposable
{
    public const string Argument = "--pdf-compress-worker";
    private const byte SaysProgress = 0, SaysError = 1, SaysResult = 2;

    private readonly Process _process;
    private long _progress;   // phase, page, pages in one number: written by the reading thread, read by the caller's

    /// <summary>The result; an exception when the helper ended without one.</summary>
    public Task<PdfCompressResult> Result { get; }

    public (PdfCompressPhase Phase, int Page, int Pages) Progress
    {
        get
        {
            long said = Interlocked.Read(ref _progress);
            return ((PdfCompressPhase)(said >> 60), (int)((said >> 30) & 0x3FFFFFFF), (int)(said & 0x3FFFFFFF));
        }
    }

    public PdfCompressHelper(string original, string temp)
    {
        ProcessStartInfo start = (PdfTextWorkers.HostRunsWorkers ? PdfTextWorkers.HelperCommand(Argument) : null)
            ?? throw new InvalidOperationException("this program cannot start its compression helper");
        _process = Process.Start(start) ?? throw new InvalidOperationException("the compression helper did not start");
        Result = Task.Factory.StartNew(() => Read(original, temp), TaskCreationOptions.LongRunning);
    }

    private PdfCompressResult Read(string original, string temp)
    {
        try
        {
            var asks = new BinaryWriter(_process.StandardInput.BaseStream);
            PdfTextWorkers.WriteText(asks, original);
            PdfTextWorkers.WriteText(asks, temp);
            asks.Flush();
            var says = new BinaryReader(new BufferedStream(_process.StandardOutput.BaseStream));
            while (true)
            {
                switch (says.ReadByte())
                {
                    case SaysProgress: Interlocked.Exchange(ref _progress, says.ReadInt64()); break;
                    case SaysError:
                        string where = PdfTextWorkers.ReadText(says) ?? "";
                        HandledErrorLog.Report(where, new InvalidOperationException(PdfTextWorkers.ReadText(says)));
                        break;
                    default:
                        return new PdfCompressResult((PdfCompressStatus)says.ReadInt32(), says.ReadInt64(), says.ReadInt64(), says.ReadInt32(), says.ReadInt32(),
                            says.ReadInt64(), PdfTextWorkers.ReadText(says), PdfTextWorkers.ReadText(says));
                }
            }
        }
        catch (Exception exception) when (exception is IOException or ObjectDisposedException or InvalidOperationException)
        {
            throw new IOException("The compression helper ended before it was done.", exception);
        }
    }

    /// <summary>Ends the helper now, and waits until it is gone and holds no file.</summary>
    public void Dispose()
    {
        try
        {
            if (!_process.HasExited) _process.Kill();
            _process.WaitForExit(5_000);
        }
        catch (Exception exception) when (exception is InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            HandledErrorLog.Report("PDF compression: ending the helper", exception);
        }
        // its pipe is broken now: the reading ends, and nobody else may be waiting for it
        Result.ContinueWith(ended => { _ = ended.Exception; _process.Dispose(); }, TaskScheduler.Default);
    }

    // ── the helper's side ──────────────────────────────────────────────────

    /// <summary>The helper's Main.</summary>
    public static int RunHelper()
    {
        using (Process own = Process.GetCurrentProcess()) own.PriorityClass = ProcessPriorityClass.Idle;
        Stream input = Console.OpenStandardInput();
        var asks = new BinaryReader(input);
        var says = new BinaryWriter(new BufferedStream(Console.OpenStandardOutput()));
        HandledErrorLog.Sink = (where, exception) =>
        {
            lock (says)
            {
                says.Write(SaysError);
                PdfTextWorkers.WriteText(says, where);
                PdfTextWorkers.WriteText(says, exception?.ToString());
            }
        };
        string original = PdfTextWorkers.ReadText(asks)!, temp = PdfTextWorkers.ReadText(asks)!;
        // the service is gone: nobody waits for the result
        new Thread(() =>
        {
            try { input.ReadByte(); } catch (IOException) { }
            using Process own = Process.GetCurrentProcess();
            own.Kill();
        }) { IsBackground = true }.Start();

        long said = 0;
        PdfCompressResult result = PdfCompressFiles.Prepare(original, temp, (phase, page, pages) =>
        {
            long now = Environment.TickCount64;
            if (page > 1 && now - said < 100) return;
            said = now;
            lock (says)
            {
                says.Write(SaysProgress);
                says.Write(((long)phase << 60) | ((long)page << 30) | (long)pages);
                says.Flush();
            }
        });
        lock (says)
        {
            says.Write(SaysResult);
            says.Write((int)result.Status);
            says.Write(result.OriginalBytes);
            says.Write(result.ResultBytes);
            says.Write(result.ImagesReencoded);
            says.Write(result.DuplicatesMerged);
            says.Write(result.ElapsedMs);
            PdfTextWorkers.WriteText(says, result.OutputPath);
            PdfTextWorkers.WriteText(says, result.Error);
            says.Flush();
        }
        return 0;
    }
}
