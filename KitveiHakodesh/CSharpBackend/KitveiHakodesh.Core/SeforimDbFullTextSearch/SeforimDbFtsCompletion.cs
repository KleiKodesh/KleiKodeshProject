using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using FtsLib.Index;
using KitveiHakodesh.Core.SeforimDb;
using MessagePack;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch;

/// <summary>ftsComplete: the text before the caret of one editor.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FtsCompleteRequest
{
    /// <summary>The editor typing (one autocomplete run each; ftsCompleteClose ends it).</summary>
    public string EditorId { get; set; } = "";

    /// <summary>The text before the caret, from the paragraph's (or the last sentence's) start.</summary>
    public string Text { get; set; } = "";

    /// <summary>The book the notebook is on (it and its commentaries are looked in first), if any.</summary>
    public int? NotebookBookId { get; set; }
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
        public DateTime LastUsed = DateTime.UtcNow;
        public CancellationTokenSource? Current;
        public readonly SemaphoreSlim Gate = new SemaphoreSlim(1, 1);

        public void Dispose()
        {
            Session?.Dispose();
            Session = null;
        }
    }

    private readonly Dictionary<string, CompletionRun> _completions = new(StringComparer.Ordinal);
    private List<List<long>>? _completionBaseRanks;

    /// <summary>
    /// The continuation of <see cref="FtsCompleteRequest.Text"/>, or no words: nothing yet, more
    /// than one continuation, the phrase too common so far, or the index not built. A newer
    /// request from the same editor cancels this one (throws <see cref="OperationCanceledException"/>).
    /// </summary>
    public FtsCompleteResult Complete(FtsCompleteRequest request, SeforimDbQueries queries, CancellationToken ct)
    {
        var result = new FtsCompleteResult { Text = request.Text };
        CompletionRun run;
        CancellationTokenSource mine;
        lock (_completions)
        {
            DropIdleCompletions();
            if (!_completions.TryGetValue(request.EditorId, out run!))
                _completions[request.EditorId] = run = new CompletionRun();
            run.Current?.Cancel();
            mine = CancellationTokenSource.CreateLinkedTokenSource(ct);
            run.Current = mine;
            run.LastUsed = DateTime.UtcNow;
        }
        try
        {
            run.Gate.Wait(mine.Token);
            try
            {
                var index = GetEngine().Index;
                bool current = run.Session != null && run.Session.IsCurrent(index);
                if (!current || run.NotebookBookId != request.NotebookBookId)
                {
                    run.Dispose();
                    if (run.Session == null && !current) lock (_completions) _completionBaseRanks = null;   // the library may have changed
                    run.Session = index.OpenCompletion(new CompletionOptions { Ranks = CompletionRanks(request.NotebookBookId, queries) });
                    run.NotebookBookId = request.NotebookBookId;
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

    private List<CompletionRank> CompletionRanks(int? notebookBookId, SeforimDbQueries queries)
    {
        var ranks = new List<CompletionRank>();
        if (notebookBookId is int book)
            ranks.Add(new CompletionRank { Books = queries.ReadCompletionNotebookRank(book) });
        var bases = _completionBaseRanks ??= queries.ReadCompletionBaseRanks();
        foreach (var group in bases)
            ranks.Add(new CompletionRank { Books = group });
        ranks.Add(new CompletionRank());   // the whole library
        return ranks;
    }
}
