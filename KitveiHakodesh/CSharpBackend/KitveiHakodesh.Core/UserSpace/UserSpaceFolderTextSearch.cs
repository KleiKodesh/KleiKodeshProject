using System.Collections.Concurrent;
using System.Text;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.FastDocView;
using global::FastDocView;
using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>One file with hits: every hit paragraph and note of the file, in document order (body, then notes).
/// The page shows each hit as its own row.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchFile
{
    public string Path { get; set; } = "";
    public List<UserSpaceFolderTextSearchPreview> Hits { get; set; } = new();
}

/// <summary>One hit paragraph or note: the block the FastDocView page opens at (for a note, the block that
/// refers to it) and the text around the hit.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchPreview
{
    public int BlockIndex { get; set; }
    public string Text { get; set; } = "";
    /// <summary>The words of <see cref="Text"/> a query language matched, as (start, length) pairs; empty for a plain word
    /// (the page marks the typed text itself).</summary>
    public int[] Marks { get; set; } = Array.Empty<int>();
    /// <summary>True for a footnote / endnote hit.</summary>
    public bool IsNote { get; set; }
    public bool IsEndnote { get; set; }
    /// <summary>The note's mark as the document shows it ("3", "*"); "" for body text.</summary>
    public string NoteLabel { get; set; } = "";
    // Set by the indexed folder search only (UserSpaceFolderIndexSearch); the no-index search leaves the defaults.
    /// <summary>The note's index among the document's notes (body order); -1 for body text.</summary>
    public int NoteIndex { get; set; } = -1;
    /// <summary>The file changed (or was deleted) since the search read its index: <see cref="Text"/> stays empty.</summary>
    public bool IsFileChanged { get; set; }
    /// <summary>A PDF page hit: <see cref="BlockIndex"/> is the page number (1-based).</summary>
    public bool IsPdfPage { get; set; }
    /// <summary>The engine's snippet score (raw span of the tightest window, smaller = closer).</summary>
    public int Score { get; set; }
    public int WordDistance { get; set; }
    /// <summary>Indexed search only: the engine's BM25 score of the hit over every folder searched together (bigger = better match); null otherwise.</summary>
    public float? Relevance { get; set; }
    /// <summary>Indexed search: the engine line id, and whether the hit goes out without its text (asked for when shown).</summary>
    [IgnoreMember] public long LineId { get; set; }
    [IgnoreMember] public bool IsPending { get; set; }
    /// <summary>Indexed search, a PDF hit: its place on the page as a fraction of the page's text (NaN: none); sent in the
    /// chunk's PdfCenters column.</summary>
    [IgnoreMember] public float PdfCenter { get; set; } = float.NaN;
}

/// <summary>A scope searched before: its folders (or single files) less what was skipped under them. A follow-up
/// search with a wider filter passes the scopes already searched, so only the newly added files are read.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchScope
{
    public List<string> Folders { get; set; } = new();
    public List<string> Skipped { get; set; } = new();
}

/// <summary>A running search's state since <c>fromFile</c>: the hits found after that point (packed, see
/// <see cref="UserSpaceFolderTextSearchChunk"/>), how many files were searched of how many, and whether it finished.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchProgress
{
    /// <summary>The hits of the files from <c>fromFile</c> up to <see cref="NextFile"/>, in found order.</summary>
    public List<UserSpaceFolderTextSearchChunk> Chunks { get; set; } = new();
    /// <summary>The file the next poll asks from: the files before it are the page's now, and the service forgets them.</summary>
    public int NextFile { get; set; }
    public int FilesSearched { get; set; }
    /// <summary>-1 while the folders are still being listed.</summary>
    public int FilesTotal { get; set; } = -1;
    /// <summary>Files that could not be read (broken, password-protected, locked).</summary>
    public int FilesFailed { get; set; }
    public bool Done { get; set; }
    /// <summary>How many files of the listing, from its start, are searched AND their hits delivered (the page keeps this with its
    /// stored results: a later search of the same folders continues from there).</summary>
    public int DonePrefix { get; set; }
    /// <summary>The path of the listing's file at index <see cref="DonePrefix"/> - 1: a continuing search checks it still stands there
    /// (a file deleted or moved out of the listing since shifts the rest, and the prefix no longer means the same files).</summary>
    public string PrefixPath { get; set; } = "";
    /// <summary>False when the search id is unknown (finished long ago, or the service restarted).</summary>
    public bool Found { get; set; } = true;
}

/// <summary>
/// Full-text search of the user's computer folders WITHOUT an index: every file FastDocView reads
/// (<see cref="FastDocViewFileTypes"/>) under the given folders is opened and searched with FastDocView's
/// own search (raw bytes, niqqud-insensitive, the same matches its page marks). Several files at once
/// (two threads per core, below-normal priority) while the folders are still being listed; the page polls for
/// the files found so far.
/// Big files' sidecar indexes go to FastDocView's cache beside the app, never next to the user's files.
/// </summary>
public sealed class UserSpaceFolderTextSearch : IDisposable
{
    private const int PreviewRadiusChars = 90;
    /// <summary>Most hits one poll hands over: a long wait between polls never turns into one huge reply.</summary>
    private const int MaxHitsPerPoll = 20000;
    private static readonly TimeSpan ForgetFinishedAfter = TimeSpan.FromMinutes(10);

    private sealed class Run
    {
        public readonly CancellationTokenSource Cancellation = new();
        /// <summary>The files with hits, in found order; a file the page has acknowledged is dropped (null): the page holds it now.</summary>
        public readonly List<UserSpaceFolderTextSearchFile?> Files = new();
        public int Dropped;
        public int FilesSearched, FilesTotal = -1, FilesFailed;
        /// <summary>The listing's files before this one are all searched (the files completed out of order wait in <see cref="Finished"/>).</summary>
        public int DonePrefix, ReportedPrefix;
        public string PrefixPath = "", ReportedPrefixPath = "";
        public readonly Dictionary<int, string> Finished = new();
        public bool Done;
        public DateTime LastTouchedUtc = DateTime.UtcNow;
    }

    private readonly ConcurrentDictionary<string, Run> _runs = new(StringComparer.Ordinal);
    private readonly WordIndexPolicy _policy = new() { CacheDirectory = FastDocViewOpenDocuments.IndexCacheDirectory, IndexesOnDemand = true };

    /// <summary>Starts a search and returns its id. <paramref name="skipped"/>: folders and files under
    /// <paramref name="folders"/> the user unchecked. <paramref name="searched"/>: scopes an earlier search of the
    /// same query already read - their files are left out. <paramref name="skipFiles"/>: continue an earlier search of the same
    /// listing - its first files (as reported in <see cref="UserSpaceFolderTextSearchProgress.DonePrefix"/>) are not read again.
    /// <paramref name="onlyFiles"/>: search just these files (the ones a change scan found), not the folders.</summary>
    public string Start(string query, IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped, bool matchCase,
        IReadOnlyList<UserSpaceFolderTextSearchScope>? searched = null, int maxWordDistance = int.MaxValue, bool requireOrdered = false,
        int skipFiles = 0, IReadOnlyList<string>? onlyFiles = null, string? skipAfterPath = null)
    {
        ForgetOldRuns();
        string id = Guid.NewGuid().ToString("N");
        var run = new Run { DonePrefix = Math.Max(0, skipFiles), ReportedPrefix = Math.Max(0, skipFiles) };
        _runs[id] = run;
        Directory.CreateDirectory(FastDocViewOpenDocuments.IndexCacheDirectory);
        _ = Task.Factory.StartNew(() => Execute(run, query, folders, skipped, matchCase, searched, maxWordDistance, requireOrdered, Math.Max(0, skipFiles), onlyFiles, skipAfterPath), run.Cancellation.Token,
            TaskCreationOptions.LongRunning, TaskScheduler.Default);
        return id;
    }

    /// <summary>What the search found since file <paramref name="fromFile"/>, packed. The files before it are the page's by now
    /// (it holds them, and keeps them in its own result cache): the service drops them, so a long search never piles up here.</summary>
    public UserSpaceFolderTextSearchProgress Poll(string id, int fromFile)
    {
        if (!_runs.TryGetValue(id, out Run? run)) return new UserSpaceFolderTextSearchProgress { Found = false, Done = true };
        var hits = new List<(string Path, UserSpaceFolderTextSearchPreview Hit)>();
        UserSpaceFolderTextSearchProgress progress;
        lock (run)
        {
            run.LastTouchedUtc = DateTime.UtcNow;
            // a retried poll asks from a file already dropped: it gets what is left (never a dropped file)
            int from = Math.Max(Math.Clamp(fromFile, 0, run.Files.Count), run.Dropped);
            for (; run.Dropped < from; run.Dropped++) run.Files[run.Dropped] = null;
            int next = from;
            while (next < run.Files.Count && hits.Count < MaxHitsPerPoll)
            {
                UserSpaceFolderTextSearchFile file = run.Files[next]!;
                foreach (UserSpaceFolderTextSearchPreview hit in file.Hits) hits.Add((file.Path, hit));
                next++;
            }
            // the prefix counts only files whose hits this reply (or an earlier one) carries
            if (next == run.Files.Count) { run.ReportedPrefix = run.DonePrefix; run.ReportedPrefixPath = run.PrefixPath; }
            progress = new UserSpaceFolderTextSearchProgress
            {
                DonePrefix = run.ReportedPrefix,
                PrefixPath = run.ReportedPrefixPath,
                NextFile = next,
                FilesSearched = run.FilesSearched,
                FilesTotal = run.FilesTotal,
                FilesFailed = run.FilesFailed,
                Done = run.Done && next == run.Files.Count,
            };
        }
        // packed and compressed outside the lock: the workers keep adding files meanwhile
        progress.Chunks = UserSpaceFolderTextSearchChunk.PackAll(hits);
        return progress;
    }

    public void Cancel(string id)
    {
        if (_runs.TryRemove(id, out Run? run)) run.Cancellation.Cancel();
    }

    private void Execute(Run run, string query, IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped, bool matchCase,
        IReadOnlyList<UserSpaceFolderTextSearchScope>? searched, int maxWordDistance, bool requireOrdered, int skipFiles, IReadOnlyList<string>? onlyFiles, string? skipAfterPath)
    {
        CancellationToken token = run.Cancellation.Token;
        // The query language (wildcards, fuzzy, several words...) is read once for the whole search; a single plain word has none
        // and keeps FastDocView's substring pass (UserSpaceFolderSearchQuery).
        UserSpaceFolderSearchQuery? language = UserSpaceFolderSearchQuery.TryCompile(query, maxWordDistance, requireOrdered);
        var options = new WordDocumentSearchOptions(MatchCase: matchCase, Query: language);
        // Speed first in this mode (user 2026-11-30: "max out the system, within reasonable limits").
        // Producer / consumers: this thread lists the files into a bounded queue while the workers search them,
        // so searching starts with the first file found, not after the whole tree is listed. Workers = 2 x cores:
        // a file's reads block, and the extra threads fill those waits (bench/folder-text-search, GitHub Actions
        // 2026-11-30, 4 cores, 5,316 files: 2x cores 7.2 s, cores 8.1 s, cores-1 8.5 s, one at a time 12.5 s).
        // Below-normal priority (measured: no cost): they take every idle cycle, and the app and the user's other
        // programs still come first. The queue is bounded, so a huge tree never fills memory with paths.
        using var queue = new System.Collections.Concurrent.BlockingCollection<(int Ordinal, string Path)>(boundedCapacity: 512);
        int workerCount = Math.Max(2, Environment.ProcessorCount * 2);
        var workers = new Thread[workerCount];
        for (int w = 0; w < workerCount; w++)
        {
            workers[w] = new Thread(() =>
            {
                try
                {
                    foreach ((int ordinal, string path) in queue.GetConsumingEnumerable(token))
                    {
                        UserSpaceFolderTextSearchFile? found = null;
                        bool failed = false;
                        try { found = SearchFile(path, query, options, language, token); }
                        catch (OperationCanceledException) { return; }
                        // A file (or a Torat Emet combined view whose source books are not beside it) that is not there to read is
                        // skipped, not a failure: one short line to the page console, no stack, not counted among the failed files.
                        catch (FileNotFoundException missing) { HandledErrorLog.Report($"Folder search: skipped {path} (not there to read)", new Exception(missing.Message)); }
                        // A file that cannot be read never stops the search; the page counts it and prints the full error.
                        catch (Exception exception) { failed = true; HandledErrorLog.Report($"Folder search: could not read {path}", exception); }
                        lock (run)
                        {
                            run.FilesSearched++;
                            if (failed) run.FilesFailed++;
                            if (found is not null) run.Files.Add(found);
                            // in the same lock as its hits: the prefix never runs ahead of the hits a poll can deliver
                            run.Finished[ordinal] = path;
                            while (run.Finished.Remove(run.DonePrefix, out string? donePath)) { run.DonePrefix++; run.PrefixPath = donePath; }
                        }
                    }
                }
                catch (OperationCanceledException) { }
            })
            { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "UserSpace folder search" };
            workers[w].Start();
        }
        try
        {
            // the files, numbered in listing order: the first `skipFiles` were searched by the run this one continues
            int listed = 0;
            int skip = skipFiles;
            string lastSkipped = "";
            foreach (string path in onlyFiles ?? ListFiles(folders, skipped, token, searched))
            {
                if (listed < skip)
                {
                    lastSkipped = path;
                    listed++;
                    // The listing's file at the end of the prefix is not the one the earlier run ended on: files before it were added or
                    // removed since, the prefix means other files now - everything is read (the page replaces the hits it already holds).
                    if (listed == skip && skipAfterPath is not null && skipAfterPath.Length > 0 && !string.Equals(lastSkipped, skipAfterPath, StringComparison.OrdinalIgnoreCase))
                    {
                        skip = 0;
                        lock (run) { run.DonePrefix = 0; run.ReportedPrefix = 0; }
                        listed = 0;
                        foreach (string again in ListFiles(folders, skipped, token, searched)) queue.Add((listed++, again), token);
                        break;
                    }
                    continue;
                }
                listed++;
                queue.Add((listed - 1, path), token);
            }
            lock (run) run.FilesTotal = Math.Max(0, listed - skip);
        }
        catch (OperationCanceledException) { }
        finally
        {
            queue.CompleteAdding();
            foreach (Thread worker in workers) worker.Join();
            lock (run) { run.Done = true; run.LastTouchedUtc = DateTime.UtcNow; }
        }
    }

    private static readonly EnumerationOptions Walk = new()
    {
        IgnoreInaccessible = true,
        AttributesToSkip = FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint,
    };

    /// <summary>Every searchable file under the folders (an entry may also be one file), once, as Explorer shows them: in each
    /// folder its subfolders (each walked whole) before its own files; Office lock files ("~$") and
    /// anything under a skipped folder or equal to a skipped file left out. A folder named in <paramref name="folders"/> that lies inside a
    /// skipped one is listed all the same (<see cref="SkipsFor"/>).</summary>
    /// <param name="isListedFile">Which files are listed (by path); null = every file FastDocView reads (<see cref="FastDocViewFileTypes"/>).</param>
    internal static IEnumerable<string> ListFiles(IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped, CancellationToken token,
        IReadOnlyList<UserSpaceFolderTextSearchScope>? searched = null, Func<string, bool>? isListedFile = null)
    {
        isListedFile ??= FastDocViewFileTypes.IsSupported;
        var skippedFull = skipped.Where(p => !string.IsNullOrWhiteSpace(p)).Select(p => Path.GetFullPath(p).TrimEnd('\\', '/')).ToList();
        var searchedFull = (searched ?? Array.Empty<UserSpaceFolderTextSearchScope>())
            .Select(s => (Folders: FullPaths(s.Folders), Skipped: FullPaths(s.Skipped))).ToList();
        bool SearchedBefore(string path) => searchedFull.Any(s =>
            IsInScope(path, s.Folders, s.Skipped));
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string folder in folders)
        {
            if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder)) continue;
            List<string> skips = SkipsFor(Path.GetFullPath(folder).TrimEnd('\\', '/'), skippedFull);
            // A single file (the page's @ filter picks files by name) is searched on its own.
            if (File.Exists(folder))
            {
                string file = Path.GetFullPath(folder);
                if (isListedFile(file) && !Path.GetFileName(file).StartsWith("~$", StringComparison.Ordinal) && !skips.Any(s => IsSameOrUnder(file, s)) && !SearchedBefore(file) && seen.Add(file)) yield return file;
                continue;
            }
            if (!Directory.Exists(folder)) continue;
            foreach (string path in FilesSubfoldersFirst(folder, skips, token))
            {
                token.ThrowIfCancellationRequested();
                if (!isListedFile(path) || Path.GetFileName(path).StartsWith("~$", StringComparison.Ordinal)) continue;
                if (skips.Any(s => IsSameOrUnder(path, s)) || SearchedBefore(path) || !seen.Add(path)) continue;
                yield return path;
            }
        }
    }

    /// <summary>The skips that count for a searched folder: not those it lies deeper inside. Full paths. The page's rule too (folderSearchScope.ts).</summary>
    private static List<string> SkipsFor(string folder, IReadOnlyList<string> skipped) =>
        skipped.Where(s => folder.Equals(s, StringComparison.OrdinalIgnoreCase) || !IsSameOrUnder(folder, s)).ToList();

    /// <summary>One of the folders holds the path and no skip that counts for that folder does. Full paths.</summary>
    internal static bool IsInScope(string path, IReadOnlyList<string> folders, IReadOnlyList<string> skipped) =>
        folders.Any(f => IsSameOrUnder(path, f)
            && !skipped.Any(s => IsSameOrUnder(path, s) && (f.Equals(s, StringComparison.OrdinalIgnoreCase) || !IsSameOrUnder(f, s))));

    /// <summary>A folder's files, its subfolders' first (depth first); a skipped subfolder is never opened. A folder
    /// that cannot be listed is reported (the page prints it) and left out.</summary>
    private static IEnumerable<string> FilesSubfoldersFirst(string folder, List<string> skippedFull, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        IEnumerable<string> subfolders;
        try { subfolders = Directory.EnumerateDirectories(folder, "*", Walk).ToList(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            HandledErrorLog.Report($"Folder search: could not list the folders in {folder}", e);
            yield break;
        }
        foreach (string sub in subfolders)
        {
            if (skippedFull.Any(s => IsSameOrUnder(sub, s))) continue;
            foreach (string path in FilesSubfoldersFirst(sub, skippedFull, token)) yield return path;
        }
        List<string> files;
        try { files = Directory.EnumerateFiles(folder, "*", Walk).ToList(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            HandledErrorLog.Report($"Folder search: could not list the files in {folder}", e);
            yield break;
        }
        foreach (string path in files) yield return path;
    }

    private static List<string> FullPaths(IEnumerable<string>? paths) =>
        (paths ?? Enumerable.Empty<string>()).Where(p => !string.IsNullOrWhiteSpace(p) && Path.IsPathRooted(p))
            .Select(p => Path.GetFullPath(p).TrimEnd('\\', '/')).ToList();

    internal static bool IsSameOrUnder(string path, string skippedPath) =>
        path.Equals(skippedPath, StringComparison.OrdinalIgnoreCase)
        || (path.Length > skippedPath.Length && path.StartsWith(skippedPath, StringComparison.OrdinalIgnoreCase)
            && (path[skippedPath.Length] == '\\' || path[skippedPath.Length] == '/'));

    /// <summary>Every hit of the file (body first, then notes), or null when it has none. FastDocView's no-index
    /// read (WordDocumentQuickSearch.AllHits): one streaming pass over a .docx's main part gives each hit paragraph's
    /// text as the search read it, with no index and no render; what it cannot decide alone (notes, fields that need
    /// the index, other formats) opens the file and searches it as before - the same hits either way (FastDocView's
    /// equality harness, quick-search-bench.yml).</summary>
    private UserSpaceFolderTextSearchFile? SearchFile(string path, string query, WordDocumentSearchOptions options, UserSpaceFolderSearchQuery? language, CancellationToken token)
    {
        var hits = new List<UserSpaceFolderTextSearchPreview>();
        WordDocumentQuickSearch.AllHits(path, query, options, hit =>
        {
            string preview = PreviewAround(Spaces.Replace(hit.Text, " ").Trim(), query, options.MatchCase, language);
            hits.Add(new UserSpaceFolderTextSearchPreview
            {
                BlockIndex = Math.Max(0, hit.BlockIndex),
                Text = preview,
                Marks = language?.MatchRanges(preview) ?? Array.Empty<int>(),
                IsNote = hit.IsNote,
                IsEndnote = hit.IsNote && hit.NoteKind == WordDocumentNoteKind.Endnote,
                NoteLabel = hit.NoteLabel,
            });
        }, token, _policy);
        return hits.Count == 0 ? null : new UserSpaceFolderTextSearchFile { Path = path, Hits = hits };
    }

    private static readonly Regex Spaces = new(@"\s+", RegexOptions.Compiled);

    /// <summary>The text around the first match: niqqud and cantillation (U+0591-U+05C7 marks) are passed over
    /// when looking, as the search does; the text itself is kept as written. No match found here (the search's
    /// own rules are wider) = the paragraph's start.</summary>
    internal static string PreviewAround(string text, string query, bool matchCase, UserSpaceFolderSearchQuery? language = null)
    {
        // A query language: the first matching WORD is the centre (the typed text, with its signs, is not in the paragraph).
        if (language is not null)
        {
            int word = language.FirstMatchStart(text);
            int from = Math.Max(0, (word < 0 ? 0 : word) - PreviewRadiusChars);
            int to = Math.Min(text.Length, (word < 0 ? 0 : word) + PreviewRadiusChars);
            if (word < 0) to = Math.Min(text.Length, 2 * PreviewRadiusChars);
            while (from > 0 && !char.IsWhiteSpace(text[from - 1])) from--;
            while (to < text.Length && !char.IsWhiteSpace(text[to])) to++;
            return (from > 0 ? "… " : "") + text[from..to].Trim() + (to < text.Length ? " …" : "");
        }
        var bare = new StringBuilder(text.Length);
        var map = new List<int>(text.Length);
        for (int i = 0; i < text.Length; i++)
        {
            if (IsHebrewMark(text[i])) continue;
            bare.Append(text[i]);
            map.Add(i);
        }
        string needle = new string(query.Trim().Where(c => !IsHebrewMark(c)).ToArray());
        int at = needle.Length == 0 ? -1 : bare.ToString().IndexOf(needle, matchCase ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase);
        int center = at < 0 ? 0 : map[at];
        int start = Math.Max(0, center - PreviewRadiusChars);
        int end = Math.Min(text.Length, center + PreviewRadiusChars + query.Length);
        if (at < 0) end = Math.Min(text.Length, 2 * PreviewRadiusChars);
        while (start > 0 && !char.IsWhiteSpace(text[start - 1])) start--;
        while (end < text.Length && !char.IsWhiteSpace(text[end])) end++;
        return (start > 0 ? "… " : "") + text[start..end].Trim() + (end < text.Length ? " …" : "");
    }

    private static bool IsHebrewMark(char c) => c >= '֑' && c <= 'ׇ' && c != '־' && c != '׀' && c != '׃' && c != '׆';

    private void ForgetOldRuns()
    {
        DateTime now = DateTime.UtcNow;
        foreach ((string id, Run run) in _runs)
        {
            bool old;
            lock (run) old = run.Done && now - run.LastTouchedUtc > ForgetFinishedAfter;
            if (old && _runs.TryRemove(id, out _)) run.Cancellation.Dispose();
        }
    }

    public void Dispose()
    {
        foreach (Run run in _runs.Values) run.Cancellation.Cancel();
        _runs.Clear();
    }
}
