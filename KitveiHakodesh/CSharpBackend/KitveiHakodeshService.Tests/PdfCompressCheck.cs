using System.Diagnostics;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using KitveiHakodesh.Core.PdfCompress;
using KitveiHakodesh.Core.PdfText;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// PDF compression as the service runs it (PdfCompressJobs, the helper process, the check with PDFium), on PDFs made here:
/// two files that differ in one thing are told apart; Stop in each phase ends the helper, deletes its file and leaves the original as it was;
/// a result is put in place, kept or taken back, and never taken back over a later save.
/// Run: --pdf-compress-selftest
/// </summary>
internal static class PdfCompressCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static async Task<int> RunAsync()
    {
        _failures = 0;
        PdfTextWorkers.HostRunsWorkers = true;
        string dir = Path.Combine(AppContext.BaseDirectory, "pdf-compress-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            Differences(dir);
            await StopsAsync(dir);
            await InPlaceAsync(dir);
            LeftBehind(dir);
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch (IOException) { /* scratch */ }
        }
        Console.WriteLine(_failures == 0 ? "pdf compress selftest: PASS" : $"pdf compress selftest: {_failures} FAILURES");
        return _failures;
    }

    // ── the check ─────────────────────────────────────────────────────────

    private static void Differences(string dir)
    {
        string plain = Write(dir, "plain.pdf", new Made());
        Check(PdfCompressVerifier.FirstDifference(plain, Write(dir, "same.pdf", new Made())) is null, "two files alike: no difference");
        Check(PdfCompressVerifier.FirstDifference(plain, Write(dir, "deflated.pdf", new Made { Deflated = true })) is null, "the same picture stored another way: no difference");
        foreach (var (made, expected) in new (Made, string)[]
        {
            (new Made { Pages = 2 }, "page count"), (new Made { ChangedPixel = true }, "page 3: pixels"), (new Made { Words = "other words" }, "page 3: text"),
            (new Made { Address = "https://example.org/b" }, "page 3: links"), (new Made { Note = "another note" }, "page 3: annotations"),
            (new Made { Bookmark = "Chapter B" }, "bookmarks"), (new Made { BookmarkPage = 1 }, "bookmarks"), (new Made { Title = "Title B" }, "document properties"),
            (new Made { Rotation = 90 }, "page 3: size or rotation"),
        })
        {
            string? said = PdfCompressVerifier.FirstDifference(plain, Write(dir, "changed.pdf", made));
            Check(said?.StartsWith(expected, StringComparison.Ordinal) == true, $"{expected}: told apart ({said ?? "no difference"})");
        }
    }

    // ── Stop ──────────────────────────────────────────────────────────────

    private static async Task StopsAsync(string dir)
    {
        string path = Write(dir, "ספר ארוך.pdf", new Made { Pages = 150 });
        byte[] before = File.ReadAllBytes(path);
        foreach (string phase in new[] { "Compressing", "Checking" })
            foreach (bool isGone in new[] { false, true })
            {
                var jobs = new PdfCompressJobs();
                using var stop = new CancellationTokenSource();
                var watch = new Stopwatch();
                bool isStopped = false, isDone = false;
                try
                {
                    await jobs.RunAsync(path, frame =>
                    {
                        isDone |= frame.Done;
                        if (frame.Phase != phase) return Task.CompletedTask;
                        if (phase == "Compressing" && !isGone) { int seen = Helpers(); Check(seen == 1, $"the helper runs, and is seen ({seen})"); }
                        watch.Start();
                        if (isGone) throw new IOException("the page is gone");
                        stop.Cancel();
                        return Task.CompletedTask;
                    }, stop.Token);
                }
                catch (Exception exception) when (exception is OperationCanceledException or IOException) { isStopped = true; }
                string how = $"{(isGone ? "the page goes away" : "Stop")} while {phase.ToLowerInvariant()}";
                Check(isStopped && !isDone, $"{how}: ended before the result, {watch.ElapsedMilliseconds} ms");
                Check(Temps(dir).Length == 0 && Notes().Length == 0, $"{how}: no temporary file");
                int left = Helpers();
                Check(left == 0, $"{how}: the helper is gone ({left} left)");
                Check(before.AsSpan().SequenceEqual(File.ReadAllBytes(path)), $"{how}: the original is byte for byte as it was");
            }
    }

    // ── in place, kept, taken back ────────────────────────────────────────

    private static async Task InPlaceAsync(string dir)
    {
        string path = Write(dir, "book.pdf", new Made());
        byte[] before = File.ReadAllBytes(path);
        var jobs = new PdfCompressJobs();

        async Task<PdfCompressFrame> Compressed()
        {
            PdfCompressFrame? last = null;
            await jobs.RunAsync(path, frame => { last = frame; return Task.CompletedTask; }, CancellationToken.None);
            Check(last is { Done: true, Status: "Compressed", JobId: not null } && last.ResultBytes < last.OriginalBytes, $"compressed and checked: {last?.Status} {last?.OriginalBytes} -> {last?.ResultBytes} {last?.Error}");
            return last!;
        }

        string id = (await Compressed()).JobId!;
        Check(before.AsSpan().SequenceEqual(File.ReadAllBytes(path)), "the original stays until the result is put in place");
        jobs.Discard(id);
        Check(Temps(dir).Length == 0, "discarded: no temporary file");

        PdfCompressFrame result = await Compressed();
        jobs.Commit(result.JobId!);
        Check(new FileInfo(path).Length == result.ResultBytes && Temps(dir).Length == 0 && Notes().Length == 0, "in place, no temporary file");
        jobs.Undo(result.JobId!);
        Check(before.AsSpan().SequenceEqual(File.ReadAllBytes(path)) && Backups().Length == 0, "taken back: the original byte for byte, no backup left");

        id = (await Compressed()).JobId!;
        File.AppendAllText(path, "\n% saved meanwhile\n");
        byte[] saved = File.ReadAllBytes(path);
        Check(Refuses(() => jobs.Commit(id)) && saved.AsSpan().SequenceEqual(File.ReadAllBytes(path)), "saved while it was compressed: not replaced");
        jobs.Discard(id);

        id = (await Compressed()).JobId!;
        jobs.Commit(id);
        File.AppendAllText(path, "\n% saved after\n");
        saved = File.ReadAllBytes(path);
        Check(Refuses(() => jobs.Undo(id)) && saved.AsSpan().SequenceEqual(File.ReadAllBytes(path)) && Backups().Length == 1, "saved after it was compressed: not taken back, the backup stays");
        jobs.Confirm(id);
        Check(Backups().Length == 0, "kept: the backup is deleted");

        path = Write(dir, "gone.pdf", new Made());
        before = File.ReadAllBytes(path);
        id = (await Compressed()).JobId!;
        jobs.Commit(id);
        File.Delete(path);
        jobs.Undo(id);
        Check(File.Exists(path) && before.AsSpan().SequenceEqual(File.ReadAllBytes(path)) && Temps(dir).Length == 0, "the file is gone: Undo brings the original back");

        path = Write(dir, "read.pdf", new Made());
        id = (await Compressed()).JobId!;
        using (File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read))      // another program holds it
            Check(Refuses(() => jobs.Commit(id)) && File.Exists(path) && Backups().Length == 0, "held by another program: refused, the original stays, no backup left");
        jobs.Commit(id);
        jobs.Confirm(id);
        Check(Temps(dir).Length == 0 && Backups().Length == 0, "let go of: put in place");

        path = Write(dir, "small.pdf", new Made { Deflated = true, Pages = 0 });
        PdfCompressFrame? refused = null;
        await jobs.RunAsync(path, frame => { refused = frame; return Task.CompletedTask; }, CancellationToken.None);
        Check(refused is { Done: true, JobId: null } && Temps(dir).Length == 0, $"nothing to gain: left as it is ({refused?.Status})");
    }

    private static void LeftBehind(string dir)
    {
        string temp = PdfCompressFiles.TempPathFor(Path.Combine(dir, "book.pdf"));
        File.WriteAllText(temp, "half a file");
        PdfCompressFiles.NoteTemp(temp);
        _ = new PdfCompressJobs();      // a service starts
        for (int i = 0; i < 100 && (File.Exists(temp) || Notes().Length > 0); i++) Thread.Sleep(50);
        Check(!File.Exists(temp) && Notes().Length == 0, "a file left by a service that was ended is deleted by the next");
    }

    private static bool Refuses(Action action)
    {
        try { action(); return false; }
        catch (IOException) { return true; }
    }

    private static string[] Temps(string dir) => Directory.GetFiles(dir, "*.kkcompress-*");
    private static string[] Notes() => Directory.Exists(PdfCompressFiles.BackupDirectory) ? Directory.GetFiles(PdfCompressFiles.BackupDirectory, "*.temp") : [];
    private static string[] Backups() => Directory.GetFiles(PdfCompressFiles.BackupDirectory, "*.pdf");

    /// <summary>The compression helpers this process started that still run (other selftests run beside this one, as the same program; the one that asks names the argument too).</summary>
    private static int Helpers()
    {
        var ask = new ProcessStartInfo("powershell.exe") { RedirectStandardOutput = true, UseShellExecute = false };
        foreach (string part in new[] { "-NoProfile", "-NonInteractive", "-Command",
            $"@(Get-CimInstance Win32_Process -Filter 'ParentProcessId={Environment.ProcessId}' | Where-Object {{ $_.Name -ne 'powershell.exe' -and $_.CommandLine -like '*{PdfCompressHelper.Argument}*' }}).Count" })
            ask.ArgumentList.Add(part);
        using Process asked = Process.Start(ask)!;
        string said = asked.StandardOutput.ReadToEnd();
        asked.WaitForExit();
        return int.Parse(said.Trim(), CultureInfo.InvariantCulture);
    }

    // ── the PDFs ──────────────────────────────────────────────────────────

    /// <summary>Pages of a black and white picture, stored as it is, with a line of text over it; the last has a link and a note.</summary>
    private sealed class Made
    {
        public int Pages = 3, BookmarkPage, Rotation;
        public bool ChangedPixel, Deflated;
        public string Words = "some words", Address = "https://example.org/a", Note = "a note", Bookmark = "Chapter A", Title = "Title A";
    }

    private const int Wide = 1240, High = 1754;

    private static string Write(string dir, string name, Made made)
    {
        // 1 catalog, 2 pages, 3 font, 4 outline, 5 bookmark, 6 info, 7 link, 8 note, then page, content, picture
        var parts = new List<byte[]>();
        static byte[] Ascii(string text) => Encoding.ASCII.GetBytes(text);
        static byte[] Stream(string dict, byte[] data) => [.. Ascii($"<< {dict} /Length {data.Length} >>\nstream\n"), .. data, .. Ascii("\nendstream")];
        int pages = Math.Max(1, made.Pages);
        parts.Add(Ascii("<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>"));
        parts.Add(Ascii($"<< /Type /Pages /Count {pages} /Kids [{string.Join(' ', Enumerable.Range(0, pages).Select(i => $"{9 + i * 3} 0 R"))}] >>"));
        parts.Add(Ascii("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"));
        parts.Add(Ascii("<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>"));
        parts.Add(Ascii($"<< /Title ({made.Bookmark}) /Parent 4 0 R /Dest [{9 + Math.Min(made.BookmarkPage, pages - 1) * 3} 0 R /Fit] >>"));
        parts.Add(Ascii($"<< /Title ({made.Title}) >>"));
        parts.Add(Ascii($"<< /Type /Annot /Subtype /Link /Rect [50 50 150 70] /Border [0 0 0] /A << /S /URI /URI ({made.Address}) >> >>"));
        parts.Add(Ascii($"<< /Type /Annot /Subtype /Text /Rect [200 50 220 70] /Contents ({made.Note}) >>"));
        for (int i = 0; i < pages; i++)
        {
            bool isLast = i == pages - 1;
            int at = 9 + i * 3;
            parts.Add(Ascii($"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Rotate {(isLast ? made.Rotation : 0)} /Contents {at + 1} 0 R"
                + $" /Resources << /Font << /F1 3 0 R >> /XObject << /Im {at + 2} 0 R >> >>{(isLast ? " /Annots [7 0 R 8 0 R]" : "")} >>"));
            parts.Add(Stream("", Ascii($"q 595 0 0 842 0 0 cm /Im Do Q BT /F1 20 Tf 60 780 Td ({(isLast ? made.Words : "page")} {i.ToString(CultureInfo.InvariantCulture)}) Tj ET")));
            byte[] bits = Picture(i);
            if (isLast && made.ChangedPixel) bits[bits.Length / 2] ^= 1;
            if (made.Deflated)
            {
                using var packed = new MemoryStream();
                using (var zip = new ZLibStream(packed, CompressionLevel.SmallestSize, leaveOpen: true)) zip.Write(bits);
                bits = packed.ToArray();
            }
            parts.Add(Stream($"/Type /XObject /Subtype /Image /Width {Wide} /Height {High} /ColorSpace /DeviceGray /BitsPerComponent 1{(made.Deflated ? " /Filter /FlateDecode" : "")}", bits));
        }
        using var file = new MemoryStream();
        file.Write(Ascii("%PDF-1.7\n"));
        var places = new List<long>();
        for (int i = 0; i < parts.Count; i++)
        {
            places.Add(file.Position);
            file.Write(Ascii($"{i + 1} 0 obj\n"));
            file.Write(parts[i]);
            file.Write(Ascii("\nendobj\n"));
        }
        long table = file.Position;
        file.Write(Ascii($"xref\n0 {parts.Count + 1}\n0000000000 65535 f \n" + string.Concat(places.Select(p => $"{p:D10} 00000 n \n"))
            + $"trailer\n<< /Size {parts.Count + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n{table}\n%%EOF\n"));
        string path = Path.Combine(dir, name);
        File.WriteAllBytes(path, file.ToArray());
        return path;
    }

    /// <summary>White with black blocks like letters, another picture on each page.</summary>
    private static byte[] Picture(int page)
    {
        int stride = (Wide + 7) / 8;
        var random = new Random(page);
        byte[] bits = new byte[stride * High];
        Array.Fill(bits, (byte)0xFF);
        for (int y = 100; y + 12 < High; y += 24)
            for (int x = 10; x < stride - 10; x++)
            {
                if (random.Next(5) == 0) continue;
                byte letter = (byte)random.Next(256);
                for (int row = 0; row < 12; row++) bits[(y + row) * stride + x] = (byte)(letter | (row % 5 == 0 ? 0x0F : 0));
            }
        return bits;
    }
}
