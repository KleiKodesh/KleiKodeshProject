using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.SeforimDbReading.OtzariaIndex;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Kitvei HaKodesh on Otzaria's shared index (Core OtzariaSharedIndex), at the coordinator's surface - what the
/// service calls - on a generated library laid out as Otzaria's (books/seforim.db beside index/library):
/// - the coordinator picks Otzaria's folder and builds Otzaria's format there in the background (needs-build false
///   after), never its own index;
/// - every query, at word distances 3, 10 and 1000 and in order at 5, finds the same lines as this app's own index (the words
///   checked on the text) over a copy of the same library: the engine decides from the positions alone;
/// - only the rows shown get a window: a broad search marks its first screen only (the seeded hits); the others are
///   marked from their text with the search's saved matcher when asked for, equal to the own index's window for a line
///   without footnotes (word distance included: what the relevance sort reads), a word in a footnote marked too, and
///   the same on the own index as its search located them; also after the index changed or was closed;
/// - the same code serves both indexes (no Otzaria search path): the in-book substring candidates (LinesSearch)
///   answer and hold the own index's, a resumed stream continues after its last position, notebook
///   completion offers the own index's words;
/// - Otzaria's book order is its own: with another catalog order the in-book search and a resume still hold; results
///   of another state of the index are searched again (the stream's stamp)
///   whole, whatever the caller holds; a merge alone makes another state;
/// - searches never hold up a change of the index, even when their page takes no frames: they stop, say so, and the
///   index is closed and replaced; a step that failed is tried again;
/// - a hit opens at its words in the stored line, or at the footnote holding one;
/// - a changed book (text and contentHash) reaches the search after RebuildIfDbChanged (the per-book update);
/// - two coordinators (two programs) updating the folder at once after another change: both finish, the folder
///   holds the change once and searches as before.
/// Run: --otzaria-index-selftest
/// </summary>
internal static class OtzariaSharedIndexCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static readonly string[] Words = { "אלפא", "בית", "גימל", "דלת", "שלום", "תורה", "ברכה", "מים", "אור", "דבר", "חסד", "אמת" };

    private static void Log(FtsIndexLogLevel level, string message, Exception? ex)
    {
        if (level >= FtsIndexLogLevel.Warning) Console.WriteLine("    [" + level + "] " + message + (ex == null ? "" : " | " + ex.Message));
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(Path.GetTempPath(), "otz-shared-selftest-" + Guid.NewGuid().ToString("N"));
        try
        {
            string otzDb = Path.Combine(dir, "otzaria", "books", "seforim.db");
            Directory.CreateDirectory(Path.GetDirectoryName(otzDb)!);
            string folder = Path.Combine(dir, "otzaria", "index", "library");
            Directory.CreateDirectory(folder);
            CreateDb(otzDb);
            string ownDb = Path.Combine(dir, "own", "lib", "seforim.db");
            Directory.CreateDirectory(Path.GetDirectoryName(ownDb)!);
            File.Copy(otzDb, ownDb);
            Quiet(otzDb);
            Quiet(ownDb);

            var otz = new SeforimDbFtsIndexCoordinator(otzDb, Path.Combine(dir, "app", "FtsIndex"), indexIsExternal: false, log: Log);
            var own = new SeforimDbFtsIndexCoordinator(ownDb, Path.Combine(dir, "app", "FtsIndexOwn"), indexIsExternal: false, log: Log, useOtzariaIndex: false);
            Check(string.Equals(otz.OtzariaIndexFolder, folder, StringComparison.OrdinalIgnoreCase), "Otzaria's folder chosen: " + otz.OtzariaIndexFolder);
            Check(own.OtzariaIndexFolder == null, "the own coordinator keeps its own index");
            Check(WaitReady(otz), "Otzaria's index built in the background");
            Check(!OtzariaIndexFormat.NeedsBuild(folder), "the folder holds Otzaria's format");
            Check(!Directory.Exists(Path.Combine(dir, "app", "FtsIndex")) || !File.Exists(Path.Combine(dir, "app", "FtsIndex", "meta.json")),
                "no own index built beside the app");
            Check(WaitReady(own), "own index built");

            SameLines(otz, own, Queries);
            OnlyShownRows(otz, own, "אלפא");
            LinesSearch(otz, own, otzDb, new[] { "לפ", "ית גי", "שלום" }, new[] { 1, 2, 3, 4 });
            Resume(otz, "אלפא");
            Relevance(otz, own, "אלפא");
            Relevance(otz, own, "בית גימל");
            Relevance(otz, own, "שלום תורה");
            Relevance(otz, own, "גימל בית");
            Relevance(otz, own, "אלפ*");
            Relevance(otz, own, "גימ* בית");
            Relevance(otz, own, "בית גימל", ordered: true);
            Relevance(otz, own, "אור דבר אמת", ordered: true);
            Relevance(otz, own, "אמת אור דבר");
            Relevance(otz, own, "\"בית גימל\"");
            Relevance(otz, own, "\"גימל בית\"");
            Relevance(otz, own, "שמש*");
            foreach (string tied in new[] { "בית גימל", "גימל בית", "אמת אור דבר", "שמש*" })
            {
                BestOfTiedWindows(own, tied);
                BestOfTiedWindows(otz, tied, own);
            }
            foreach (string q in Queries.Append("שמש*"))
                foreach (var (distance, ordered) in new[] { (3, false), (10, false), (5, true) })
                    MarkedAsSearched(own, q, distance, ordered);
            RefusedMatcher(otz, "אלפא");
            OneSource(otz, "בית גימל");
            OneSource(otz, "אלפא");
            Completion(otz, own, otzDb, new[] { "יוסף ראובן שמעון ", "ראובן שמעון לו" }, requireAll: true);
            MiddleNote();
            // no footnote among the first hits holds both words, near each other: every word marked is a line's
            HitPlaces(otz, otzDb, "בית גימל", inNotes: false);
            HitPlaces(otz, otzDb, "אלפא", inNotes: true);
            OrderChanged(otz, otzDb);
            StaleStamp(otz, otzDb, "אלפא");
            AfterMerge(otz, folder, "אלפא");
            TakesTurns(otz, "אלפא");
            ScopeKeysWithoutLines(dir, otzDb);
            ChangedBook(otz, otzDb, folder);
            TwoUpdatersAtOnce(otz, otzDb, folder, dir);
            var held = otz.Search("בית גימל", 0, 10, false, 8);
            var rows = held.Results.TakeLast(20).Select(h => h.LineId).ToList();
            string open = Marks(otz.MarkLines(held.Matcher!, rows, 8));
            Check(WaitIdle(otz) && otz.ReleaseIdleResources() && open.Length > 0 && Marks(otz.MarkLines(held.Matcher!, rows, 8)) == open && !otz.GetEngine().IsOpen,
                  "held rows marked the same with the index closed, and it stays closed");
            otz.Shutdown();
            own.Shutdown();
            Extras(dir, otzDb, ownDb, folder);
        }
        catch (Exception ex)
        {
            Check(false, "threw: " + ex);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* temp */ }
        }
        Console.WriteLine(_failures == 0 ? "otzaria shared-index selftest: PASS" : $"otzaria shared-index selftest: {_failures} FAILURES");
        return _failures;
    }

    /// <summary>
    /// Extra libraries beside Otzaria's index: this app indexes only the extra libraries, in Otzaria's format, and
    /// searches them with Otzaria's index as its peer - one stream, the main library's hits first - never building its
    /// own index of the main library again. The results equal the own index over the main and the extra library.
    /// </summary>
    private static void Extras(string dir, string otzDb, string ownDb, string folder)
    {
        string extraDb = Path.Combine(dir, "extra", "seforim.db");
        Directory.CreateDirectory(Path.GetDirectoryName(extraDb)!);
        CreateDb(extraDb);
        using (var c = new SqliteConnection("Data Source=" + extraDb + ";Pooling=False"))
        {
            c.Open();
            using var cmd = c.CreateCommand();
            // words found only in the extra library, on a line without a footnote
            cmd.CommandText = "UPDATE line SET content = 'דתן אבירם קרח און' WHERE id = 90001";
            cmd.ExecuteNonQuery();
        }
        Quiet(extraDb);
        // the main library as it is now (the update checks above changed Otzaria's copy)
        ownDb = Path.Combine(dir, "own2", "seforim.db");
        Directory.CreateDirectory(Path.GetDirectoryName(ownDb)!);
        File.Copy(otzDb, ownDb);
        Quiet(ownDb);
        var library = new global::KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary(1, extraDb, "extra");
        bool removed = false;
        IReadOnlyList<global::KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary> Libraries() =>
            removed ? Array.Empty<global::KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary>() : new[] { library };
        string appIndex = Path.Combine(dir, "app2", "FtsIndex");
        var otz = new SeforimDbFtsIndexCoordinator(otzDb, appIndex, false, Log, null, null, null, true, Libraries);
        var own = new SeforimDbFtsIndexCoordinator(ownDb, Path.Combine(dir, "app2", "FtsIndexOwn"), false, Log, null, null, null, false, Libraries);
        try
        {
            Check(otz.OtzariaIndexFolder != null, "extra libraries: Otzaria's index still searched");
            Check(WaitReady(otz), "extra libraries: their index built beside Otzaria's");
            string extras = Path.Combine(dir, "app2", "FtsIndex-OtzariaExtras");
            Check(File.Exists(Path.Combine(extras, "meta.json")), "extra libraries: their own index beside the app: " + extras);
            Check(!File.Exists(Path.Combine(appIndex, "meta.json")), "extra libraries: no own index of the main library built");
            Check(!OtzariaIndexFormat.NeedsBuild(folder), "extra libraries: Otzaria's folder untouched (still its format)");
            Check(WaitReady(own), "extra libraries: own index over both built");

            var only = otz.Search("דתן אבירם", 0, 10, false, 8);
            Check(only.Results.Count == 1 && only.Results[0].LineId == (1L << 40) + 90001 && only.Results[0].BookId == 50_000_000 + 4,
                  $"extra libraries: a line of the extra library found, lifted ids: {string.Join(",", only.Results.Select(h => h.LineId + "/" + h.BookId))}");
            var markedExtra = otz.MarkLines(only.Matcher!, new[] { only.Results[0].LineId }, 8);
            Check(markedExtra.Hits.Count == 1 && markedExtra.Hits[0].SnippetMarks.Length == 6 && Marks(markedExtra) == only.Results[0].LineId + ": " + Snippet(only.Results[0], only.Terms),
                  "extra libraries: its line marked with the search's matcher: " + Marks(markedExtra));
            CancelledInMerge(Path.Combine(dir, "app2", "cancelled"), folder, Libraries());
            var texts = otz.SnippetTexts(only.Results.Select(h => h.LineId).ToList(), Array.Empty<long>());
            Check(texts.Count == 1 && texts[0].Text.Contains("אבירם"), "extra libraries: its text read from the extra library");

            var stream = otz.Search("אלפא", 0, 10, false, 8);
            var positions = stream.Results.Select(h => h.IndexPosition).ToList();
            int firstExtra = stream.Results.FindIndex(h => h.LineId >= 1L << 40);
            Check(firstExtra > 0 && stream.Results.Skip(firstExtra).All(h => h.LineId >= 1L << 40)
                  && positions.Zip(positions.Skip(1)).All(p => p.First < p.Second),
                  $"extra libraries: one stream in position order, the main library's hits first ({firstExtra} of {stream.Results.Count})");

            var noted = NotedLines(otzDb);
            foreach (long id in NotedLines(extraDb)) noted.Add((1L << 40) + id);
            SameLines(otz, own, new[] { "אלפא", "בית גימל", "\"מים דבר\"", "שלום | תורה ברכה", "דתן אבירם" }, noted);
            Relevance(otz, own, "בית גימל");
            LinesSearch(otz, own, extraDb, new[] { "לפ" }, new[] { 50_000_000 + 1 }, lifted: true);

            // whether the extras are attached is decided once per open index, not by opening their index at every read
            string meta = Path.Combine(extras, "meta.json");
            File.Move(meta, meta + ".away");
            var stillRead = otz.SnippetTexts(only.Results.Select(h => h.LineId).ToList(), Array.Empty<long>());
            File.Move(meta + ".away", meta);
            Check(stillRead.Count == 1 && stillRead[0].Text.Contains("אבירם"), "extra libraries: a row's text read without opening their index again");

            // the extra library removed: Otzaria's index alone again, at once - though two searches are mid-stream and
            // their pages take no more frames (the second superseded the first)
            var takesFrames = new TaskCompletionSource();
            (Task Running, List<FtsStreamChunk> Frames) Stalled()
            {
                var frames = new List<FtsStreamChunk>();
                using var streaming = new ManualResetEventSlim();
                var running = Task.Run(() => otz.StreamSearch("אלפא", 10, false, 8, async chunk =>
                {
                    frames.Add(chunk);
                    if (chunk.Results.Count == 0) return;
                    if (!takesFrames.Task.IsCompleted) streaming.Set();
                    await takesFrames.Task;
                }, CancellationToken.None));
                Check(streaming.Wait(TimeSpan.FromSeconds(30)), "a search is mid-stream");
                return (running, frames);
            }
            var superseded = Stalled();
            var stopped = Stalled();
            // something else holds a file of the folder: Windows refuses to delete it, so the step fails, then is tried again
            var holding = new FileStream(Path.Combine(extras, "held.tmp"), FileMode.Create, FileAccess.Write, FileShare.None);
            removed = true;
            var change = Task.Run(() => otz.RebuildIfDbChanged());
            Check(change.Wait(TimeSpan.FromSeconds(30)), "extra library removed: pages that take no frames do not hold up the change");
            if (OperatingSystem.IsWindows())
            {
                Thread.Sleep(2000);
                Check(!otz.Status().IsReady && !otz.Status().Failed, "extra library removed: its index cannot be deleted yet: not ready, and not given up");
            }
            holding.Dispose();
            Check(WaitReady(otz), "extra library removed: ready, the failed step tried again");
            Check(!stopped.Running.IsCompleted, "the stopped search's connection is not handed back while a frame is being written");
            takesFrames.SetResult();
            Check(Task.WaitAll(new[] { superseded.Running, stopped.Running }, TimeSpan.FromSeconds(30)), "both searches ended");
            Check(stopped.Frames[^1].Stopped && !stopped.Frames.Any(c => c.Done || c.Error != null), "the stopped search says that it was stopped, not that it is done");
            Check(superseded.Frames[^1].Superseded && !superseded.Frames.Any(c => c.Stopped || c.Done || c.Error != null),
                  "the superseded one says that a newer search ended it, not that it is done");
            var after = otz.Search("אלפא", 0, 10, false, 8);
            Check(after.Results.Count == firstExtra && after.Results.All(h => h.LineId < 1L << 40),
                  $"extra library removed: only the main library's hits ({after.Results.Count}, was {firstExtra} of {stream.Results.Count})");
            Check(otz.Search("דתן אבירם", 0, 10, false, 8).Results.Count == 0, "extra library removed: its line no longer found");
            Check(!Directory.Exists(Path.Combine(dir, "app2", "FtsIndex-OtzariaExtras")), "extra library removed: its index folder deleted");
        }
        finally
        {
            otz.Shutdown();
            own.Shutdown();
        }
    }

    /// <summary>The extra libraries' index build cancelled once every line is committed: it stops, what it committed is
    /// kept and current, and the merge and the sidecar are made up for later, once.</summary>
    private static void CancelledInMerge(string extras, string folder, IReadOnlyList<global::KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary> libraries)
    {
        using var stop = new CancellationTokenSource();
        bool cancelled = false;
        try { OtzariaExtrasIndex.Build(extras, folder, libraries, new CancelAt("merging", stop), stop.Token); }
        catch (OperationCanceledException) { cancelled = true; }
        Check(cancelled && OtzariaExtrasIndex.IsCurrent(extras, folder, libraries), $"extra libraries: cancelled in the merge ({cancelled}), the committed index is kept and current");
        bool finished = OtzariaExtrasIndex.FinishMerge(extras, CancellationToken.None);
        Check(finished && !OtzariaExtrasIndex.FinishMerge(extras, CancellationToken.None) && OtzariaExtrasIndex.IsCurrent(extras, folder, libraries),
              $"extra libraries: the merge and the sidecar made up for once ({finished})");
    }

    private sealed class CancelAt(string stage, CancellationTokenSource stop) : IProgress<OtzariaBuildProgress>
    {
        public void Report(OtzariaBuildProgress value) { if (value.Stage == stage) stop.Cancel(); }
    }

    private static readonly string[] Queries = { "אלפא", "בית גימל", "שלום תורה", "אור אמת", "\"מים דבר\"", "חסד ברכה דלת", "גימל אלפא",
                                                 "שלום | תורה ברכה", "\"אור אמת\" חסד" };

    /// <param name="noted">Lines with footnotes (the real library): Otzaria's index holds such a line with its footnotes
    /// laid out after it, one document, so a query whose words meet across the line and its footnote finds the line
    /// there and not on the own index (the footnote is its own document there); for them only "the own index's lines
    /// are found too" holds. Null: every line compared exactly.</param>
    private static void SameLines(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own, string[] queries,
        HashSet<long>? noted = null)
    {
        foreach (string q in queries)
            foreach (var (distance, ordered) in new[] { (3, false), (10, false), (1000, false), (5, true) })
            {
                var a = otz.Search(q, 0, distance, ordered, 8);
                var b = own.Search(q, 0, distance, ordered, 8);
                Check(a.Ready && b.Ready && a.Error == null && b.Error == null, $"\"{q}\" d={distance}: both answer ({a.Error}{b.Error})");
                // as sets: the own index streams a book's footnote hits after the book (its notes book)
                var otzLines = a.Results.Select(h => h.LineId).OrderBy(x => x).ToList();
                var ownLines = b.Results.Select(h => SeforimDbNoteIds.SourceLineOf(h.LineId)).Distinct().OrderBy(x => x).ToList();
                bool same = noted == null
                    ? otzLines.SequenceEqual(ownLines)
                    : otzLines.Where(id => !noted.Contains(id)).SequenceEqual(ownLines.Where(id => !noted.Contains(id)))
                      && ownLines.Where(noted.Contains).All(new HashSet<long>(otzLines).Contains);
                if (noted != null)
                    Console.WriteLine($"         lines with footnotes: {otzLines.Count(noted.Contains)} on Otzaria's index, {ownLines.Count(noted.Contains)} own");
                Check(same && otzLines.Count > 0, $"\"{q}\" d={distance}{(ordered ? " ordered" : "")}: {otzLines.Count} lines on Otzaria's index, {ownLines.Count} on the own index"
                    + (same ? "" : " - only Otzaria's: " + string.Join(",", otzLines.Except(ownLines).Take(8))
                                 + " only own: " + string.Join(",", ownLines.Except(otzLines).Take(8))));
                if (!same)
                    foreach (var t in otz.SnippetTexts(otzLines.Except(ownLines).Concat(ownLines.Except(otzLines)).Take(3).ToList(), Array.Empty<long>()))
                        Console.WriteLine("         " + t.LineId + ": " + t.Text);
            }
    }

    /// <param name="allowedDiffer">Share of compared lines whose window may differ: 0 on the generated library; on a
    /// real one the engine's window (from positions) and FtsLib's text locate may pick another of two equally close
    /// places, or count the words between them otherwise (pointed letters, markup) - printed for the report.</param>
    private static void OnlyShownRows(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own, string query,
        double allowedDiffer = 0)
    {
        var r = otz.Search(query, 0, 10, false, 8);
        int seeded = Math.Min(r.Results.Count, SeforimDbFtsSearcher.SeedSnippetTextHitCount);
        Check(r.Results.Count > SeforimDbFtsSearcher.SeedSnippetTextHitCount, $"a broad search: {r.Results.Count} hits");
        int waiting = r.Results.Count(h => h.SnippetEnd == 0);
        Check(waiting == r.Results.Count - seeded, $"the first screen marked, the other hits wait for their rows: {waiting} of {r.Results.Count}");
        Check(r.Results.Take(seeded).All(h => h.SnippetEnd > h.SnippetStart && h.SnippetMarks.Length >= 3), "the first screen has its windows");
        Check(r.SnippetTexts.Count == seeded, $"seeded texts: {r.SnippetTexts.Count}");
        Check(r.Results.All(h => h.BookId > 0), "every hit has its book (from the index)");

        // three rows further down, as the page asks for them (with the search's matcher)
        Console.WriteLine($"         matcher \"{query}\": {r.Matcher!.Length} bytes");
        var rows = r.Results.Where(h => h.SnippetEnd == 0).Skip(40).Take(3).ToList();
        var windows = otz.MarkLines(r.Matcher!, rows.Select(h => h.LineId).ToList(), 8);
        Check(windows.Hits.Count == 3 && windows.SnippetTexts.Count == 3 && windows.Hits.All(h => h.SnippetEnd > h.SnippetStart && h.SnippetMarks.Length >= 3),
              $"three rows, three windows with their texts ({windows.Hits.Count}, {windows.SnippetTexts.Count})");
        var texts = otz.SnippetTexts(rows.Select(h => h.LineId).ToList(), Array.Empty<long>());
        Check(texts.Count == 3 && texts.All(t => t.Text.IndexOf('\u001F') < 0), "the rows' texts, part breaks shown as spaces");

        // every line without footnotes: the window (and its word distance) equals the own index's
        var all = r.Results.ToList();
        var allWindows = otz.MarkLines(r.Matcher!, all.Select(h => h.LineId).ToList(), 8);
        var ownHits = own.Search(query, 0, 10, false, 8);
        var otzTexts = otz.SnippetTexts(all.Select(h => h.LineId).ToList(), Array.Empty<long>()).ToDictionary(t => t.LineId, t => t.Text);
        var ownTexts = own.SnippetTexts(all.Select(h => h.LineId).ToList(), Array.Empty<long>()).ToDictionary(t => t.LineId, t => t.Text);
        Check(allWindows.Hits.Count >= all.Count * (1 - allowedDiffer), $"every hit marked from its text: {allWindows.Hits.Count} of {all.Count}");
        if (allowedDiffer == 0)
        {
            // each mark, as the page shows it (an inline tag touching a word is inside its mark; the page draws no
            // tags), is the word it names, in the line or in one of its footnotes
            var textOf = allWindows.SnippetTexts.ToDictionary(t => t.LineId, t => t.Text);
            int wrong = 0, inNotes = 0;
            foreach (var w in allWindows.Hits)
                for (int m = 0; m < w.SnippetMarks.Length; m += 3)
                {
                    if (System.Text.RegularExpressions.Regex.Replace(textOf[w.LineId].Substring(w.SnippetMarks[m], w.SnippetMarks[m + 1]), "<[^>]*>", "") != allWindows.Terms[w.SnippetMarks[m + 2]])
                    {
                        wrong++;
                        Console.WriteLine($"         line {w.LineId}, mark at {w.SnippetMarks[m]}+{w.SnippetMarks[m + 1]} for \"{allWindows.Terms[w.SnippetMarks[m + 2]]}\" in \"{textOf[w.LineId]}\"");
                    }
                    if (w.SnippetMarks[m] >= ownTexts[w.LineId].Length) inNotes++;
                }
            Check(wrong == 0 && inNotes > 0, $"marks stand on their words: {wrong} do not, {inNotes} in footnotes");
        }
        var ownOf = ownHits.Results.ToDictionary(h => h.LineId);
        int compared = 0, differ = 0, invalid = 0;
        foreach (var w in allWindows.Hits)
        {
            var o = ownOf.GetValueOrDefault(w.LineId);
            // a line with a footnote reads otherwise on Otzaria's index (the note laid out after it)
            if (o == null || !ownTexts.TryGetValue(w.LineId, out var ot) || otzTexts[w.LineId] != ot) continue;
            compared++;
            bool same = o.SnippetStart == w.SnippetStart && o.SnippetEnd == w.SnippetEnd && o.WordDistance == w.WordDistance
                        && o.SnippetMarks.Where((_, i) => i % 3 != 2).SequenceEqual(w.SnippetMarks.Where((_, i) => i % 3 != 2));
            bool valid = w.SnippetEnd > w.SnippetStart && w.SnippetMarks.Length >= 3
                         && w.SnippetMarks.Where((_, i) => i % 3 == 0).All(m => m >= w.SnippetStart && m < w.SnippetEnd);
            if (!valid) invalid++;
            if (!same && differ++ < 3)
            {
                Console.WriteLine($"         line {w.LineId}: window {w.SnippetStart}-{w.SnippetEnd} d{w.WordDistance} [{string.Join(",", w.SnippetMarks)}], own {o.SnippetStart}-{o.SnippetEnd} d{o.WordDistance} [{string.Join(",", o.SnippetMarks)}]");
                Console.WriteLine("           " + Head(ot.Substring(Math.Min(w.SnippetStart, o.SnippetStart))));
            }
        }
        Check(invalid == 0, $"every window holds its marks: {invalid} not");
        Check(compared > all.Count / 2 && differ <= compared * allowedDiffer, $"windows equal the own index's: {compared} lines compared, {differ} differ");
    }

    /// <summary>
    /// On Otzaria's index every hit of a search carries its word distance and its best window's terms, read from the
    /// positions by the search's own session: the distance equals the window marked on the text; both are the same
    /// whatever the context shown, on either index; the hits within a smaller distance are exactly those a search with
    /// that distance finds (the page's distance filter); and the relevance key (fullTextSearchRelevance.ts, ported
    /// below) and the order it gives equal the own index's for the lines whose text reads the same on both (no
    /// footnote laid out). <paramref name="allowedDiffer"/>: as in OnlyShownRows.
    /// Several windows can be equally tight in any order or with an expansion: both take the best of them (typed
    /// order, typed words: BestOfTiedWindows).
    /// </summary>
    private static void Relevance(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own, string query,
        double allowedDiffer = 0, bool ordered = false)
    {
        var r = otz.Search(query, 0, 10, ordered, 8);
        var ids = r.Results.Select(h => h.LineId).ToList();
        var located = otz.MarkLines(r.Matcher!, ids, 8);
        var ownHits = own.Search(query, 0, 10, ordered, 8);
        var otzTexts = otz.SnippetTexts(ids, Array.Empty<long>()).ToDictionary(t => t.LineId, t => t.Text);
        var ownTexts = own.SnippetTexts(ids, Array.Empty<long>()).ToDictionary(t => t.LineId, t => t.Text);
        var loc = located.Hits.ToDictionary(h => h.LineId);
        var mine = ownHits.Results.ToDictionary(h => h.LineId);
        var typed = TypedWords(query);
        int distanceDiffer = 0, compared = 0, differ = 0;
        var keys = new List<(int Streamed, int Own)>();   // the compared lines, in streamed order
        foreach (var h in r.Results)
        {
            if (loc.TryGetValue(h.LineId, out var l) && l.WordDistance != h.WordDistance) distanceDiffer++;
            if (!mine.TryGetValue(h.LineId, out var o) || !ownTexts.TryGetValue(h.LineId, out var ot)
                || !otzTexts.TryGetValue(h.LineId, out var xt) || xt != ot) continue;
            compared++;
            int a = RelevanceKey(typed, h.WordDistance, SortTerms(h, r.Terms));
            int b = RelevanceKey(typed, o.WordDistance, SortTerms(o, ownHits.Terms));
            keys.Add((a, b));
            if (a != b && differ++ < 3)
                Console.WriteLine($"         line {h.LineId}: key {a} [{string.Join(" ", SortTerms(h, r.Terms))}] d{h.WordDistance}, own {b} [{string.Join(" ", SortTerms(o, ownHits.Terms))}] d{o.WordDistance}");
        }
        int withTerms = r.Results.Count(h => h.SortTerms.Length > 0);
        // another context size: the same inputs, hit by hit (only the shown snippet changes)
        string Inputs(FtsHit h, List<string> table) => $"{h.LineId} {h.WordDistance} {string.Join(" ", SortTerms(h, table))}";
        foreach (int context in new[] { 0, 30 })
        {
            var again = otz.Search(query, 0, 10, ordered, context);
            var ownAgain = own.Search(query, 0, 10, ordered, context);
            Check(again.Results.Select(h => Inputs(h, again.Terms)).SequenceEqual(r.Results.Select(h => Inputs(h, r.Terms)))
                  && ownAgain.Results.Select(h => Inputs(h, ownAgain.Terms)).SequenceEqual(ownHits.Results.Select(h => Inputs(h, ownHits.Terms))),
                  $"relevance \"{query}\": the same sort inputs with {context} words of context as with 8, on both indexes");
        }
        Check(withTerms == ids.Count && located.Hits.Count == ids.Count && distanceDiffer <= ids.Count * allowedDiffer,
              $"relevance \"{query}\": sort inputs on {withTerms} of {ids.Count} hits; distance as the marked window: {distanceDiffer} differ");
        foreach (int distance in new[] { 0, 3 })
        {
            var kept = r.Results.Where(h => h.WordDistance <= distance).Select(h => h.LineId).ToList();
            var searched = otz.Search(query, 0, distance, ordered, 8).Results.Select(h => h.LineId).ToList();
            int off = kept.Except(searched).Count() + searched.Except(kept).Count();
            Check(allowedDiffer == 0 ? kept.SequenceEqual(searched) : off <= searched.Count * allowedDiffer,
                  $"distance lowered to {distance} \"{query}\": {kept.Count} held hits kept, {searched.Count} searched, {off} differ");
        }
        Check(compared > ids.Count / 2 && differ <= compared * allowedDiffer,
              $"relevance \"{query}\": key equals the own index's: {compared} lines compared, {differ} differ");
        if (allowedDiffer == 0)   // the sort is stable: equal keys keep the streamed order
            Check(Enumerable.Range(0, keys.Count).OrderBy(i => keys[i].Streamed).SequenceEqual(Enumerable.Range(0, keys.Count).OrderBy(i => keys[i].Own)),
                  $"relevance \"{query}\": the order equals the own index's");
    }

    /// <summary>
    /// On either index: among a line's equally tight windows the sort reads the best one - the typed words in order,
    /// then typed words only, then the earliest. Compared with every window of the line's words tried in turn; some
    /// line must have an earlier window that scores worse, or the check says nothing.
    /// </summary>
    /// <param name="plain">On Otzaria's index: the own one, whose text says which lines have no footnote laid out
    /// (only those are compared).</param>
    private static void BestOfTiedWindows(SeforimDbFtsIndexCoordinator index, string query, SeforimDbFtsIndexCoordinator? plain = null)
    {
        var typed = TypedWords(query);
        var r = index.Search(query, 0, 1000, false, 8);
        var ids = r.Results.Select(h => h.LineId).ToList();
        var texts = index.SnippetTexts(ids, Array.Empty<long>()).ToDictionary(t => t.LineId, t => t.Text);
        if (plain != null)
        {
            var same = plain.SnippetTexts(ids, Array.Empty<long>()).ToDictionary(t => t.LineId, t => t.Text);
            texts = texts.Where(t => same.GetValueOrDefault(t.Key) == t.Value).ToDictionary(t => t.Key, t => t.Value);
        }
        bool star = query.EndsWith('*');   // one word with a suffix star
        int compared = 0, differ = 0, earlierWorse = 0;
        foreach (var h in r.Results)
        {
            if (!texts.TryGetValue(h.LineId, out var text)) continue;
            var words = System.Text.RegularExpressions.Regex.Replace(text, "<[^>]*>", " ").Split(' ', StringSplitOptions.RemoveEmptyEntries);
            bool Matches(string word) => star ? word.StartsWith(typed[0], StringComparison.Ordinal) : typed.Contains(word);
            int span = int.MaxValue, best = 0, earliest = 0;
            for (int left = 0; left < words.Length; left++)
                for (int right = left; right < words.Length && right - left <= span; right++)
                {
                    var window = words.Skip(left).Take(right - left + 1).Where(Matches).ToList();
                    if (star ? window.Count == 0 : typed.Any(t => !window.Contains(t))) continue;
                    int key = RelevanceKey(typed, Math.Max(0, right - left - (typed.Count - 1)), window);
                    if (right - left < span) { span = right - left; best = earliest = key; }
                    else best = Math.Min(best, key);
                    break;
                }
            compared++;
            if (best < earliest) earlierWorse++;
            int read = RelevanceKey(typed, h.WordDistance, SortTerms(h, r.Terms));
            if (read != best && differ++ < 3)
                Console.WriteLine($"         line {h.LineId}: key {read} [{string.Join(" ", SortTerms(h, r.Terms))}], best {best}: {Head(text)}");
        }
        Check(compared > 0 && differ == 0 && earlierWorse > 0,
              $"best of the equally tight windows \"{query}\"{(plain == null ? "" : " on Otzaria's index")}: {compared} lines, {differ} differ, {earlierWorse} with a worse one earlier");
    }

    /// <summary>The own index's lines marked with the search's matcher: the snippets are the ones its search located, the
    /// distance, the order and a quoted phrase kept.</summary>
    private static void MarkedAsSearched(SeforimDbFtsIndexCoordinator own, string query, int distance, bool ordered)
    {
        var r = own.Search(query, 0, distance, ordered, 8);
        if (r.Results.Count == 0) return;
        var marked = own.MarkLines(r.Matcher!, r.Results.Select(h => h.LineId).ToList(), 8);
        var of = marked.Hits.ToDictionary(h => h.LineId, h => Snippet(h, marked.Terms));
        int differ = 0;
        foreach (var h in r.Results)
        {
            string searched = Snippet(h, r.Terms);
            if (of.GetValueOrDefault(h.LineId) != searched && differ++ < 3)
                Console.WriteLine($"         line {h.LineId}: searched {searched}, marked {of.GetValueOrDefault(h.LineId)}");
        }
        Check(differ == 0, $"own index, \"{query}\" d={distance}{(ordered ? " ordered" : "")}: {r.Results.Count} lines marked as the search located them, {differ} differ");
    }

    /// <summary>Damaged bytes are refused (the page then searches again), never marked with.</summary>
    private static void RefusedMatcher(SeforimDbFtsIndexCoordinator otz, string query)
    {
        var r = otz.Search(query, 0, 10, false, 8);
        var ids = r.Results.Take(3).Select(h => h.LineId).ToList();
        foreach (byte[] bytes in new[] { r.Matcher![..^3], Array.Empty<byte>(), new byte[] { 1, 2, 3 } })
        {
            var refused = otz.MarkLines(bytes, ids, 8);
            Check(refused.Refused && refused.Hits.Count == 0, $"a matcher of {bytes.Length} bytes, not a saved one: refused");
        }
        Check(!otz.MarkLines(r.Matcher!, ids, 8).Refused, "the saved one is taken");
    }

    private static string Snippet(FtsHit h, List<string> terms)
    {
        var marks = Enumerable.Range(0, h.SnippetMarks.Length / 3).Select(m => $"{h.SnippetMarks[3 * m]}+{h.SnippetMarks[3 * m + 1]}={terms[h.SnippetMarks[3 * m + 2]]}");
        return $"{h.SnippetStart}-{h.SnippetEnd} f{h.SnippetFlags} [{string.Join(" ", marks)}]";
    }

    private static string Marks(FtsMarkedLines marked) =>
        string.Join("\n", marked.Hits.OrderBy(h => h.LineId).Select(h => h.LineId + ": " + Snippet(h, marked.Terms)));

    /// <summary>
    /// With positions, the first screen's hits (marked at once) and the rest have one source for the
    /// distance and the sort's terms: the search's own session. The marked window carries a distance and marks of its
    /// own, and only its snippet is taken.
    /// </summary>
    private static void OneSource(SeforimDbFtsIndexCoordinator otz, string query)
    {
        var hit = new FtsHit { LineId = 1, WordDistance = 2, SortTerms = new[] { 5, 6 } };
        SeforimDbFtsSearcher.TakeShownWindow(hit, new FtsHit
        {
            LineId = 1, WordDistance = 9, SortTerms = new[] { 7 }, SnippetStart = 3, SnippetEnd = 8, SnippetMarks = new[] { 3, 2, 7 }, Score = 4,
        });
        Check(hit.WordDistance == 2 && hit.SortTerms.SequenceEqual(new[] { 5, 6 }) && hit.SnippetStart == 3 && hit.SnippetEnd == 8
              && hit.SnippetMarks.Length == 3 && hit.SnippetFlags == 0 && hit.Score == 4,
              "a located window gives a hit its snippet, never its distance or sort terms");

        var r = otz.Search(query, 0, 10, false, 8);
        var session = otz.GetEngine().Index.Search(query, withPlacement: false, maxWordDistance: 10, sortInputs: true)
            .ToDictionary(s => s.LineId, s => $"{s.WordDistance} {string.Join(" ", s.WindowTerms)}");
        int seeded = r.Results.Count(h => h.SnippetEnd > 0);
        int off = r.Results.Count(h => !session.TryGetValue(h.LineId, out var s) || s != $"{h.WordDistance} {string.Join(" ", SortTerms(h, r.Terms))}");
        int contextMarks = r.Results.Take(seeded).Count(h => !Terms(h.SnippetMarks, r.Terms).SequenceEqual(SortTerms(h, r.Terms)));
        Check(seeded > 0 && seeded < r.Results.Count && off == 0 && contextMarks > 0,
              $"one source \"{query}\": {seeded} marked of {r.Results.Count}, {off} with other sort inputs than the search's, {contextMarks} whose shown marks hold more");
    }

    /// <summary>
    /// What the sort inputs cost a search on an index with positions: the same walk without them (before) and with them
    /// (after) in turn, the best of five - the first batch (the first screen waits for it) and the whole result. Printed
    /// for the report; checked: the same hits.
    /// </summary>
    private static void SortInputCost(SeforimDbFtsIndexCoordinator otz, string[] queries)
    {
        var index = otz.GetEngine().Index;
        (double First, double All, int Hits) Run(string query, bool sortInputs)
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            double first = 0;
            int hits = 0;
            foreach (var _ in index.Search(query, withPlacement: false, maxWordDistance: 10, sortInputs: sortInputs))
                if (++hits == SeforimDbFtsSearcher.FirstBatchSize) first = clock.Elapsed.TotalMilliseconds;
            double all = clock.Elapsed.TotalMilliseconds;
            return (hits < SeforimDbFtsSearcher.FirstBatchSize ? all : first, all, hits);
        }
        foreach (string query in queries)
        {
            var before = new List<(double First, double All, int Hits)>();
            var after = new List<(double First, double All, int Hits)>();
            for (int i = 0; i < 6; i++)
            {
                var b = Run(query, false);
                var a = Run(query, true);
                if (i == 0) continue;   // warm-up
                before.Add(b);
                after.Add(a);
            }
            Check(before[0].Hits == after[0].Hits, $"sort inputs \"{query}\": {after[0].Hits} hits; first batch {before.Min(x => x.First):F1} -> {after.Min(x => x.First):F1} ms, "
                + $"all {before.Min(x => x.All):F1} -> {after.Min(x => x.All):F1} ms");
        }
    }

    private static List<string> SortTerms(FtsHit hit, List<string> table) => hit.SortTerms.Select(t => table[t]).ToList();

    private static List<string> Terms(int[] marks, List<string> table)
    {
        var terms = new List<string>();
        for (int m = 2; m < marks.Length; m += 3) terms.Add(marks[m] >= 0 && marks[m] < table.Count ? table[marks[m]] : "");
        return terms;
    }

    private static string Plain(string text) =>
        new string(text.Where(c => (c < '\u0591' || c > '\u05C7') && !Quotes.Contains(c)).ToArray()).ToLowerInvariant();

    private const string Quotes = "'\"\u05F3\u05F4\u2018\u2019\u201C\u201D\u201E";

    /// <summary>fullTextSearchRelevance.ts typedWordsOf, for these queries (quotes and stars only).</summary>
    private static List<string> TypedWords(string query) =>
        query.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(w => Plain(w).Trim('*')).ToList();

    /// <summary>fullTextSearchRelevance.ts sortBitsFactory + relevanceKeyOf, without the book penalty (the same on both indexes).</summary>
    private static int RelevanceKey(List<string> typed, int wordDistance, List<string> markTerms)
    {
        var index = new Dictionary<string, int>();
        for (int i = 0; i < typed.Count; i++) index.TryAdd(typed[i], i);
        int IndexOf(string term) => index.TryGetValue(Plain(term), out int i) ? i : -1;
        int inexact = 0, present = 0;
        foreach (var t in markTerms)
        {
            int i = IndexOf(t);
            if (i < 0) inexact = 1;
            else if (i < 31) present |= 1 << i;
        }
        int outOfOrder = 0;
        if ((present & (present - 1)) != 0)
        {
            int next = System.Numerics.BitOperations.TrailingZeroCount(present);
            int left = present & (present - 1);
            foreach (var t in markTerms)
            {
                if (next < 0) break;
                if (IndexOf(t) != next) continue;
                next = left == 0 ? -1 : System.Numerics.BitOperations.TrailingZeroCount(left);
                left &= left - 1;
            }
            outOfOrder = next == -1 ? 0 : 1;
        }
        return wordDistance + outOfOrder * 3 + inexact * 2;
    }

    /// <summary>The in-book search's index step: answered, holding every candidate of the own index.</summary>
    /// <param name="lifted">The books are an extra library's (slot 1): <paramref name="db"/> is that library's file.</param>
    private static void LinesSearch(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own, string db, string[] queries, int[] books,
        bool lifted = false)
    {
        foreach (string q in queries)
            foreach (int book in books)
            {
                var ranges = new[] { new FtsLineRange { BookId = book, FirstLineIndex = 0, LastLineIndex = int.MaxValue } };
                var a = otz.LinesSearch(q, ranges);
                var b = own.LinesSearch(q, ranges);
                var lines = a.LineIds.ToHashSet();
                // unanswered (the index step gives up: too many candidates) = the caller reads the book: as the own index
                bool ok = !a.Answered && !b.Answered ? a.LineIds.Length == 0 : a.Answered && b.Answered && b.LineIds.All(lines.Contains)
                          && a.BookIds.All(x => x == book) && a.LineIds.Length >= b.LineIds.Length;
                // each candidate at its own lineIndex
                if (ok)
                {
                    using var c = new SqliteConnection("Data Source=" + db + ";Pooling=False");
                    c.Open();
                    for (int i = 0; i < a.LineIds.Length && ok; i++)
                    {
                        using var cmd = c.CreateCommand();
                        cmd.CommandText = "SELECT lineIndex FROM line WHERE id = " + (lifted ? a.LineIds[i] - (1L << 40) : a.LineIds[i]);
                        ok = Convert.ToInt32(cmd.ExecuteScalar()) == a.LineIndexes[i];
                    }
                }
                Check(ok, $"LinesSearch \"{q}\" book {book}: answered {a.Answered}, {a.LineIds.Length} candidates (own {b.LineIds.Length})");
            }
    }

    /// <summary>A stream resumed after its 60th hit sends exactly the hits after it, not the whole search again.</summary>
    private static void Resume(SeforimDbFtsIndexCoordinator otz, string query)
    {
        var all = Stream(otz, query, 0, null, out bool _, out string? stamp);
        Check(all.Count > 100, $"a stream: {all.Count} hits");
        Check(!string.IsNullOrEmpty(stamp) && stamp == otz.IndexStamp(), $"the stream names its index: {stamp}");
        if (all.Count <= 60) return;
        long after = all[59].IndexPosition;
        var rest = Stream(otz, query, after, stamp, out bool restarted, out string? again);
        Check(!restarted && again == stamp && rest.Select(h => h.LineId).SequenceEqual(all.Skip(60).Select(h => h.LineId)),
              $"resumed after position {after}: {rest.Count} hits, restarted {restarted} (expected {all.Count - 60})");
    }

    private static List<FtsHit> Stream(SeforimDbFtsIndexCoordinator c, string query, long after, string? heldStamp, out bool restarted, out string? stamp,
        byte[]? skip = null, IReadOnlyList<FtsSearchedScope>? searched = null)
    {
        var hits = new List<FtsHit>();
        bool r = false;
        string? s = null;
        c.StreamSearch(query, 10, false, 8, chunk =>
        {
            r |= chunk.Restarted;
            if (chunk.IndexStamp != null)
            {
                Check(hits.Count == 0, "the index's stamp comes before the hits");
                s = chunk.IndexStamp;
            }
            hits.AddRange(chunk.Results);
            return Task.CompletedTask;
        }, CancellationToken.None, after, searchedScopes: searched, skipPositions: skip, indexStamp: heldStamp).GetAwaiter().GetResult();
        restarted = r;
        stamp = s;
        return hits;
    }

    /// <summary>The library's catalog order changed and no book's text did: Otzaria leaves its index in its own order,
    /// so a book's place in the index cannot be told from the database. The in-book search still finds every line, each
    /// at its own place, and a stream resumes at the right hit. While the index has not taken in a changed database,
    /// the index step does not answer (the caller reads the book).</summary>
    private static void OrderChanged(SeforimDbFtsIndexCoordinator otz, string db)
    {
        var before = otz.Search("אלפא", 0, 10, false, 8).Results.Select(h => h.LineId).ToList();
        void Reorder(string sql, int minutesAgo)
        {
            Exec(db, sql);
            SqliteConnection.ClearAllPools();
            File.SetLastWriteTimeUtc(db, DateTime.UtcNow.AddMinutes(-minutesAgo));
        }
        Reorder("UPDATE book SET orderIndex = 10 - orderIndex", 20);
        Check(!otz.LinesSearch("לפ", new[] { new FtsLineRange { BookId = 2, FirstLineIndex = 0, LastLineIndex = int.MaxValue } }).Answered,
              "database changed, index not yet updated: the in-book index step does not answer");
        otz.RebuildIfDbChanged();
        Check(WaitIdle(otz), "order change taken in");
        Check(otz.Search("אלפא", 0, 10, false, 8).Results.Select(h => h.LineId).SequenceEqual(before), "Otzaria's index keeps its own order");
        foreach (int book in new[] { 1, 2, 3, 4 })
        {
            var expected = LineIndexes(db, "SELECT lineIndex FROM line WHERE bookId = " + book + " AND content LIKE '%לפ%'");
            var found = otz.LinesSearch("לפ", new[] { new FtsLineRange { BookId = book, FirstLineIndex = 0, LastLineIndex = int.MaxValue } });
            Check(found.Answered && found.BookIds.All(b => b == book) && expected.IsSubsetOf(found.LineIndexes),
                  $"another catalog order, book {book}: answered {found.Answered}, {found.LineIndexes.Length} candidates hold the {expected.Count} lines");
            var part = otz.LinesSearch("לפ", new[] { new FtsLineRange { BookId = book, FirstLineIndex = 30, LastLineIndex = 60 } });
            Check(part.LineIndexes.All(i => i >= 30 && i <= 60) && (!part.Answered || expected.Where(i => i >= 30 && i <= 60).All(i => part.LineIndexes.Contains(i))),
                  $"another catalog order, book {book}, lines 30-60: answered {part.Answered}, {part.LineIndexes.Length} candidates");
        }
        Resume(otz, "אלפא");
        Reorder("UPDATE book SET orderIndex = 10 - orderIndex", 10);
        otz.RebuildIfDbChanged();
        Check(WaitIdle(otz), "order change taken back");
    }

    private static HashSet<int> LineIndexes(string db, string sql)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly;Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        using var r = cmd.ExecuteReader();
        var rows = new HashSet<int>();
        while (r.Read()) rows.Add(r.GetInt32(0));
        return rows;
    }

    /// <summary>Results held from an index that changed since: the search runs from the start and says so, whatever
    /// the caller holds; a change of the index changes its stamp.</summary>
    private static void StaleStamp(SeforimDbFtsIndexCoordinator otz, string db, string query)
    {
        var all = Stream(otz, query, 0, null, out bool _, out string? stamp);
        var again = Stream(otz, query, all[all.Count / 2].IndexPosition, "another index", out bool restarted, out string? now);
        Check(restarted && now == stamp && again.Select(h => h.LineId).SequenceEqual(all.Select(h => h.LineId)),
              $"held results of another index: searched from the start, restarted {restarted}, {again.Count} of {all.Count} hits");
        Exec(db, "UPDATE line SET content = content || ' ' WHERE bookId = 4; UPDATE book SET contentHash = contentHash + 1 WHERE id = 4");
        Quiet(db);
        otz.RebuildIfDbChanged();
        Check(WaitIdle(otz) && otz.IndexStamp() is { Length: > 0 } updated && updated != stamp, "an update changes the index's stamp");
    }

    /// <summary>Another program merges the index: no line changed, yet its places are another index's. What the caller
    /// holds - the last place, the places to skip, the scopes searched - is of the old one: everything is searched. On the
    /// same index each of them is followed. The rows held are marked the same before and after.</summary>
    private static void AfterMerge(SeforimDbFtsIndexCoordinator otz, string folder, string query)
    {
        var all = Stream(otz, query, 0, null, out bool _, out string? held);
        var ids = all.Select(h => h.LineId).ToList();
        var skip = new byte[all.Max(h => h.IndexPosition) / 8 + 1];
        foreach (var h in all.Take(40)) skip[h.IndexPosition >> 3] |= (byte)(1 << (int)(h.IndexPosition & 7));
        var everything = new[] { new FtsSearchedScope() };
        var shown = all.TakeLast(3).ToList();
        byte[] matcher = otz.Search(query, 0, 10, false, 8).Matcher!;
        string Shown() => Marks(otz.MarkLines(matcher, shown.Select(h => h.LineId).ToList(), 8));

        Check(Stream(otz, query, 0, held, out bool r1, out _, skip).Select(h => h.LineId).SequenceEqual(ids.Skip(40)) && !r1,
              "the same index: the held places are skipped");
        Check(Stream(otz, query, 0, held, out bool r2, out _, searched: everything).Count == 0 && !r2, "the same index: the scope searched is left out");
        string before = Shown();
        Check(before.Split('\n').Length == shown.Count, $"the rows held are marked: {before}");

        Check(WaitIdle(otz) && SpinWait.SpinUntil(() => !otz.Status().IsUpdating, TimeSpan.FromSeconds(30)), "nobody changes the index");
        int statuses = 0;
        Task watching;
        using (OtzariaIndexBuilder.TakeUpdateLockWaiting(folder, "merge check"))
        using (var index = global::KitveiHakodesh.Search.SeforimIndex.Open(folder))
        {
            Check(otz.Status() is { IsReady: true, IsIndexing: false, IsUpdating: true }, "whoever holds the update lock is changing the index: updating, still searchable");
            watching = otz.StreamIndexingProgress(_ => { Interlocked.Increment(ref statuses); return Task.CompletedTask; }, CancellationToken.None);
            // one segment is not merged again: a line comes and goes, so the merge writes a new one with the same lines
            const long Passing = 99_999_999;
            var w = index.OpenWriter();
            w.Add(new global::KitveiHakodesh.Search.LineDocument { LineId = Passing, BookId = 4, Position = 1_000_000, Text = "קורח" });
            w.MergeAndClose();
            w = index.OpenWriter();
            w.Delete(Passing);
            w.MergeAndClose();
            index.BuildFmSidecar();
            Check(!watching.IsCompleted && Volatile.Read(ref statuses) > 0, "the status stream goes on while the index is updated");
        }
        Check(watching.Wait(TimeSpan.FromSeconds(30)), "it ends once the update did, which gives no signal here");

        Check(otz.IndexStamp() is { Length: > 0 } now && now != held, "a merge changes the index's stamp");
        void Whole(string what, List<FtsHit> hits, bool restarted) =>
            Check(restarted && hits.Select(h => h.LineId).SequenceEqual(ids), $"after a merge, {what}: everything searched, restarted {restarted}, {hits.Count} of {ids.Count} hits");
        Whole("resumed", Stream(otz, query, all[all.Count / 2].IndexPosition, held, out bool r3, out _), r3);
        Whole("held places given", Stream(otz, query, 0, held, out bool r4, out _, skip), r4);
        Whole("searched scopes given", Stream(otz, query, 0, held, out bool r5, out _, searched: everything), r5);
        Check(Shown() == before, "after a merge, the rows held are marked as before it");
    }

    /// <summary>Two searches at once: one that runs by itself (afterOthers) waits for the running one and ends none; one
    /// the user asked for ends the running one, which says so.</summary>
    private static void TakesTurns(SeforimDbFtsIndexCoordinator otz, string query)
    {
        var go = new TaskCompletionSource();
        using var streaming = new ManualResetEventSlim();
        var first = new List<FtsStreamChunk>();
        var running = Task.Run(() => otz.StreamSearch(query, 10, false, 8, async chunk =>
        {
            first.Add(chunk);
            if (chunk.Results.Count == 0) return;
            streaming.Set();
            await go.Task;
        }, CancellationToken.None));
        Check(streaming.Wait(TimeSpan.FromSeconds(30)), "a search is mid-stream");
        var turns = Enumerable.Range(0, 2).Select(_ => new System.Collections.Concurrent.ConcurrentQueue<FtsStreamChunk>()).ToList();
        var waiting = turns.Select(frames => Task.Run(() => otz.StreamSearch(query, 10, false, 8,
            chunk => { frames.Enqueue(chunk); return Task.CompletedTask; }, CancellationToken.None, afterOthers: true))).ToList();
        Thread.Sleep(500);
        Check(turns.All(frames => frames.IsEmpty) && !running.IsCompleted, "searches that run by themselves wait for the running one");
        go.SetResult();
        Check(Task.WaitAll(waiting.Append(running).ToArray(), TimeSpan.FromSeconds(60)), "all three ended");
        Check(first[^1].Done && turns.All(frames => frames.Last().Done) && !turns.SelectMany(frames => frames).Concat(first).Any(c => c.Superseded),
              "each ran to its end, none ended another");
    }

    /// <summary>The scope keys are read from the book and category tables: no line is counted, and a book without
    /// lines has its keys too.</summary>
    private static void ScopeKeysWithoutLines(string dir, string otzDb)
    {
        string db = Path.Combine(dir, "no-lines.db");
        File.Copy(otzDb, db);
        Exec(db, "DELETE FROM line_note; DELETE FROM line");
        using var corpus = new SeforimDbFtsCorpus(db, otzariaLayout: true);
        var keys = corpus.BlockScopeKeys();
        Check(keys.Count == 4 && keys.Values.All(k => k.Count == 2), $"scope keys of {keys.Count} books without reading a line");
    }

    /// <summary>
    /// Opening a hit: its marks count in the line laid out with its footnotes, the book shows the stored line and the
    /// footnotes apart. Every mark given stands on the same letters in the stored line; a hit with a mark in a
    /// footnote names the footnote.
    /// </summary>
    private static void HitPlaces(SeforimDbFtsIndexCoordinator otz, string db, string query, bool inNotes)
    {
        var hits = otz.Search(query, 0, 10, false, 8).Results.Where(h => h.SnippetMarks.Length > 0).ToList();
        var noted = NotedLines(db);
        Dictionary<long, string> Texts(bool laidOut)
        {
            using var corpus = new SeforimDbFtsCorpus(db, otzariaLayout: laidOut);
            return corpus.FetchDocuments(hits.Select(h => h.LineId)).ToDictionary(d => d.Id, d => d.Text);
        }
        var laid = Texts(true);
        var stored = Texts(false);
        int inNote = 0, wrong = 0;
        // the mark of a line's last word takes the tag its footnote opens with (no space between them)
        static List<string> Marked(string text, int[] marks) =>
            Enumerable.Range(0, marks.Length / 3).Select(i => text.Substring(marks[3 * i], marks[3 * i + 1]).Replace("<i class=\"footnote\">", "")).ToList();
        foreach (var h in hits)
        {
            string line = stored[h.LineId];
            // the generated footnotes stand at the line's end: a mark before it is the line's own
            var own = Enumerable.Range(0, h.SnippetMarks.Length / 3).Where(i => h.SnippetMarks[3 * i] < line.Length)
                .SelectMany(i => h.SnippetMarks.Skip(3 * i).Take(3)).ToArray();
            bool note = own.Length < h.SnippetMarks.Length;
            if (note) inNote++;
            var place = otz.HitPlace(h.LineId, h.SnippetMarks);
            if (place.NoteIndex != (note ? 0 : -1) || (note && !noted.Contains(h.LineId))
                || !Marked(line, place.Marks).SequenceEqual(Marked(laid[h.LineId], own)))
            {
                if (wrong++ < 3)
                    Console.WriteLine($"         line {h.LineId}: marks {string.Join(",", h.SnippetMarks)}, placed note {place.NoteIndex}, marks {string.Join(",", place.Marks)} in {line}");
            }
        }
        Check(hits.Count > 0 && inNote > 0 == inNotes && wrong == 0, $"hit places \"{query}\": {hits.Count} hits, {inNote} with a word in a footnote, {wrong} wrong");
    }

    /// <summary><see cref="OtzariaHitPlace"/> on a line whose footnote stands in its middle: the words after the
    /// footnote, laid out one place off, are found in the stored line; a word of the footnote names it.</summary>
    private static void MiddleNote()
    {
        const string Sup = "<sup class=\"footnote-marker\">1</sup>", Line = "אלפא בית" + Sup + " גימל דלת", Body = "חסד אמת";
        int marker = Line.IndexOf(Sup, StringComparison.Ordinal);
        foreach (var (charPos, hasMarker) in new[] { (marker, true), (marker, false) })
        {
            string line = hasMarker ? Line : Line.Replace(Sup, "");
            var notes = new List<global::KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaLineNote>
                { new global::KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaLineNote(charPos, hasMarker, Body) };
            string laid = global::KitveiHakodesh.SeforimDbReading.OtzariaIndex.OtzariaNoteLayout.LaidOutText(line, notes);
            foreach (string word in new[] { "אלפא", "גימל", "דלת", "אמת" })
            {
                var place = OtzariaHitPlace.Of(line, notes, new[] { 7 }, new[] { laid.IndexOf(word, StringComparison.Ordinal), word.Length, 0 });
                bool ok = word == "אמת"
                    ? place.NoteIndex == 7 && place.Marks.Length == 0
                    : place.NoteIndex == -1 && place.Marks.Length == 3 && line.Substring(place.Marks[0], place.Marks[1]) == word;
                Check(ok, $"a footnote in the line's middle (marker {hasMarker}): \"{word}\" note {place.NoteIndex}, marks {string.Join(",", place.Marks)}");
            }
            if (hasMarker) continue;
            // the footnote's tag right after a word: the engine's mark holds both, the word is the line's
            const string Tagged = "בית<i class=\"footnote\">";
            var before = OtzariaHitPlace.Of(line, notes, new[] { 7 }, new[] { laid.IndexOf(Tagged, StringComparison.Ordinal), Tagged.Length, 0 });
            Check(laid.Contains(Tagged) && before.NoteIndex == -1 && before.Marks.Length == 3 && line.Substring(before.Marks[0], before.Marks[1]) == "בית",
                  $"the word right before a footnote is the line's: note {before.NoteIndex}, marks {string.Join(",", before.Marks)}");
        }
    }

    /// <summary>Notebook completion offers the same continuation on Otzaria's index as on the own one (a line of
    /// words found nowhere else; the generated lines' twelve words are too common to complete).</summary>
    private static void Completion(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own, string db, IEnumerable<string> typedTexts,
        bool requireAll, double allowedDiffer = 0)
    {
        var queries = new SeforimDbQueries(db);
        int offered = 0, asked = 0, differ = 0;
        foreach (string typed in typedTexts)
        {
            var o = own.Complete(new FtsCompleteRequest { EditorId = "own", Text = typed }, queries, null, CancellationToken.None);
            var x = otz.Complete(new FtsCompleteRequest { EditorId = "otz", Text = typed }, queries, null, CancellationToken.None);
            if (o.Words.Count > 0) offered++;
            asked++;
            bool same = (o.Words.Count > 0 || !requireAll) && o.Words.SequenceEqual(x.Words) && (!requireAll || x.LineId == o.LineId);
            if (!same) differ++;
            string line = $"completion \"{typed}\": own [{string.Join(" ", o.Words)}], Otzaria's [{string.Join(" ", x.Words)}]";
            if (allowedDiffer == 0) Check(same, line);
            else Console.WriteLine((same ? "  same " : "  DIFF ") + line);
        }
        Check(offered > 0 && differ <= asked * allowedDiffer, $"completion offered something: {offered}; {differ} of {asked} differ");
    }

    private const string NewWord = "זכרון";

    private static void ChangedBook(SeforimDbFtsIndexCoordinator otz, string db, string folder)
    {
        Check(otz.Search(NewWord, 0, 10, false, 8).Results.Count == 0, "the new word is not there yet");
        Exec(db, "UPDATE line SET content = content || ' " + NewWord + "' WHERE bookId = 2; UPDATE book SET contentHash = contentHash + 1 WHERE id = 2");
        Quiet(db);
        otz.RebuildIfDbChanged();
        Check(WaitIdle(otz), "the per-book update finished");
        int lines = Count(db, "SELECT COUNT(*) FROM line WHERE bookId = 2");
        var r = otz.Search(NewWord, 0, 10, false, 8);
        Check(r.Results.Count == lines && r.Results.All(h => h.BookId == 2), $"the changed book's lines found: {r.Results.Count} of {lines}");
        Check(!OtzariaIndexFormat.NeedsBuild(folder), "still Otzaria's format");
    }

    private static void TwoUpdatersAtOnce(SeforimDbFtsIndexCoordinator otz, string db, string folder, string dir)
    {
        var second = new SeforimDbFtsIndexCoordinator(db, Path.Combine(dir, "app2", "FtsIndex"), indexIsExternal: false, log: Log);
        Check(WaitReady(second), "a second program on the same folder is ready at once");
        const string Another = "שמחה";
        Exec(db, "UPDATE line SET content = content || ' " + Another + "' WHERE bookId = 3; UPDATE book SET contentHash = contentHash + 1 WHERE id = 3;"
                 + "INSERT INTO line VALUES (99001, 1, 9999, 'אלפא " + Another + "'); UPDATE book SET contentHash = contentHash + 1 WHERE id = 1");
        Quiet(db);
        var a = Task.Run(() => otz.RebuildIfDbChanged());
        var b = Task.Run(() => second.RebuildIfDbChanged());
        Task.WaitAll(a, b);
        Check(WaitIdle(otz) && WaitIdle(second), "both updaters finished");
        int expected = Count(db, "SELECT COUNT(*) FROM line WHERE content LIKE '%" + Another + "%'");
        var r1 = otz.Search(Another, 0, 10, false, 8);
        var r2 = second.Search(Another, 0, 10, false, 8);
        Check(r1.Results.Count == expected && r2.Results.Select(h => h.LineId).SequenceEqual(r1.Results.Select(h => h.LineId)),
              $"both see the change once: {r1.Results.Count} / {r2.Results.Count} of {expected}");
        var all = otz.Search("אלפא", 0, 1000, false, 8).Results.Select(h => h.LineId).ToList();
        Check(all.Distinct().Count() == all.Count, "no line twice in the folder");
        using (var source = new OtzariaSeforimSource(db))
        using (var index = global::KitveiHakodesh.Search.SeforimIndex.OpenReadOnly(folder))
            Check(index.NumLines == source.BookLineCounts().Where(kv => !SeforimDbNoteIds.IsVirtual(kv.Key)).Sum(kv => kv.Value),
                  $"the folder holds every line once ({index.NumLines})");
        second.Shutdown();
    }

    // ── A real seforim.db (otzaria-index-real-db.yml) ──────────────────────────────

    /// <summary>
    /// The same checks on a REAL Otzaria seforim.db: a copy of its catalog with the lines (and footnotes) of
    /// books worth about <paramref name="maxLines"/> lines - books with footnotes first - laid out as Otzaria's
    /// (books/seforim.db beside index/library) and as this app's own library; both indexes built here.
    /// Run: --otzaria-index-real-db &lt;seforim.db&gt; &lt;work folder&gt; [max lines]
    /// </summary>
    public static int RunRealDb(string sourceDb, string work, long maxLines)
    {
        _failures = 0;
        try
        {
            string otzDb = Path.Combine(work, "otzaria", "books", "seforim.db");
            string folder = Path.Combine(work, "otzaria", "index", "library");
            if (Directory.Exists(work)) Directory.Delete(work, true);
            Directory.CreateDirectory(Path.GetDirectoryName(otzDb)!);
            Directory.CreateDirectory(folder);
            if (sourceDb == "generated")   // a dry run of this check on the generated library
            {
                sourceDb = Path.Combine(work, "generated.db");
                CreateDb(sourceDb);
            }
            var books = CopySubset(sourceDb, otzDb, maxLines);
            string ownDb = Path.Combine(work, "own", "lib", "seforim.db");
            Directory.CreateDirectory(Path.GetDirectoryName(ownDb)!);
            File.Copy(otzDb, ownDb);
            Quiet(otzDb);
            Quiet(ownDb);

            var clock = System.Diagnostics.Stopwatch.StartNew();
            var otz = new SeforimDbFtsIndexCoordinator(otzDb, Path.Combine(work, "app", "FtsIndex"), indexIsExternal: false, log: Log);
            var own = new SeforimDbFtsIndexCoordinator(ownDb, Path.Combine(work, "app", "FtsIndexOwn"), indexIsExternal: false, log: Log, useOtzariaIndex: false);
            Check(string.Equals(Path.GetFullPath(otz.OtzariaIndexFolder ?? "."), Path.GetFullPath(folder), StringComparison.OrdinalIgnoreCase),
                  "Otzaria's folder chosen: " + otz.OtzariaIndexFolder);
            Check(WaitReady(otz, 3600), $"Otzaria's index built ({clock.Elapsed.TotalSeconds:F0} s)");
            Check(!OtzariaIndexFormat.NeedsBuild(folder), "the folder holds Otzaria's format (Otzaria's needsBuild is false)");
            Check(WaitReady(own, 3600), $"own index built ({clock.Elapsed.TotalSeconds:F0} s)");

            string[] queries =
            {
                "שבת", "בית המקדש", "אמר רבא", "משה רבינו", "ירושלים",
                "\"בית המקדש\"", "\"אמר רבא\" שבת", "כהן | לוי", "כהן | לוי ישראל", "שבת | יום טוב מלאכה",
                "תפילין מזוזה", "אבל אמרו", "חייב חטאת", "פטור מכלום",
            };
            Diagnose(otz, own, otzDb, "שבת");
            SameLines(otz, own, queries, NotedLines(otzDb));
            OnlyShownRows(otz, own, "שבת", allowedDiffer: 0.02);
            OnlyShownRows(otz, own, "אמר רבא", allowedDiffer: 0.02);
            var someBooks = books.Take(6).Select(b => (int)b).ToArray();
            LinesSearch(otz, own, otzDb, new[] { "שבת", "אמר ר", "ית המק" }, someBooks);
            Resume(otz, "שבת");
            Relevance(otz, own, "שבת", allowedDiffer: 0.02);
            Relevance(otz, own, "אמר רבא", allowedDiffer: 0.02);
            Relevance(otz, own, "בית המקדש", allowedDiffer: 0.02);
            Relevance(otz, own, "\"בית המקדש\"", allowedDiffer: 0.02);
            SortInputCost(otz, new[] { "שבת", "אמר", "אמר רב", "אמר לו", "שבת*", "אמר* רבי*" });
            // a phrase whose other places have footnotes reads otherwise on Otzaria's index (laid out after the line)
            Completion(otz, own, otzDb, TypedStarts(otzDb, books, 25), requireAll: false, allowedDiffer: 0.1);
            otz.Shutdown();
            own.Shutdown();
            RealDbExtras(work, otzDb, books, queries);
        }
        catch (Exception ex)
        {
            Check(false, "threw: " + ex);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
        }
        Console.WriteLine(_failures == 0 ? "otzaria shared-index real-db check: PASS" : $"otzaria shared-index real-db check: {_failures} FAILURES");
        return _failures;
    }

    /// <summary>The real library with an extra library (a copy of the same books at slot 1): Otzaria's index with this
    /// app's index of the extra library only as its peer, against this app's own index over both.</summary>
    private static void RealDbExtras(string work, string otzDb, List<long> books, string[] queries)
    {
        string extraDb = Path.Combine(work, "extra", "seforim.db");
        Directory.CreateDirectory(Path.GetDirectoryName(extraDb)!);
        File.Copy(otzDb, extraDb, true);
        string ownDb = Path.Combine(work, "own2", "lib", "seforim.db");
        Directory.CreateDirectory(Path.GetDirectoryName(ownDb)!);
        File.Copy(otzDb, ownDb, true);
        Quiet(extraDb);
        Quiet(ownDb);
        var library = new global::KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary(1, extraDb, "extra");
        IReadOnlyList<global::KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary> Libraries() => new[] { library };
        string appIndex = Path.Combine(work, "app2", "FtsIndex");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var otz = new SeforimDbFtsIndexCoordinator(otzDb, appIndex, false, Log, null, null, null, true, Libraries);
        var own = new SeforimDbFtsIndexCoordinator(ownDb, Path.Combine(work, "app2", "FtsIndexOwn"), false, Log, null, null, null, false, Libraries);
        try
        {
            Check(otz.OtzariaIndexFolder != null, "extra libraries: Otzaria's index still searched");
            Check(WaitReady(otz, 3600), $"extra libraries: their index built beside Otzaria's ({clock.Elapsed.TotalSeconds:F0} s)");
            Check(File.Exists(Path.Combine(work, "app2", "FtsIndex-OtzariaExtras", "meta.json")), "extra libraries: their own index beside the app");
            Check(!File.Exists(Path.Combine(appIndex, "meta.json")), "extra libraries: no own index of the main library built");
            Check(WaitReady(own, 3600), $"extra libraries: own index over both built ({clock.Elapsed.TotalSeconds:F0} s)");
            var stream = otz.Search("שבת", 0, 1_000_000, false, 8);
            int firstExtra = stream.Results.FindIndex(h => h.LineId >= 1L << 40);
            Check(firstExtra > 0 && stream.Results.Skip(firstExtra).All(h => h.LineId >= 1L << 40)
                  && stream.Results.Count == 2 * firstExtra,
                  $"extra libraries: one stream, the main library's hits then the extra library's ({firstExtra} of {stream.Results.Count})");
            var noted = NotedLines(otzDb);
            foreach (long id in noted.ToList()) noted.Add((1L << 40) + id);
            SameLines(otz, own, queries.Take(6).ToArray(), noted);
            Relevance(otz, own, "אמר רבא", allowedDiffer: 0.02);
            LinesSearch(otz, own, extraDb, new[] { "שבת", "ית המק" }, books.Take(3).Select(b => 50_000_000 + (int)b).ToArray(), lifted: true);
        }
        finally
        {
            otz.Shutdown();
            own.Shutdown();
        }
    }

    private static HashSet<long> NotedLines(string db)
    {
        var noted = new HashSet<long>();
        using var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly;Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT DISTINCT lineId FROM line_note";
        using var r = cmd.ExecuteReader();
        while (r.Read()) noted.Add(r.GetInt64(0));
        return noted;
    }

    /// <summary>What the real library's rows look like through each layer (printed, not checked).</summary>
    private static void Diagnose(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own, string db, string query)
    {
        try
        {
            var r = otz.Search(query, 0, 10, false, 8);
            var ids = r.Results.Skip(150).Take(4).Select(h => h.LineId).ToList();
            var pos = r.Results.Skip(150).Take(4).Select(h => h.IndexPosition).ToList();
            Console.WriteLine($"  diag: {r.Results.Count} hits, error '{r.Error}', ids {string.Join(",", ids)} positions {string.Join(",", pos)}");
            using (var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly;Pooling=False"))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                cmd.CommandText = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name";
                using var rd = cmd.ExecuteReader();
                var names = new List<string>();
                while (rd.Read()) names.Add(rd.GetString(0));
                Console.WriteLine("  diag tables: " + string.Join(" ", names));
            }
            foreach (bool layout in new[] { true, false })
            {
                using var corpus = new SeforimDbFtsCorpus(db, otzariaLayout: layout);
                foreach (var d in corpus.FetchDocuments(ids))
                    Console.WriteLine($"  diag corpus layout={layout} {d.Id}: {d.Text.Length} chars: {Head(d.Text)}");
                foreach (var t in corpus.FetchSnippetTexts(ids, Array.Empty<long>()))
                    Console.WriteLine($"  diag snippet layout={layout} {t.LineId}: {t.Text.Length} chars");
            }
            Console.WriteLine($"  diag coordinator texts: otz {otz.SnippetTexts(ids, Array.Empty<long>()).Count}, own {own.SnippetTexts(ids, Array.Empty<long>()).Count}");
            Console.WriteLine($"  diag lines marked: {otz.MarkLines(otz.Search(query, 0, 10, false, 8).Matcher!, ids, 8).Hits.Count}");
        }
        catch (Exception ex)
        {
            Console.WriteLine("  diag threw: " + ex);
        }
    }

    private static string Head(string text) => text.Length <= 80 ? text : text.Substring(0, 80);

    /// <summary>The first four words of lines without footnotes, with eight words or more (no heading).</summary>
    private static List<string> TypedStarts(string db, IReadOnlyList<long> books, int count)
    {
        var typed = new List<string>();
        var queries = new SeforimDbQueries(db);
        foreach (long book in books)
        {
            var ids = queries.GetLineIds((int)book, 10, 60).Where(id => id > 0).Select(id => (long)id).ToList();
            var noted = new HashSet<long>();
            using (var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly;Pooling=False"))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                cmd.CommandText = "SELECT DISTINCT lineId FROM line_note WHERE lineId IN (" + string.Join(",", ids.DefaultIfEmpty(-1)) + ")";
                try { using var r = cmd.ExecuteReader(); while (r.Read()) noted.Add(r.GetInt64(0)); }
                catch (SqliteException) { /* no line_note table */ }
            }
            queries.ForEachLineByIds(ids.Where(id => !noted.Contains(id)).ToList(), (_, _, _, content) =>
            {
                if (typed.Count >= count || content.StartsWith("<h", StringComparison.Ordinal) || content.Contains('<')) return;
                var words = content.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                if (words.Length >= 8 && words.Take(5).All(w => w.All(ch => ch >= '\u05D0' && ch <= '\u05EA')))
                    typed.Add(string.Join(" ", words.Take(4)) + " ");
            });
            if (typed.Count >= count) break;
        }
        return typed;
    }

    /// <summary>
    /// A copy of <paramref name="source"/> holding every row of its small tables and the lines (and footnotes) of
    /// books worth about <paramref name="maxLines"/> lines - books with footnotes first; other large tables are
    /// left empty. Returns the books kept, those with footnotes first.
    /// </summary>
    private static List<long> CopySubset(string source, string target, long maxLines)
    {
        using var c = new SqliteConnection("Data Source=" + target + ";Pooling=False");
        c.Open();
        void Exec(string sql) { using var cmd = c.CreateCommand(); cmd.CommandText = sql; cmd.CommandTimeout = 0; cmd.ExecuteNonQuery(); }
        List<object?[]> Rows(string sql)
        {
            using var cmd = c.CreateCommand();
            cmd.CommandText = sql;
            cmd.CommandTimeout = 0;
            using var r = cmd.ExecuteReader();
            var rows = new List<object?[]>();
            while (r.Read()) { var row = new object?[r.FieldCount]; r.GetValues(row!); rows.Add(row); }
            return rows;
        }
        Exec("PRAGMA foreign_keys = OFF");   // large tables (links etc.) stay empty: their keys are not checked
        Exec("ATTACH DATABASE '" + source.Replace("'", "''") + "' AS src");
        var all = Rows("SELECT name, sql FROM src.sqlite_master WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'");
        // virtual tables (and their shadow tables) are not copied: nothing here reads them
        var virtuals = all.Where(t => ((string)t[1]!).StartsWith("CREATE VIRTUAL", StringComparison.OrdinalIgnoreCase)).Select(t => (string)t[0]!).ToList();
        var tables = all.Where(t => !virtuals.Any(v => (string)t[0]! == v || ((string)t[0]!).StartsWith(v + "_", StringComparison.Ordinal))).ToList();
        foreach (var t in tables) Exec((string)t[1]!);
        var copied = tables.Select(t => (string)t[0]!).ToHashSet();
        bool hasNotes = tables.Any(t => (string)t[0]! == "line_note");
        var counts = Rows("SELECT bookId, COUNT(*) FROM src.line GROUP BY bookId").ToDictionary(r => Convert.ToInt64(r[0]), r => Convert.ToInt64(r[1]));
        var noted = hasNotes ? Rows("SELECT DISTINCT l.bookId FROM src.line_note n JOIN src.line l ON l.id = n.lineId").Select(r => Convert.ToInt64(r[0])).ToList()
                             : new List<long>();
        var books = new List<long>();
        long lines = 0;
        foreach (long b in noted.OrderBy(b => b).Concat(counts.Keys.Except(noted).OrderBy(b => b)))
        {
            if (!counts.TryGetValue(b, out long n) || n > maxLines / 4) continue;
            if (lines + n > maxLines) { if (books.Count(x => noted.Contains(x)) >= 20 && lines > maxLines / 2) break; else continue; }
            books.Add(b);
            lines += n;
        }
        string inBooks = string.Join(",", books);
        Exec("BEGIN");
        foreach (var t in tables)
        {
            string name = (string)t[0]!;
            if (name == "line") Exec("INSERT INTO main.line SELECT * FROM src.line WHERE bookId IN (" + inBooks + ")");
            else if (name == "line_note") Exec("INSERT INTO main.line_note SELECT n.* FROM src.line_note n JOIN main.line l ON l.id = n.lineId");
            // schema 7 keeps the line texts apart (line_content, keyed by the line's id)
            else if (name == "line_content") Exec("INSERT INTO main.line_content SELECT c.* FROM src.line_content c JOIN main.line l ON l.id = c.id");
            else if (Convert.ToInt64(Rows("SELECT COUNT(*) FROM (SELECT 1 FROM src.\"" + name + "\" LIMIT 300001)")[0][0]) <= 300000)
                Exec("INSERT INTO main.\"" + name + "\" SELECT * FROM src.\"" + name + "\"");
        }
        Exec("COMMIT");
        foreach (var ix in Rows("SELECT sql, tbl_name FROM src.sqlite_master WHERE type = 'index' AND sql IS NOT NULL"))
            if (copied.Contains((string)ix[1]!)) Exec((string)ix[0]!);
        Exec("DETACH DATABASE src");
        Console.WriteLine($"  subset: {books.Count} books ({books.Count(noted.Contains)} with footnotes), {lines} lines");
        return books;
    }

    // ── helpers ────────────────────────────────────────────────────────────────

    private static bool WaitReady(SeforimDbFtsIndexCoordinator c, int seconds = 180)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < until)
        {
            var s = c.Status();
            if (s.IsReady && !s.IsIndexing) return true;
            if (s.Failed) return false;
            Thread.Sleep(100);
        }
        return false;
    }

    private static bool WaitIdle(SeforimDbFtsIndexCoordinator c, int seconds = 180)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        Thread.Sleep(200);
        while (DateTime.UtcNow < until)
        {
            if (!c.IsBusy && c.Status().IsReady) return true;
            Thread.Sleep(100);
        }
        return false;
    }

    /// <summary>The file's write time moved back: the readiness check's quiet period has passed.</summary>
    private static void Quiet(string db)
    {
        SqliteConnection.ClearAllPools();
        File.SetLastWriteTimeUtc(db, DateTime.UtcNow.AddMinutes(-10));
    }

    private static void Exec(string db, string sql)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static int Count(string db, string sql)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt32(cmd.ExecuteScalar());
    }

    /// <summary>Otzaria's schema 7 (line_note, book.contentHash): four books of plain Hebrew word lines, headings,
    /// a few lines with a footnote (its body a line_note row at the line's end, marked).</summary>
    private static void CreateDb(string path)
    {
        var rnd = new Random(7);
        using var c = new SqliteConnection("Data Source=" + path + ";Pooling=False");
        c.Open();
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = @"
                CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
                CREATE TABLE book (id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, orderIndex INTEGER, isBaseBook INTEGER, contentHash INTEGER);
                CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT);
                CREATE TABLE book_author (bookId INTEGER, authorId INTEGER);
                CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
                CREATE INDEX idx_line_book_index ON line(bookId, lineIndex);
                CREATE TABLE line_note (lineId INTEGER, noteIndex INTEGER, charPos INTEGER, hasMarker INTEGER, body BLOB,
                                        PRIMARY KEY (lineId, noteIndex));
                CREATE TABLE category_closure (ancestorId INTEGER, descendantId INTEGER, depth INTEGER);
                INSERT INTO category VALUES (1, NULL, 'root', 0, 0);
                INSERT INTO category_closure VALUES (1, 1, 0);
                INSERT INTO book VALUES (1, 1, 'gimel', 1, 1, 11), (2, 1, 'alef', 2, 0, 22), (3, 1, 'bet', 3, 0, 33), (4, 1, 'dalet', 4, 0, 44);";
            cmd.ExecuteNonQuery();
        }
        using var tx = c.BeginTransaction();
        using var line = c.CreateCommand();
        line.Transaction = tx;
        line.CommandText = "INSERT INTO line VALUES ($id, $book, $index, $text)";
        var pId = line.Parameters.Add("$id", SqliteType.Integer);
        var pBook = line.Parameters.Add("$book", SqliteType.Integer);
        var pIndex = line.Parameters.Add("$index", SqliteType.Integer);
        var pText = line.Parameters.Add("$text", SqliteType.Text);
        using var note = c.CreateCommand();
        note.Transaction = tx;
        note.CommandText = "INSERT INTO line_note VALUES ($line, 0, $pos, 1, $body)";
        var nLine = note.Parameters.Add("$line", SqliteType.Integer);
        var nPos = note.Parameters.Add("$pos", SqliteType.Integer);
        var nBody = note.Parameters.Add("$body", SqliteType.Text);
        long id = 1000;
        for (int book = 1; book <= 4; book++)
            for (int index = 0; index < 120; index++)
            {
                id += 1 + rnd.Next(2);
                string text = index % 25 == 0
                    ? "<h2>" + Words[rnd.Next(Words.Length)] + " " + Words[rnd.Next(Words.Length)] + "</h2>"
                    : string.Join(" ", Enumerable.Range(0, 4 + rnd.Next(14)).Select(_ => Words[rnd.Next(Words.Length)]));
                pId.Value = id; pBook.Value = book; pIndex.Value = index; pText.Value = text;
                line.ExecuteNonQuery();
                if (index % 25 != 0 && rnd.Next(8) == 0)
                {
                    nLine.Value = id;
                    nPos.Value = text.Length;
                    nBody.Value = string.Join(" ", Enumerable.Range(0, 2 + rnd.Next(4)).Select(_ => Words[rnd.Next(Words.Length)]));
                    note.ExecuteNonQuery();
                }
            }
        // words found nowhere else, on a line without a footnote (the completion check)
        pId.Value = 90001L; pBook.Value = 4; pIndex.Value = 120; pText.Value = "יוסף ראובן שמעון לוי יהודה יששכר זבולון";
        line.ExecuteNonQuery();
        // equally tight windows, the earliest never the best (BestOfTiedWindows)
        foreach (string text in new[] { "שמשון שמש שמשון", "גימל בית גימל", "בית גימל בית", "דבר אמת אור דבר" })
        {
            pId.Value = (long)pId.Value! + 1; pIndex.Value = (int)pIndex.Value! + 1; pText.Value = text;
            line.ExecuteNonQuery();
        }
        tx.Commit();
    }
}
