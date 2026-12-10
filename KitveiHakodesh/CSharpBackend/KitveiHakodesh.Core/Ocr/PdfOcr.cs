using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.PdfText;
using MessagePack;

namespace KitveiHakodesh.Core.Ocr;

/// <summary>The PDF to read: its file on disk, or (a document with unsaved edits, or one with no file) its bytes.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrSource
{
    public string? Path { get; set; }
    public byte[]? Bytes { get; set; }
}

/// <summary>One page's invisible text for the reader's text layer: Tesseract's text-only PDF of the page image, and the
/// image's bottom-left, bottom-right and top-left corners on the page (user space; x,y pairs).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrLayerPage
{
    public int PageIndex { get; set; }
    public byte[]? Pdf { get; set; }
    public double[] Corners { get; set; } = [];
}

/// <summary>The first line read at the top of a page (null: no ink there).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class PdfOcrHeaderLine
{
    public int PageIndex { get; set; }
    public string? Line { get; set; }
}

/// <summary>
/// All OCR of the app: Tesseract (native, <see cref="TesseractLibrary"/>) on PDF pages PDFium draws
/// (<see cref="PdfOcrDrawing"/>). Three uses: an area the reader selected, whole pages for the text layer, and the line
/// at the top of each page for the contents-from-headers scan. Long jobs read several pages at once: PDFium draws one
/// page at a time (its lock), Tesseract reads in parallel lanes.
/// </summary>
public static class PdfOcr
{
    /// <summary>The area is drawn at 300 DPI, as the reader always did.</summary>
    private const int AreaDpi = 300;
    /// <summary>The header strip: the page drawn 1400 px wide, its top 15%; Tesseract reads only the first line of ink.</summary>
    private const int HeaderWidthPx = 1400;
    private const double HeaderZone = 0.15;

    /// <summary>Lanes for long jobs: half the cores, at most 4.</summary>
    private static int Lanes(int jobs) => Math.Max(1, Math.Min(jobs, Math.Min(4, Environment.ProcessorCount / 2)));

    /// <summary>The text of an area that may span pages (the pieces read as one image, top to bottom).</summary>
    public static async Task<string> ReadAreaAsync(PdfOcrSource source, IReadOnlyList<PdfPageArea> areas, OcrScript script, CancellationToken ct)
    {
        using var file = OcrFile.Open(source);
        // The pieces share the pixel cap, as one image.
        double maxPerPiece = PdfOcrDrawing.MaxPixels / Math.Max(1, areas.Count);
        var pieces = new List<GrayImage>();
        foreach (var area in areas)
        {
            ct.ThrowIfCancellationRequested();
            if (PdfiumOpenFiles.Use(file.Path, doc => PdfOcrDrawing.Area(doc, area, AreaDpi, maxPerPiece)) is { } piece) pieces.Add(piece);
        }
        if (pieces.Count == 0) return "";
        // Pieces drawn at different scales (the cap) are stacked as they are: Tesseract reads each line where it is.
        var image = GrayImage.Stack(pieces);
        return await Task.Run(() =>
        {
            using var engine = TesseractLibrary.Rent(script);
            return engine.Read(image, TesseractNative.PsmAuto);
        }, ct);
    }

    /// <summary>Whole pages for the text layer, each reported as it is done (in any order, one report at a time); null Pdf =
    /// nothing read there.</summary>
    public static Task TextLayerAsync(PdfOcrSource source, IReadOnlyList<int> pageIndices, OcrScript script, int dpi, Func<PdfOcrLayerPage, Task> onPage, CancellationToken ct)
    {
        var file = OcrFile.Open(source);
        return RunLanes(pageIndices, script, ct, (engine, pageIndex) =>
        {
            var drawn = PdfiumOpenFiles.Use(file.Path, doc => PdfOcrDrawing.Page(doc, pageIndex, dpi));
            if (drawn is not { } page) return new PdfOcrLayerPage { PageIndex = pageIndex };
            return new PdfOcrLayerPage { PageIndex = pageIndex, Pdf = TextOnlyPdf(engine, page.Image), Corners = page.Corners };
        }, pageIndex => new PdfOcrLayerPage { PageIndex = pageIndex }, onPage, file.Dispose);
    }

    /// <summary>The first line at the top of each page (null: no ink there, or no page), each reported as it is done.</summary>
    public static Task HeadersAsync(PdfOcrSource source, IReadOnlyList<int> pageIndices, Func<PdfOcrHeaderLine, Task> onLine, CancellationToken ct)
    {
        var file = OcrFile.Open(source);
        return RunLanes(pageIndices, OcrScript.Hebrew, ct, (engine, pageIndex) =>
        {
            var strip = PdfiumOpenFiles.Use(file.Path, doc => PdfOcrDrawing.Top(doc, pageIndex, HeaderWidthPx, HeaderZone));
            if (strip is null) return new PdfOcrHeaderLine { PageIndex = pageIndex };
            // A header line is at least about 1% of the page width high (text, not specks) and 10% wide (not a page number alone).
            string? line = engine.ReadFirstLine(strip, strip.Width / 100, strip.Width / 10);
            return new PdfOcrHeaderLine { PageIndex = pageIndex, Line = string.IsNullOrEmpty(line) ? null : line };
        }, pageIndex => new PdfOcrHeaderLine { PageIndex = pageIndex }, onLine, file.Dispose);
    }

    /// <summary>The pages read by <see cref="Lanes"/> workers, each with its own engine, taking the next page when done;
    /// results reported one at a time.</summary>
    private static async Task RunLanes<T>(IReadOnlyList<int> pageIndices, OcrScript script, CancellationToken ct,
        Func<TesseractLibrary.Lease, int, T> readPage, Func<int, T> failed, Func<T, Task> report, Action done)
    {
        try
        {
            int next = -1;
            using var reporting = new SemaphoreSlim(1);
            var lanes = Enumerable.Range(0, Lanes(pageIndices.Count)).Select(_ => Task.Run(async () =>
            {
                using var engine = TesseractLibrary.Rent(script);
                for (int i; (i = Interlocked.Increment(ref next)) < pageIndices.Count;)
                {
                    ct.ThrowIfCancellationRequested();
                    T result;
                    // One unreadable page (PDFium or Tesseract fails on it) is logged and reported empty; the run goes on.
                    try { result = readPage(engine, pageIndices[i]); }
                    catch (Exception e) when (e is not OperationCanceledException)
                    {
                        HandledErrorLog.Report($"OCR: page {pageIndices[i] + 1} could not be read", e);
                        result = failed(pageIndices[i]);
                    }
                    await reporting.WaitAsync(ct);
                    try { await report(result); }
                    finally { reporting.Release(); }
                }
            }, ct)).ToArray();
            await Task.WhenAll(lanes);
        }
        finally { done(); }
    }

    /// <summary>The ocr-temp folder beside the app. On first use in this process it is emptied: files left there were
    /// written by a run that crashed mid-job (every writer goes through here; files newer than this process are skipped,
    /// in case another process shares the folder). The cleanup never throws, so a failure is not cached by the Lazy.</summary>
    private static readonly Lazy<string> TempDirPath = new(() =>
    {
        string dir = AppFileLocator.ResolveWritablePath("ocr-temp");
        try
        {
            if (!Directory.Exists(dir)) return dir;
            DateTime processStart = System.Diagnostics.Process.GetCurrentProcess().StartTime.ToUniversalTime();
            foreach (string file in Directory.EnumerateFiles(dir))
            {
                try { if (File.GetLastWriteTimeUtc(file) < processStart) File.Delete(file); }
                catch (Exception e) { HandledErrorLog.Report($"OCR: could not delete leftover {file}", e); }
            }
        }
        catch (Exception e) { HandledErrorLog.Report($"OCR: could not clear leftovers in {dir}", e); }
        return dir;
    });

    /// <summary>The ocr-temp folder, created when missing (each call, so a failure is retried next time).</summary>
    private static string TempDir()
    {
        string dir = TempDirPath.Value;
        Directory.CreateDirectory(dir);
        return dir;
    }

    /// <summary>Tesseract's text-only PDF of one page image (its PDF renderer writes a file: one beside the app, deleted after).</summary>
    private static byte[]? TextOnlyPdf(TesseractLibrary.Lease engine, GrayImage image)
    {
        string dir = TempDir();
        string outputBase = Path.Combine(dir, Guid.NewGuid().ToString("N"));
        nint pix = image.ToPix();
        nint renderer = 0;
        try
        {
            TesseractNative.SetPageSegMode(engine.Api, TesseractNative.PsmAuto);
            TesseractNative.SetImage2(engine.Api, pix);
            TesseractNative.SetSourceResolution(engine.Api, image.Dpi);
            if (TesseractNative.Recognize(engine.Api, 0) != 0) throw new InvalidOperationException("Tesseract could not read the page");
            string text = TesseractLibrary.TakeText(TesseractNative.GetUtf8Text(engine.Api));
            if (string.IsNullOrWhiteSpace(text)) return null;
            renderer = TesseractNative.PdfRendererCreate(outputBase, TesseractLibrary.TessdataDirPath, true);
            if (renderer == 0
                || !TesseractNative.RendererBeginDocument(renderer, "")
                || !TesseractNative.RendererAddImage(renderer, engine.Api)
                || !TesseractNative.RendererEndDocument(renderer))
                throw new InvalidOperationException("Tesseract could not write the page's text layer");
            TesseractNative.DeleteResultRenderer(renderer);
            renderer = 0;
            return File.ReadAllBytes(outputBase + ".pdf");
        }
        finally
        {
            if (renderer != 0) TesseractNative.DeleteResultRenderer(renderer);
            unsafe { TesseractNative.PixDestroy(&pix); }
            TesseractNative.Clear(engine.Api);
            try { File.Delete(outputBase + ".pdf"); }
            catch (Exception e) { HandledErrorLog.Report($"OCR: could not delete {outputBase}.pdf", e); }
        }
    }

    /// <summary>The source as a file PDFium opens: its own path, or its bytes written beside the app (deleted on dispose).</summary>
    private sealed class OcrFile : IDisposable
    {
        public string Path { get; }
        private readonly bool _temporary;

        private OcrFile(string path, bool temporary) { Path = path; _temporary = temporary; }

        public static OcrFile Open(PdfOcrSource source)
        {
            if (!string.IsNullOrEmpty(source.Path)) return new OcrFile(source.Path, false);
            if (source.Bytes is not { Length: > 0 } bytes) throw new ArgumentException("No PDF to read: neither a path nor bytes");
            string dir = TempDir();
            string path = System.IO.Path.Combine(dir, Guid.NewGuid().ToString("N") + ".pdf");
            File.WriteAllBytes(path, bytes);
            return new OcrFile(path, true);
        }

        public void Dispose()
        {
            if (!_temporary) return;
            PdfiumOpenFiles.Forget(Path);
            try { File.Delete(Path); }
            catch (Exception e) { HandledErrorLog.Report($"OCR: could not delete {Path}", e); }
        }
    }
}
