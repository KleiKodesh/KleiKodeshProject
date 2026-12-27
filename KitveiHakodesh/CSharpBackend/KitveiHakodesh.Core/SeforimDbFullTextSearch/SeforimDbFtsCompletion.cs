using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using FtsLib.Index;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbCatalog;
using MessagePack;
using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch;

/// <summary>ftsComplete: the text before the caret of one editor.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsCompleteRequest
{
    /// <summary>The editor typing (one autocomplete run each; ftsCompleteClose ends it).</summary>
    public string EditorId { get; set; } = "";

    /// <summary>The text before the caret, from the paragraph's (or the last sentence's) start.</summary>
    public string Text { get; set; } = "";

    /// <summary>The text before <see cref="Text"/> (the paragraph before): read for the quote's source only.</summary>
    public string? Context { get; set; }

    /// <summary>The book the notebook is on (it and its commentaries are looked in first), if any.</summary>
    public int? NotebookBookId { get; set; }

    /// <summary>The document's file path: with no notebook book, its name or its folders' name the book
    /// ("22בבא קמא/מרובה/חבורה 3.docx"), for "לקמן צג:" and "כתב רש"י".</summary>
    public string? DocumentPath { get; set; }
}

/// <summary>ftsComplete's answer: the words that follow, or none.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsCompleteResult
{
    /// <summary>The offered words (the half-typed one whole); empty: nothing to offer.</summary>
    public List<string> Words { get; set; } = new();

    /// <summary>The line the words are from (0 when none).</summary>
    public long LineId { get; set; }

    /// <summary>The text the answer is for (the page drops an answer to older text).</summary>
    public string Text { get; set; } = "";
}

/// <summary>
/// Autocomplete in notebooks: one engine run per editor (memory only), the places to look in by
/// the user's order - the notebook's book and its commentaries, then the base books from the most
/// basic down, then the whole library. A new request from an editor cancels the one before it (a
/// new keystroke makes the old answer useless, as VS Code does); a run idle for ten minutes, or
/// whose editor closed, is freed.
/// </summary>
public sealed partial class SeforimDbFtsIndexCoordinator
{
    private static readonly TimeSpan CompletionIdle = TimeSpan.FromMinutes(10);

    private sealed class CompletionRun : IDisposable
    {
        public LibraryCompletion? Session;
        public int? NotebookBookId;
        public string ClueKey = "";
        public string ClueWindow = "";
        public string NamedKey = "\0";
        public string? DocumentPath;
        public int? DocumentBook;
        public long? Named;
        public SeforimDbCompletionClues.Clue Clue = SeforimDbCompletionClues.Clue.None;
        public DateTime LastUsed = DateTime.UtcNow;
        public CancellationTokenSource? Current;
        public readonly SemaphoreSlim Gate = new SemaphoreSlim(1, 1);

        public void Dispose()
        {
            Session?.Dispose();
            Session = null;
        }
    }

    private HashSet<long>? _completionBaseBooks;

    private HashSet<long> CompletionBaseBooks(SeforimDbQueries queries)
    {
        var bases = _completionBaseRanks ??= queries.ReadCompletionBaseRanks();
        var set = _completionBaseBooks;
        if (set == null || !ReferenceEquals(_completionBaseBooksOf, bases))
        {
            set = new HashSet<long>(bases.SelectMany(b => b));
            _completionBaseBooks = set;
            _completionBaseBooksOf = bases;
        }
        return set;
    }
    private object? _completionBaseBooksOf;

    private readonly Dictionary<string, CompletionRun> _completions = new(StringComparer.Ordinal);
    private List<List<long>>? _completionBaseRanks;

    /// <summary>
    /// The continuation of <see cref="FtsCompleteRequest.Text"/>, or no words: nothing yet, more
    /// than one continuation, the phrase too common so far, no library, or the index not built. A newer
    /// request from the same editor cancels this one (throws <see cref="OperationCanceledException"/>).
    /// </summary>
    public FtsCompleteResult Complete(FtsCompleteRequest request, SeforimDbQueries queries, SeforimDbCatalogIndex? catalog, CancellationToken ct)
    {
        var result = new FtsCompleteResult { Text = request.Text };
        if (!HasDb)   // no library, or its file gone: as Search, whatever the index holds
        {
            lock (_completions) DropIdleCompletions();
            return result;
        }
        // a reset stops it, and waits for it before closing the engine; while the index is not ready, nothing
        using var search = BeginSearch(ct);
        if (search == null) return result;
        CompletionRun run;
        CancellationTokenSource mine;
        lock (_completions)
        {
            DropIdleCompletions();
            if (!_completions.TryGetValue(request.EditorId, out run!))
                _completions[request.EditorId] = run = new CompletionRun();
            run.Current?.Cancel();
            mine = CancellationTokenSource.CreateLinkedTokenSource(search.Token);
            run.Current = mine;
            run.LastUsed = DateTime.UtcNow;
        }
        try
        {
            run.Gate.Wait(mine.Token);
            try
            {
                var index = GetEngine().Index;
                // a document not on a book: the book its name names (read once per path)
                if (request.NotebookBookId == null && catalog != null && request.DocumentPath != run.DocumentPath)
                {
                    var bases = _completionBaseRanks ??= queries.ReadCompletionBaseRanks();
                    run.DocumentBook = string.IsNullOrEmpty(request.DocumentPath) ? null
                        : (int?)SeforimDbCompletionClues.BookOfDocumentPath(request.DocumentPath, catalog, bases, mine.Token);
                    run.DocumentPath = request.DocumentPath;
                }
                int? notebookBook = request.NotebookBookId ?? run.DocumentBook;
                bool current = run.Session != null && run.Session.IsCurrent(index);
                // the source named before the quote (read again only when those words change)
                string withContext = string.IsNullOrEmpty(request.Context) ? request.Text : request.Context + " " + request.Text;
                var (earlier, window) = SeforimDbCompletionClues.ContextOf(withContext);
                string clueKey = earlier + "\u0001" + window;
                if (clueKey != run.ClueWindow)
                {
                    run.Clue = SeforimDbCompletionClues.Read(window, earlier, catalog, queries.ReadCompletionCommentaries, CompletionBaseBooks(queries).Contains, mine.Token);
                    // without the catalog (still building) the window is read again next time
                    run.ClueWindow = catalog != null ? clueKey : "\0";
                }
                // no reference before the quote: a commentator of the notebook's book named in the text ("כתב רש"י"),
                // read again only when the finished words change
                var clue = run.Clue;
                if (clue.Books.Count == 0 && notebookBook is int onBook && catalog != null)
                {
                    int cut = request.Text.Length > 0 && !char.IsWhiteSpace(request.Text[^1]) ? request.Text.TrimEnd().LastIndexOfAny(new[] { ' ', '\t' }) + 1 : request.Text.Length;
                    string finished = onBook + "|" + request.Context + "|" + request.Text[..cut];
                    if (finished != run.NamedKey)
                    {
                        run.Named = SeforimDbCompletionClues.CommentatorNamed(withContext, queries.ReadCompletionCommentaries(onBook), catalog, mine.Token);
                        run.NamedKey = finished;
                    }
                    if (run.Named is long named) clue = clue with { Books = new[] { named } };
                }
                if (!current || run.NotebookBookId != notebookBook || run.ClueKey != clue.Key)
                {
                    run.Dispose();
                    if (run.Session == null && !current) lock (_completions) _completionBaseRanks = null;   // the library may have changed
                    var notebook = notebookBook is int book ? queries.ReadCompletionNotebookRank(book) : null;
                    var bases = _completionBaseRanks ??= queries.ReadCompletionBaseRanks();
                    run.Session = index.OpenCompletion(new CompletionOptions { Ranks = BuildCompletionRanks(clue, notebook, bases) });
                    run.NotebookBookId = notebookBook;
                    run.ClueKey = clue.Key;
                    if (run.Session == null) return result;
                }
                var found = run.Session.Complete(request.Text, mine.Token);
                if (found != null)
                {
                    result.Words = found.Words.ToList();
                    result.LineId = found.LineId;
                }
                return result;
            }
            finally { run.Gate.Release(); }
        }
        finally
        {
            lock (_completions)
                if (run.Current == mine) run.Current = null;
            mine.Dispose();
        }
    }

    /// <summary>Frees an editor's autocomplete run (its editor closed).</summary>
    public void CloseCompletion(string editorId)
    {
        CompletionRun? run;
        lock (_completions)
        {
            if (!_completions.Remove(editorId, out run)) return;
            run.Current?.Cancel();
        }
        run.Gate.Wait();
        try { run.Dispose(); }
        finally { run.Gate.Release(); }
    }

    /// <summary>The editors' runs let go of the index (each holds a snapshot of it between requests); the next
    /// request opens it again.</summary>
    private void CloseCompletionSessions()
    {
        List<CompletionRun> runs;
        lock (_completions) runs = _completions.Values.ToList();
        foreach (var run in runs)
        {
            run.Gate.Wait();
            try { run.Dispose(); }
            finally { run.Gate.Release(); }
        }
    }

    private void DropIdleCompletions()
    {
        foreach (var (id, run) in _completions.Where(kv => DateTime.UtcNow - kv.Value.LastUsed > CompletionIdle).ToList())
        {
            if (!run.Gate.Wait(0)) continue;   // in use: next time
            try { run.Dispose(); }
            finally { run.Gate.Release(); }
            _completions.Remove(id);
        }
    }

    /// <summary>
    /// The places to look in, best first: the books the text names before the quote, the book
    /// groups it names ("תנן" the Mishna), the notebook's book and its commentaries, the base
    /// books from the most basic down, then the whole library. <paramref name="baseRanks"/> is
    /// <see cref="SeforimDbQueries.ReadCompletionBaseRanks"/>, whose order the clue groups index.
    /// </summary>
    public static List<CompletionRank> BuildCompletionRanks(SeforimDbCompletionClues.Clue clue, List<long>? notebook, List<List<long>> baseRanks)
    {
        var ranks = new List<CompletionRank>();
        if (clue.Books.Count > 0) ranks.Add(new CompletionRank { Books = clue.Books.ToList() });
        foreach (int g in clue.Groups)
            if (g < baseRanks.Count && baseRanks[g].Count > 0) ranks.Add(new CompletionRank { Books = baseRanks[g] });
        // the notebook's book alone, then its commentaries: they quote it in many wordings, and
        // one rank with both has more than one continuation, so nothing would show
        if (notebook is { Count: > 0 })
        {
            ranks.Add(new CompletionRank { Books = new List<long> { notebook[0] } });
            if (notebook.Count > 1) ranks.Add(new CompletionRank { Books = notebook.Skip(1).ToList() });
        }
        foreach (var group in baseRanks)
            if (group.Count > 0) ranks.Add(new CompletionRank { Books = group });
        ranks.Add(new CompletionRank());   // the whole library
        return ranks;
    }
}
