using System.Net;
using KitveiHakodesh.Core.HebrewBooks;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --hebrewbooks-download-selftest: a book's download when the official site is slow, silent or breaks off
/// (issue #477), offline with fake sources and a short silence limit.
/// </summary>
internal static class HebrewBooksDownloadCheck
{
    private static readonly TimeSpan Stall = TimeSpan.FromMilliseconds(1500);
    private static readonly byte[] Pdf = "%PDF-1.4 0123456789 0123456789"u8.ToArray();
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static async Task<int> Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "hebrewbooks-download-selftest-" + Guid.NewGuid().ToString("N"));
        string config = Path.Combine(dir, "HebrewBooks\\hb-mirror.json");
        Directory.CreateDirectory(Path.GetDirectoryName(config)!);
        File.WriteAllText(config, """{ "publicMirrorUrlFormat": "https://mirror.invalid/{0}.pdf" }""");
        string? before = Environment.GetEnvironmentVariable("KHS_DATA_DIR");
        Environment.SetEnvironmentVariable("KHS_DATA_DIR", dir);
        try
        {
            await Case("official site never answers: the mirror is used", dir, Silent, Whole, null);
            await Case("official site stops in the middle: the mirror is used", dir, Body(12, Then.Silence), Whole, null);
            await Case("official site's connection breaks off: the mirror is used", dir, Body(12, Then.Break), Whole, null);
            await Case("slow but steady, longer than the limit in all: not a hang", dir, Body(Pdf.Length, Then.End, 300, 4), Silent, null);
            await Case("every source silent: stalled", dir, Silent, Silent, HebrewBookAcquireFailure.Stalled);
            await UserCancel(dir);
        }
        finally
        {
            Environment.SetEnvironmentVariable("KHS_DATA_DIR", before);
            try { Directory.Delete(dir, true); } catch { /* scratch */ }
        }
        Console.WriteLine(_failures == 0 ? "hebrewbooks download selftest: PASS" : $"hebrewbooks download selftest: {_failures} FAILURES");
        return _failures;
    }

    private static async Task Case(string what, string dir, Source official, Source mirror, HebrewBookAcquireFailure? failure)
    {
        string cache = Path.Combine(dir, Guid.NewGuid().ToString("N"));
        using var http = new HttpClient(new Sources(official, mirror));
        var run = new HebrewBooksDownloader(http, cache, Stall).AcquireAsync("123", null, true, default);
        if (await Task.WhenAny(run, Task.Delay(10_000)) != run) { Check(false, what + " (still waiting after 10 s)"); return; }
        var result = await run;
        bool right = failure is null
            ? result.Path != null && File.ReadAllBytes(result.Path).AsSpan().SequenceEqual(Pdf)
            : result.Failure == failure;
        Check(right, $"{what} (got {(result.Path != null ? "a PDF" : result.Failure)})");
        Check(Directory.GetFiles(cache, "*.part").Length == 0, "  no partial file left");
    }

    private static async Task UserCancel(string dir)
    {
        using var http = new HttpClient(new Sources(Silent, Whole));
        var downloader = new HebrewBooksDownloader(http, Path.Combine(dir, "cancel"), TimeSpan.FromSeconds(30));
        var run = downloader.AcquireAsync("123", null, true, default);
        await Task.Delay(100);
        downloader.Cancel("123");
        var result = await run.WaitAsync(TimeSpan.FromSeconds(10));
        Check(result.Failure == HebrewBookAcquireFailure.Cancelled, $"the user's cancel ends it, no mirror is tried (got {result.Failure})");
    }

    // ── Fake sources ────────────────────────────────────────────────────────────

    private delegate Task<HttpResponseMessage> Source(CancellationToken ct);

    private enum Then { End, Silence, Break }

    private static async Task<HttpResponseMessage> Silent(CancellationToken ct)
    {
        await Task.Delay(Timeout.Infinite, ct);
        throw new InvalidOperationException();
    }

    private static readonly Source Whole = Body(Pdf.Length, Then.End);

    /// <summary>Sends <paramref name="length"/> bytes of the PDF, <paramref name="step"/> at a time, then ends, goes silent or breaks off.</summary>
    private static Source Body(int length, Then then, int delayMs = 0, int step = int.MaxValue) => _ =>
        Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StreamContent(new Trickle(length, then, delayMs, step)) });

    private sealed class Sources(Source official, Source mirror) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var response = await (request.RequestUri!.Host == "mirror.invalid" ? mirror : official)(ct);
            response.RequestMessage = request;
            return response;
        }
    }

    private sealed class Trickle(int length, Then then, int delayMs, int step) : Stream
    {
        private int _sent;

        public override async Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct)
        {
            if (_sent >= length)
            {
                if (then == Then.Silence) await Task.Delay(Timeout.Infinite, ct);
                if (then == Then.Break) throw new IOException("connection reset");
                return 0;
            }
            if (delayMs > 0) await Task.Delay(delayMs, ct);
            int n = Math.Min(Math.Min(count, step), length - _sent);
            Array.Copy(Pdf, _sent, buffer, offset, n);
            _sent += n;
            return n;
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
