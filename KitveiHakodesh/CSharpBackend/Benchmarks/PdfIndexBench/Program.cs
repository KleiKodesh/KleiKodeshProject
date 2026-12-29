// Folder index PDF bench (CI only: .github/workflows/pdf-index-bench.yml).
//
//   PdfIndexBench <pdfDir> <workDir> <label> [stages|pipeline]   (one part only; without it all three)
//
// 1. Stages, one after another on this thread, with the production calls: PDFium extraction per file
//    (PdfiumTextExtractor.ExtractFile, and once more split into open / FPDF_LoadPage / FPDFText_LoadPage / get text),
//    the engine lines, PutDocument, Commit (every 32 PDFs, one writer, as the PDF thread commits), merge, FM sidecar.
// 2. The whole pipeline as the app runs it: a folder pass over <pdfDir> (UserSpaceFolderIndexPass) handing each PDF to
//    the background PDF text (UserSpaceFolderIndexPdfText), until its last commit and merge are done.
// 3. The same build cut off by a pause, an exit among the PDFs and an exit at the merge, gone on with each time (CutOff).
// Prints "RESULT <label> <name> <value>" timings and "DIGEST <label> <name> <sha256>" of what was indexed: every engine
// line (path, page, text), the documents (path, line count) and the hits of fixed words (path, page, line) - equal
// digests between two builds = the same index content and the same search results.
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.PdfText;
using KitveiHakodesh.Core.UserSpace;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

internal static class Program
{
    private const int ScanProbePages = 3;   // UserSpaceFolderIndexPdfText.ScanProbePages
    private const int BatchMaxPdfs = 32;    // UserSpaceFolderIndexPdfText.BatchMaxPdfs

    // Everyday words of make_pdfs.py, searched for the hits digest.
    private static readonly string[] Words = { "בית", "ספר", "שולחן", "מים", "תלמיד", "שבוע", "כלב", "book", "river" };

    private static string _label = "";

    private static int Main(string[] args)
    {
        if (args is [PdfTextWorkers.WorkerArgument]) return PdfTextWorkers.RunWorker();
        PdfTextWorkers.HostRunsWorkers = true;
        if (args.Length < 3) { Console.Error.WriteLine("usage: PdfIndexBench <pdfDir> <workDir> <label>"); return 2; }
        string pdfDir = Path.GetFullPath(args[0]);
        string work = Path.GetFullPath(args[1]);
        _label = args[2];
        Directory.CreateDirectory(work);
        NativeAbi.UseMessagePack();
        string[] pdfs = Directory.GetFiles(pdfDir, "*.pdf").OrderBy(p => p, StringComparer.Ordinal).ToArray();
        Console.WriteLine($"{_label}: {pdfs.Length} PDFs, {pdfs.Sum(p => new FileInfo(p).Length) / 1048576.0:F1} MB, {Environment.ProcessorCount} CPUs");

        string part = args.Length > 3 ? args[3] : "";
        if (part == "stages") { Stages(pdfDir, pdfs, Path.Combine(work, "stages-" + _label)); return 0; }
        if (part == "pipeline") { Pipeline(pdfDir, Path.Combine(work, "pipeline-" + _label)); return 0; }
        string stagesDigest = Stages(pdfDir, pdfs, Path.Combine(work, "stages-" + _label));
        string pipelineDigest = Pipeline(pdfDir, Path.Combine(work, "pipeline-" + _label));
        if (stagesDigest != pipelineDigest)
        {
            Console.WriteLine($"FAIL {_label}: the pipeline's index differs from the stages' index");
            return 1;
        }
        return CutOff(pdfDir, Path.Combine(work, "cutoff-" + _label), pipelineDigest) ? 0 : 1;
    }

    private static void Result(string name, double value, string unit = "ms") => Console.WriteLine($"RESULT {_label} {name} {value:F0} {unit}");

    private static string Relative(string root, string path) => Path.GetRelativePath(root, path).Replace('\\', '/');

    private static string Stages(string pdfDir, string[] pdfs, string indexDir)
    {
        Fresh(indexDir);
        // split of the PDFium time (the same reads as ExtractFile, timed per call)
        Breakdown(pdfs);

        long extractTicks = 0, linesTicks = 0;
        int pages = 0, textPages = 0;
        var documents = new List<(string Path, string Stamp, List<UserDocumentLine> Lines)>();
        using var linesHash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (string path in pdfs)
        {
            long t0 = Stopwatch.GetTimestamp();
            string?[] texts;
            try { texts = PdfiumTextExtractor.ExtractFile(path, ScanProbePages); }
            catch (InvalidDataException) { texts = Array.Empty<string?>(); }   // put without text, as the app does
            long t1 = Stopwatch.GetTimestamp();
            var lines = new List<UserDocumentLine>();
            var scopes = new DocumentSectionScopes();
            for (int page = 0; page < texts.Length; page++)
            {
                string? text = texts[page];
                if (!string.IsNullOrWhiteSpace(text))
                    lines.Add(new UserDocumentLine(text!, UserSpaceFolderIndexLocator.PdfPage(page + 1), scopes.Next(text, page + 1)));
            }
            long t2 = Stopwatch.GetTimestamp();
            extractTicks += t1 - t0;
            linesTicks += t2 - t1;
            pages += texts.Length;
            textPages += lines.Count;
            foreach (UserDocumentLine line in lines)
                linesHash.AppendData(Encoding.UTF8.GetBytes($"{Relative(pdfDir, path)}\u0001{line.Locator}\u0001{line.ScopeKey}\u0001{line.Text}\u0002"));
            documents.Add((path, UserSpaceFolderIndexPass.StampOf(new FileInfo(path)), lines));
        }
        Console.WriteLine($"DIGEST {_label} lines {Convert.ToHexString(linesHash.GetHashAndReset())}");
        Console.WriteLine($"{_label}: {pages} pages read, {textPages} with text");
        Result("stage.extract", Ms(extractTicks));
        Result("stage.lines", Ms(linesTicks));

        long putTicks = 0, commitTicks = 0;
        using (var engine = UserSpaceIndex.Create(Path.Combine(indexDir, "engine")))
        {
            // one writer over all batches, as the app keeps it (UserSpaceFolderIndexEntry.Writer)
            UserSpaceWriter writer = engine.OpenWriter(0, threads: 1, lowPriority: true);
            for (int start = 0; start < documents.Count; start += BatchMaxPdfs)
            {
                long t0 = Stopwatch.GetTimestamp();
                foreach (var document in documents.Skip(start).Take(BatchMaxPdfs))
                    writer.PutDocument(UserSpaceFolderIndexPaths.EngineForm(document.Path), document.Stamp, document.Lines, storeText: false);
                long t1 = Stopwatch.GetTimestamp();
                writer.Commit();
                long t2 = Stopwatch.GetTimestamp();
                putTicks += t1 - t0;
                commitTicks += t2 - t1;
            }
            Result("stage.put", Ms(putTicks));
            Result("stage.commit", Ms(commitTicks));
            long m0 = Stopwatch.GetTimestamp();
            writer.Dispose();
            engine.OpenWriter(0, threads: 1, lowPriority: false).MergeAndClose();
            long m1 = Stopwatch.GetTimestamp();
            engine.Index.BuildFmSidecar();
            long m2 = Stopwatch.GetTimestamp();
            Result("stage.merge", Ms(m1 - m0));
            Result("stage.fm", Ms(m2 - m1));
            Result("stage.total", Ms(extractTicks + linesTicks + putTicks + commitTicks + (m2 - m0)));
            return IndexDigest("stages", pdfDir, engine);
        }
    }

    /// <summary>PDFium's time per call kind, the same reads as ExtractFile (probe included).</summary>
    private static unsafe void Breakdown(string[] pdfs)
    {
        long open = 0, loadPage = 0, textPage = 0, getText = 0, close = 0;
        foreach (string path in pdfs)
        {
            long t0 = Stopwatch.GetTimestamp();
            PdfiumOpenFiles.OwnedDocument owned;
            try { owned = PdfiumOpenFiles.OpenOwned(path); }
            catch (InvalidDataException) { continue; }
            using PdfiumOpenFiles.OwnedDocument ownedScope = owned;
            int count;
            lock (PdfiumTextExtractor.Gate) count = PdfiumNative.GetPageCount(owned.Document);
            open += Stopwatch.GetTimestamp() - t0;
            bool blank = true;
            for (int i = 0; i < count; i++)
            {
                string text = "";
                lock (PdfiumTextExtractor.Gate)
                {
                    long a = Stopwatch.GetTimestamp();
                    nint page = PdfiumNative.LoadPage(owned.Document, i);
                    long b = Stopwatch.GetTimestamp();
                    loadPage += b - a;
                    if (page == 0) { blank = false; continue; }
                    nint tp = PdfiumNative.TextLoadPage(page);
                    long c = Stopwatch.GetTimestamp();
                    textPage += c - b;
                    if (tp != 0)
                    {
                        int n = PdfiumNative.TextCountChars(tp);
                        if (n > 0)
                        {
                            char[] buffer = new char[n + 1];
                            int written;
                            fixed (char* p = buffer) written = PdfiumNative.TextGetText(tp, 0, n, p);
                            text = new string(buffer, 0, Math.Max(0, written - 1));
                        }
                        long d = Stopwatch.GetTimestamp();
                        getText += d - c;
                        PdfiumNative.TextClosePage(tp);
                    }
                    long e = Stopwatch.GetTimestamp();
                    PdfiumNative.ClosePage(page);
                    close += Stopwatch.GetTimestamp() - e;
                }
                blank &= string.IsNullOrWhiteSpace(text);
                if (i + 1 == ScanProbePages && blank && count > ScanProbePages) break;
            }
        }
        Result("pdfium.open", Ms(open));
        Result("pdfium.load_page", Ms(loadPage));
        Result("pdfium.text_load_page", Ms(textPage));
        Result("pdfium.get_text", Ms(getText));
        Result("pdfium.close", Ms(close));
    }

    private static string Pipeline(string pdfDir, string indexDir)
    {
        Fresh(indexDir);
        using var engine = UserSpaceIndex.Create(Path.Combine(indexDir, "engine"));
        var meta = new UserSpaceFolderIndexMeta { Folder = pdfDir };
        var entry = new UserSpaceFolderIndexEntry(pdfDir, indexDir, engine, meta);
        var pdfText = new UserSpaceFolderIndexPdfText(() => { });
        var clock = Stopwatch.StartNew();
        using (pdfText.HoldForPass(entry))
            UserSpaceFolderIndexPass.Run(entry, Array.Empty<string>(), () => { }, path => pdfText.Queue(entry, path), CancellationToken.None);
        pdfText.QueueWaiting(entry);
        double pass = clock.Elapsed.TotalMilliseconds;
        // done = nothing waiting and the PDF thread idle (its merge after the pass's end marker included), seen 3 times
        int idle = 0;
        while (idle < 3)
        {
            Thread.Sleep(20);
            bool waiting;
            lock (entry.State) waiting = meta.PdfsWaitingForText.Count > 0;
            idle = !waiting && !pdfText.IsBusy ? idle + 1 : 0;
        }
        double total = clock.Elapsed.TotalMilliseconds - 40;   // the two confirming polls after the end
        pdfText.Dispose();
        entry.CloseWriter();
        Result("pipeline.pass", pass);
        Result("pipeline.total", total);
        using (var workers = new PdfTextWorkers()) Console.WriteLine($"{_label}: {workers.Parallelism} PDF readers at once");
        lock (entry.State) Console.WriteLine($"{_label}: pipeline {entry.State.Documents} documents, {entry.State.PdfsFailed} PDFs failed, FM problem '{entry.State.FmSidecarProblem}'");
        return IndexDigest("pipeline", pdfDir, engine);
    }

    /// <summary>A build cut off three ways, each gone on with and ending as the build that was not (the same digest, one segment,
    /// no file of another): a pause (its writer closes, nothing merges), an exit while PDFs are read (prompt, no helper process
    /// left; the index opened again does not merge before its PDFs are in) and an exit during the merge of all segments.</summary>
    private static bool CutOff(string pdfDir, string indexDir, string wantedDigest)
    {
        Fresh(indexDir);
        string engineDir = Path.Combine(indexDir, "engine");
        bool ok = true;
        void Check(bool good, string what) { Console.WriteLine($"{(good ? "ok" : "FAIL")} {_label}: {what}"); ok &= good; }
        var meta = new UserSpaceFolderIndexMeta { Folder = pdfDir };
        int Waiting(UserSpaceFolderIndexEntry entry) { lock (entry.State) return meta.PdfsWaitingForText.Count; }
        void Pass(UserSpaceFolderIndexEntry entry, UserSpaceFolderIndexPdfText pdfText)
        {
            entry.WriteGate.Wait();
            try
            {
                using (pdfText.HoldForPass(entry))
                    UserSpaceFolderIndexPass.Run(entry, Array.Empty<string>(), () => { }, path => pdfText.Queue(entry, path), CancellationToken.None);
            }
            finally { entry.WriteGate.Release(); }
            pdfText.QueueWaiting(entry);
        }
        void Idle(UserSpaceFolderIndexPdfText pdfText) { for (int idle = 0; idle < 3; idle = pdfText.IsBusy ? 0 : idle + 1) Thread.Sleep(20); }
        void UntilPut(UserSpaceFolderIndexEntry entry, int documents) { while (entry.Engine.Documents().Count < documents && Waiting(entry) > 0) Thread.Sleep(5); }
        int total;

        using (var engine = UserSpaceIndex.Create(engineDir))
        {
            var entry = new UserSpaceFolderIndexEntry(pdfDir, indexDir, engine, meta);
            var pdfText = new UserSpaceFolderIndexPdfText(() => { });
            Pass(entry, pdfText);
            total = engine.Documents().Count + Waiting(entry);
            UntilPut(entry, total / 4);
            // the pause, as UserSpaceFolderIndexes.SetPausedAsync does it
            var clock = Stopwatch.StartNew();
            meta.Paused = true;
            entry.PauseStop.Cancel();
            entry.WriteGate.Wait();
            entry.StopMerging();
            entry.WriteGate.Release();
            Result("pause", clock.Elapsed.TotalMilliseconds);
            Idle(pdfText);
            int put = engine.Documents().Count;
            Check(put < total && entry.NeedsMerge, $"paused midway ({put} of {total} documents), its merge still to come");
            Thread.Sleep(500);
            Check(engine.Documents().Count == put, "nothing is put while paused");
            meta.Paused = false;
            entry.PauseStop = new CancellationTokenSource();
            Pass(entry, pdfText);
            UntilPut(entry, total / 2);
            clock.Restart();
            pdfText.Dispose();
            entry.CloseWriter();
            double stop = clock.Elapsed.TotalMilliseconds;
            Result("stop.dispose", stop);
            Thread.Sleep(500);
            string name = Process.GetCurrentProcess().ProcessName;
            int others = Process.GetProcessesByName(name).Count(p => p.Id != Environment.ProcessId);
            Check(others == 0 && stop < 10_000, $"stopped midway: {engine.Documents().Count} documents put, {Waiting(entry)} PDFs still waiting, {others} helper processes left");
        }

        using (var engine = UserSpaceIndex.Open(engineDir))
        {
            var entry = new UserSpaceFolderIndexEntry(pdfDir, indexDir, engine, meta);
            entry.StopMerging();   // as UserSpaceFolderIndexes.OpenEntry: PDFs wait
            Check(Waiting(entry) > 0 && !engine.Index.BackgroundMergeRunning, "opened again with PDFs waiting: no merge before them");
            var pdfText = new UserSpaceFolderIndexPdfText(() => { });
            Pass(entry, pdfText);
            while (Waiting(entry) > 0) Thread.Sleep(1);
            // all put: the merge of all segments is starting or running now
            var clock = Stopwatch.StartNew();
            pdfText.Dispose();
            entry.CloseWriter();
            Result("stop.merge", clock.Elapsed.TotalMilliseconds);
            Check(engine.Documents().Count == total, $"every PDF is in ({engine.Documents().Count} of {total})");
            Console.WriteLine($"{_label}: stopped at the merge with {Segments(engineDir)} segments");
        }

        using (var engine = UserSpaceIndex.Open(engineDir))
        {
            engine.Index.WaitBackgroundMerge();   // the engine starts it again by itself on the open
            Check(!engine.Index.BackgroundMergePending, "opened again: the merge that was cut off is done");
            Check(IndexDigest("cut off", pdfDir, engine) == wantedDigest, "the index equals the one built in one go");
        }
        int left = Segments(engineDir);
        Check(left == 1, $"files of {left} segment(s) are left");
        try { Directory.Delete(indexDir, recursive: true); Check(true, "the closed index's directory can be deleted at once"); }
        catch (IOException exception) { Check(false, "the closed index's directory is held: " + exception.Message); }
        return ok;
    }

    /// <summary>The segments that have files in the directory (a file name starts with its segment's id), the index's or left over.</summary>
    private static int Segments(string engineDir) =>
        Directory.GetFiles(engineDir).Select(f => Path.GetFileName(f)).Where(n => n.Length > 32 && n[..32].All(char.IsAsciiHexDigit)).Select(n => n[..32]).Distinct().Count();

    private static string IndexDigest(string name, string pdfDir, UserSpaceIndex engine)
    {
        var text = new StringBuilder();
        foreach (UserDocumentInfo document in engine.Documents().OrderBy(d => d.Path, StringComparer.Ordinal))
            text.Append(Relative(pdfDir, UserSpaceFolderIndexPaths.WindowsForm(document.Path))).Append('\u0001').Append(document.Lines).Append('\u0002');
        long hits = 0;
        foreach (string word in Words)
        {
            using SearchSession session = engine.Index.Search(new SearchOptions(new[] { new WordSpec(word) }));
            List<long> ids = session.AllHits().Select(h => h.LineId).ToList();
            hits += ids.Count;
            text.Append(word).Append(':');
            foreach (UserLineSource? source in engine.LineSources(ids)
                         .OrderBy(s => s?.Path, StringComparer.Ordinal).ThenBy(s => s?.Locator ?? -1).ThenBy(s => s?.Line ?? -1))
                text.Append(source is null ? "?" : $"{Relative(pdfDir, UserSpaceFolderIndexPaths.WindowsForm(source.Path))}#{source.Locator}#{source.Line}").Append(',');
            text.Append('\u0002');
        }
        string digest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text.ToString())));
        Console.WriteLine($"{_label}: {name} index: {engine.Documents().Count} documents, {hits} hits of {Words.Length} words");
        Console.WriteLine($"DIGEST {_label} index {digest}");
        return digest;
    }

    private static void Fresh(string directory)
    {
        if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
        Directory.CreateDirectory(directory);
    }

    private static double Ms(long ticks) => ticks * 1000.0 / Stopwatch.Frequency;
}
