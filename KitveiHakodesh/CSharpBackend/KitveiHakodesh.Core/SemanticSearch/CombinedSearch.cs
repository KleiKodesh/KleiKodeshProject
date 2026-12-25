using System.Text;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Combined search (words and meaning, one list): the app's two engines wired together, nothing of its own. The
/// full-text search streams as always (its own session, frames, paging); the search by meaning runs beside it on
/// whatever semantic source the app uses now (<see cref="SemanticSearchLibrary.Search"/>: a keyed vector set or the
/// pack). The full-text search's first <see cref="Window"/> hits and the meaning hits are merged by reciprocal-rank
/// fusion (<see cref="Fuse"/>) into the list's head; the rest of the full-text stream follows as it comes, without the
/// lines already shown. Without a semantic source the list is the full-text search's alone.
/// </summary>
public static class CombinedSearch
{
    /// <summary>Full-text hits merged with the meaning hits: as many as the meaning side gives (Pardes's k, 150).</summary>
    public const int Window = 150;

    /// <summary>Reciprocal-rank fusion's k (Cormack et al. 2009): a line's score is the sum of 1 / (k + rank).</summary>
    public const int RrfK = 60;

    /// <summary>
    /// The two ranked lists as one, best first: each line scores 1 / (<see cref="RrfK"/> + rank) in each list it is in
    /// (rank from 1), summed; ties keep the full-text order, then the meaning order. A line in both lists keeps its
    /// full-text hit (its word marks).
    /// </summary>
    public static List<FtsHit> Fuse(IReadOnlyList<FtsHit> fullText, IReadOnlyList<FtsHit> meaning)
    {
        var lines = new Dictionary<long, (FtsHit Hit, double Score, int Order)>(fullText.Count + meaning.Count);
        int order = 0;
        void Add(IReadOnlyList<FtsHit> list)
        {
            int rank = 0;
            var seen = new HashSet<long>();
            foreach (var hit in list)
            {
                if (!seen.Add(hit.LineId)) continue;
                rank++;
                double score = 1.0 / (RrfK + rank);
                lines[hit.LineId] = lines.TryGetValue(hit.LineId, out var had)
                    ? (had.Hit, had.Score + score, had.Order)
                    : (hit, score, order++);
            }
        }
        Add(fullText);
        Add(meaning);
        return lines.Values.OrderByDescending(v => v.Score).ThenBy(v => v.Order).Select(v => v.Hit).ToList();
    }

    /// <summary>
    /// Runs a combined search: <paramref name="searchWords"/> is the full-text search's stream (it calls the emit it is
    /// given per frame), <paramref name="searchMeaning"/> the search by meaning. Frames go to <paramref name="emit"/> in
    /// the full-text stream's shape: its frames until it has <see cref="Window"/> hits (or ends) with their hits held
    /// back, then the fused head, then the rest of the stream as it comes.
    /// </summary>
    public static async Task StreamAsync(string query, List<BookSelectionRule>? selection, List<int>? atBookIds,
        Func<SemanticSearchRequest, SemanticSearchResult> searchMeaning, Func<Func<FtsStreamChunk, Task>, Task> searchWords,
        Func<FtsStreamChunk, Task> emit, CancellationToken ct)
    {
        string meaningText = MeaningText(query);
        var meaningTask = meaningText.Length == 0
            ? Task.FromResult<SemanticSearchResult?>(null)
            : Task.Run<SemanticSearchResult?>(() => SearchMeaning(searchMeaning,
                new SemanticSearchRequest { Query = meaningText, Selection = selection, AtBookIds = atBookIds, Count = Window }), ct);
        var held = new List<FtsStreamChunk>();
        int heldHits = 0;
        HashSet<long>? sent = null; // the head is out: the lines it showed

        async Task Frame(FtsStreamChunk chunk)
        {
            if (sent != null)
            {
                chunk.Results.RemoveAll(h => !sent.Add(h.LineId));
                await emit(chunk);
                return;
            }
            // the index is being built or was changed under the search, or a newer search ended it
            if (!chunk.Ready || chunk.Stopped || chunk.Superseded) { sent = new HashSet<long>(); await emit(chunk); return; }
            held.Add(chunk);
            heldHits += chunk.Results.Count;
            if (heldHits < Window && !chunk.Done && chunk.Error == null) return;
            var meaning = await meaningTask;
            var fullText = held.SelectMany(c => c.Results).ToList();
            var head = Fuse(fullText, meaning is { Ready: true } ? meaning.Results : new List<FtsHit>());
            sent = new HashSet<long>(head.Select(h => h.LineId));
            var last = held[^1];
            var end = last.Done || last.Error != null ? last : null;
            foreach (var c in held)
            {
                if (c == end) continue;
                c.Results = new List<FtsHit>();
                await emit(c);
            }
            if (head.Count > 0)
            {
                var wordLines = new HashSet<long>(fullText.Select(h => h.LineId));
                await emit(new FtsStreamChunk
                {
                    Results = head,
                    // the meaning lines' texts (a full-text line's snippet comes as usual)
                    SnippetTexts = meaning?.SnippetTexts.Where(t => !wordLines.Contains(t.LineId)).ToList() ?? new List<FtsSnippetText>(),
                });
            }
            if (end != null)
            {
                end.Results = new List<FtsHit>();
                await emit(end);
            }
            held.Clear();
        }

        await searchWords(Frame);
    }

    /// <summary>The meaning side; a failure there leaves the list to the words (null).</summary>
    private static SemanticSearchResult? SearchMeaning(Func<SemanticSearchRequest, SemanticSearchResult> search, SemanticSearchRequest request)
    {
        try { return search(request); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException or InvalidDataException
                                      or Microsoft.Data.Sqlite.SqliteException)
        {
            return null;
        }
    }

    /// <summary>The text the meaning side embeds: the query without the full-text syntax (quotes, wildcards, fuzzy and
    /// grammar marks, '|', '>N', excluded words).</summary>
    public static string MeaningText(string query)
    {
        var words = new List<string>();
        foreach (string raw in Regex.Split(query ?? "", @"[\s|]+"))
        {
            if (raw.Length == 0 || raw[0] == '>' || (raw.Length > 1 && raw[0] == '-')) continue;
            var sb = new StringBuilder(raw.Length);
            foreach (char c in Regex.Replace(raw, @"~\d*", ""))
                if (c is not ('"' or '*' or '?' or '%' or '^' or '@')) sb.Append(c);
            if (sb.Length > 0) words.Add(sb.ToString());
        }
        return string.Join(' ', words);
    }
}
