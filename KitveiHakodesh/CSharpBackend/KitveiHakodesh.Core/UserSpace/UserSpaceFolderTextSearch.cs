using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.FastDocView;
using global::FastDocView;
using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>One file with a hit. The folder search stops reading a file at its FIRST hit (speed); the rest of
/// that file's hits are read on request from <see cref="Next"/> (<see cref="UserSpaceFolderTextSearch.MoreHits"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchFile
{
    public string Path { get; set; } = "";
    public UserSpaceFolderTextSearchPreview First { get; set; } = new();
    public UserSpaceFolderTextSearchPosition Next { get; set; } = new();
}

/// <summary>Where to go on reading a file's hits: the next body block, then the next note (-1 = that part done).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchPosition
{
    public int NextBlock { get; set; }
    public int NextNote { get; set; }
    public bool Done => NextBlock < 0 && NextNote < 0;
}

/// <summary>A page of a file's further hits and where the next page starts.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchMoreHits
{
    public List<UserSpaceFolderTextSearchPreview> Hits { get; set; } = new();
    public UserSpaceFolderTextSearchPosition Next { get; set; } = new();
}

/// <summary>One hit paragraph or note: the block the FastDocView page opens at (for a note, the block that
/// refers to it) and the text around the hit.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchPreview
{
    public int BlockIndex { get; set; }
    public string Text { get; set; } = "";
    /// <summary>True for a footnote / endnote hit.</summary>
    public bool IsNote { get; set; }
    public bool IsEndnote { get; set; }
    /// <summary>The note's mark as the document shows it ("3", "*"); "" for body text.</summary>
    public string NoteLabel { get; set; } = "";
}

/// <summary>A scope searched before: its folders (or single files) less what was skipped under them. A follow-up
/// search with a wider filter passes the scopes already searched, so only the newly added files are read.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchScope
{
    public List<string> Folders { get; set; } = new();
    public List<string> Skipped { get; set; } = new();
}

/// <summary>A running search's state since <c>fromFile</c>: the files with hits found after that point,
/// how many files were searched of how many, and whether it finished.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderTextSearchProgress
{
    public List<UserSpaceFolderTextSearchFile> Files { get; set; } = new();
    public int FilesSearched { get; set; }
    /// <summary>-1 while the folders are still being listed.</summary>
    public int FilesTotal { get; set; } = -1;
    /// <summary>Files that could not be read (broken, password-protected, locked).</summary>
    public int FilesFailed { get; set; }
    public bool Done { get; set; }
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
    private const int BlocksPerSearchBatch = 2000;
    private const int PreviewRadiusChars = 90;
    private static readonly TimeSpan ForgetFinishedAfter = TimeSpan.FromMinutes(10);

    private sealed class Run
    {
        public readonly CancellationTokenSource Cancellation = new();
        public readonly List<UserSpaceFolderTextSearchFile> Files = new();
        public int FilesSearched, FilesTotal = -1, FilesFailed;
        public bool Done;
        public DateTime LastTouchedUtc = DateTime.UtcNow;
    }

    private readonly ConcurrentDictionary<string, Run> _runs = new(StringComparer.Ordinal);
    private readonly WordIndexPolicy _policy = new() { CacheDirectory = FastDocViewOpenDocuments.IndexCacheDirectory, IndexesOnDemand = true };

    /// <summary>Starts a search and returns its id. <paramref name="skipped"/>: folders and files under
    /// <paramref name="folders"/> the user unchecked. <paramref name="searched"/>: scopes an earlier search of the
    /// same query already read - their files are left out.</summary>
    public string Start(string query, IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped, bool matchCase,
        IReadOnlyList<UserSpaceFolderTextSearchScope>? searched = null)
    {
        ForgetOldRuns();
        string id = Guid.NewGuid().ToString("N");
        var run = new Run();
        _runs[id] = run;
        Directory.CreateDirectory(FastDocViewOpenDocuments.IndexCacheDirectory);
        _ = Task.Factory.StartNew(() => Execute(run, query, folders, skipped, matchCase, searched), run.Cancellation.Token,
            TaskCreationOptions.LongRunning, TaskScheduler.Default);
        return id;
    }

    public UserSpaceFolderTextSearchProgress Poll(string id, int fromFile)
    {
        if (!_runs.TryGetValue(id, out Run? run)) return new UserSpaceFolderTextSearchProgress { Found = false, Done = true };
        lock (run)
        {
            run.LastTouchedUtc = DateTime.UtcNow;
            int from = Math.Clamp(fromFile, 0, run.Files.Count);
            return new UserSpaceFolderTextSearchProgress
            {
                Files = run.Files.GetRange(from, run.Files.Count - from),
                FilesSearched = run.FilesSearched,
                FilesTotal = run.FilesTotal,
                FilesFailed = run.FilesFailed,
                Done = run.Done,
            };
        }
    }

    public void Cancel(string id)
    {
        if (_runs.TryRemove(id, out Run? run)) run.Cancellation.Cancel();
    }

    private void Execute(Run run, string query, IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped, bool matchCase,
        IReadOnlyList<UserSpaceFolderTextSearchScope>? searched)
    {
        CancellationToken token = run.Cancellation.Token;
        var options = new WordDocumentSearchOptions(MatchCase: matchCase);
        // Speed first in this mode (user 2026-11-30: "max out the system, within reasonable limits").
        // Producer / consumers: this thread lists the files into a bounded queue while the workers search them,
        // so searching starts with the first file found, not after the whole tree is listed. Workers = 2 x cores:
        // a file's reads block, and the extra threads fill those waits (bench/folder-text-search, GitHub Actions
        // 2026-11-30, 4 cores, 5,316 files: 2x cores 7.2 s, cores 8.1 s, cores-1 8.5 s, one at a time 12.5 s).
        // Below-normal priority (measured: no cost): they take every idle cycle, and the app and the user's other
        // programs still come first. The queue is bounded, so a huge tree never fills memory with paths.
        using var queue = new System.Collections.Concurrent.BlockingCollection<string>(boundedCapacity: 512);
        int workerCount = Math.Max(2, Environment.ProcessorCount * 2);
        var workers = new Thread[workerCount];
        for (int w = 0; w < workerCount; w++)
        {
            workers[w] = new Thread(() =>
            {
                try
                {
                    foreach (string path in queue.GetConsumingEnumerable(token))
                    {
                        UserSpaceFolderTextSearchFile? found = null;
                        bool failed = false;
                        try { found = SearchFile(path, query, options, token); }
                        catch (OperationCanceledException) { return; }
                        // A file that cannot be read never stops the search; the page counts it and prints the full error.
                        catch (Exception exception) { failed = true; HandledErrorLog.Report($"Folder search: could not read {path}", exception); }
                        lock (run)
                        {
                            run.FilesSearched++;
                            if (failed) run.FilesFailed++;
                            if (found is not null) run.Files.Add(found);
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
            int listed = 0;
            foreach (string path in ListFiles(folders, skipped, token, searched))
            {
                queue.Add(path, token);
                listed++;
            }
            lock (run) run.FilesTotal = listed;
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
    /// anything under a skipped folder or equal to a skipped file left out.</summary>
    internal static IEnumerable<string> ListFiles(IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped, CancellationToken token,
        IReadOnlyList<UserSpaceFolderTextSearchScope>? searched = null)
    {
        var skippedFull = skipped.Where(p => !string.IsNullOrWhiteSpace(p)).Select(p => Path.GetFullPath(p).TrimEnd('\\', '/')).ToList();
        var searchedFull = (searched ?? Array.Empty<UserSpaceFolderTextSearchScope>())
            .Select(s => (Folders: FullPaths(s.Folders), Skipped: FullPaths(s.Skipped))).ToList();
        bool SearchedBefore(string path) => searchedFull.Any(s =>
            s.Folders.Any(f => IsSameOrUnder(path, f)) && !s.Skipped.Any(k => IsSameOrUnder(path, k)));
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string folder in folders)
        {
            if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder)) continue;
            // A single file (the page's @ filter picks files by name) is searched on its own.
            if (File.Exists(folder))
            {
                string file = Path.GetFullPath(folder);
                if (FastDocViewFileTypes.IsSupported(file) && !skippedFull.Any(s => IsSameOrUnder(file, s)) && !SearchedBefore(file) && seen.Add(file)) yield return file;
                continue;
            }
            if (!Directory.Exists(folder)) continue;
            foreach (string path in FilesSubfoldersFirst(folder, skippedFull, token))
            {
                token.ThrowIfCancellationRequested();
                if (!FastDocViewFileTypes.IsSupported(path) || Path.GetFileName(path).StartsWith("~$", StringComparison.Ordinal)) continue;
                if (skippedFull.Any(s => IsSameOrUnder(path, s)) || SearchedBefore(path) || !seen.Add(path)) continue;
                yield return path;
            }
        }
    }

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

    private static bool IsSameOrUnder(string path, string skippedPath) =>
        path.Equals(skippedPath, StringComparison.OrdinalIgnoreCase)
        || (path.Length > skippedPath.Length && path.StartsWith(skippedPath, StringComparison.OrdinalIgnoreCase)
            && (path[skippedPath.Length] == '\\' || path[skippedPath.Length] == '/'));

    /// <summary>The file's first hit (body first, then notes), or null; the search stops there.</summary>
    private UserSpaceFolderTextSearchFile? SearchFile(string path, string query, WordDocumentSearchOptions options, CancellationToken token)
    {
        using IWordWindowedDocument document = WordWindowedDocumentOpener.Open(path, _policy, cancellation: token);
        var position = new UserSpaceFolderTextSearchPosition { NextBlock = 0, NextNote = 0 };
        List<UserSpaceFolderTextSearchPreview> hits = ReadHits(document, query, options, position, 1, token);
        return hits.Count == 0 ? null : new UserSpaceFolderTextSearchFile { Path = path, First = hits[0], Next = position };
    }

    /// <summary>A file's next hits from <paramref name="from"/> (the "more in this file" expander): up to
    /// <paramref name="max"/>, and where the page after them starts.</summary>
    public UserSpaceFolderTextSearchMoreHits MoreHits(string path, string query, UserSpaceFolderTextSearchPosition from, int max, bool matchCase, CancellationToken token = default)
    {
        using IWordWindowedDocument document = WordWindowedDocumentOpener.Open(path, _policy, cancellation: token);
        var position = new UserSpaceFolderTextSearchPosition { NextBlock = from.NextBlock, NextNote = from.NextNote };
        var hits = ReadHits(document, query, new WordDocumentSearchOptions(MatchCase: matchCase), position, Math.Clamp(max, 1, 500), token);
        return new UserSpaceFolderTextSearchMoreHits { Hits = hits, Next = position };
    }

    /// <summary>Up to <paramref name="max"/> hits from <paramref name="position"/>, which is moved past them: body
    /// blocks first, then notes. A batch's hits beyond <paramref name="max"/> are left for the next call.</summary>
    private static List<UserSpaceFolderTextSearchPreview> ReadHits(IWordWindowedDocument document, string query, WordDocumentSearchOptions options,
        UserSpaceFolderTextSearchPosition position, int max, CancellationToken token)
    {
        var hits = new List<UserSpaceFolderTextSearchPreview>();
        while (position.NextBlock >= 0 && hits.Count < max)
        {
            token.ThrowIfCancellationRequested();
            WordDocumentSearchBatch batch = document.Search(query, options, position.NextBlock, BlocksPerSearchBatch);
            int take = Math.Min(batch.HitBlocks.Length, max - hits.Count);
            for (int i = 0; i < take; i++) hits.Add(BodyHit(document, batch.HitBlocks[i], query, options.MatchCase));
            if (take < batch.HitBlocks.Length) position.NextBlock = batch.HitBlocks[take - 1] + 1;
            else position.NextBlock = batch.ReachedEnd ? -1 : batch.NextBlock;
        }
        IReadOnlyList<WordDocumentNoteReference> references = document.NoteReferences;
        if (references.Count == 0) position.NextNote = -1;
        while (position.NextNote >= 0 && hits.Count < max)
        {
            token.ThrowIfCancellationRequested();
            WordDocumentSearchBatch batch = document.SearchNotes(query, options, position.NextNote, BlocksPerSearchBatch);
            int take = Math.Min(batch.HitBlocks.Length, max - hits.Count);
            for (int i = 0; i < take; i++) hits.Add(NoteHit(document, references, batch.HitBlocks[i], query, options.MatchCase));
            if (take < batch.HitBlocks.Length) position.NextNote = batch.HitBlocks[take - 1] + 1;
            else position.NextNote = batch.ReachedEnd ? -1 : batch.NextBlock;
        }
        return hits;
    }

    private static UserSpaceFolderTextSearchPreview BodyHit(IWordWindowedDocument document, int block, string query, bool matchCase)
    {
        string text = "";
        foreach (WordDocumentBlockHtml rendered in document.RenderBlocks(block, 1))
            text = PreviewAround(PlainText(rendered.Html), query, matchCase);
        return new UserSpaceFolderTextSearchPreview { BlockIndex = block, Text = text };
    }

    /// <summary>A note hit opens at the block that refers to the note (note index = place in NoteReferences).</summary>
    private static UserSpaceFolderTextSearchPreview NoteHit(IWordWindowedDocument document, IReadOnlyList<WordDocumentNoteReference> references, int note, string query, bool matchCase)
    {
        string text = "", label = "";
        foreach (WordDocumentNoteHtml rendered in document.RenderNotes(note, 1))
        {
            text = PreviewAround(PlainText(rendered.Html), query, matchCase);
            label = rendered.Label;
        }
        bool known = note < references.Count;
        return new UserSpaceFolderTextSearchPreview
        {
            BlockIndex = known ? references[note].BlockIndex : 0,
            Text = text,
            IsNote = true,
            IsEndnote = known && references[note].Kind == WordDocumentNoteKind.Endnote,
            NoteLabel = label,
        };
    }

    private static readonly Regex Tags = new("<[^>]*>", RegexOptions.Compiled);
    private static readonly Regex Spaces = new(@"\s+", RegexOptions.Compiled);

    internal static string PlainText(string html) => Spaces.Replace(WebUtility.HtmlDecode(Tags.Replace(html, " ")), " ").Trim();

    /// <summary>The text around the first match: niqqud and cantillation (U+0591-U+05C7 marks) are passed over
    /// when looking, as the search does; the text itself is kept as written. No match found here (the search's
    /// own rules are wider) = the paragraph's start.</summary>
    internal static string PreviewAround(string text, string query, bool matchCase)
    {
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
