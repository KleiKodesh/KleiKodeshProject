// Old search (normalizer run on every row per query) vs a word-list FTS5 version:
// the normalized text goes into a contentless FTS5 word index; each query word is looked up in
// the index's word list (fts5vocab, substring) and the matching words are OR'd in one MATCH.
// Prints numbers only (no catalog text in the log).
using System.Diagnostics;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.HebrewBooks;
using KitveiHakodesh.Core.SeforimDbCatalog;

string src = args[0], work = args[1];
string db = Path.Combine(work, "voc.db");
Directory.CreateDirectory(work);

// --- build the FTS5 copy ---
File.Copy(src, db, true);
var build = Stopwatch.StartNew();
using (var c = new SqliteConnection("Data Source=" + db))
{
    c.Open();
    void X(string sql) { var k = c.CreateCommand(); k.CommandText = sql; k.ExecuteNonQuery(); }
    c.CreateFunction<string?, string>("norm", t => string.Join(" ", SeforimDbCatalogTextNormalizer.Tokenize(t ?? "")), true);
    X("CREATE VIRTUAL TABLE f USING fts5(hay, content='', detail=none, tokenize='ascii')");
    X("INSERT INTO f(rowid, hay) SELECT id, norm(coalesce(title,'')||' '||coalesce(author,'')||' '||coalesce(categories,'')) FROM hebrewBooks");
    X("INSERT INTO f(f) VALUES('optimize')");
    X("VACUUM");
}
SqliteConnection.ClearAllPools();
build.Stop();
Console.WriteLine($"SIZE base={new FileInfo(src).Length} withFts={new FileInfo(db).Length} added={new FileInfo(db).Length - new FileInfo(src).Length} buildMs={build.ElapsedMilliseconds}");

// --- queries: random title / author words and pairs, plus abbreviations both ways ---
var queries = new List<string>();
var rnd = new Random(7);
using (var c = new SqliteConnection("Data Source=" + src + ";Mode=ReadOnly"))
{
    c.Open();
    var cmd = c.CreateCommand();
    cmd.CommandText = "SELECT title, author FROM hebrewBooks ORDER BY id";
    var rows = new List<(string t, string a)>();
    using (var r = cmd.ExecuteReader())
        while (r.Read()) rows.Add((r.IsDBNull(0) ? "" : r.GetString(0), r.IsDBNull(1) ? "" : r.GetString(1)));
    for (int n = 0; n < 400; n++)
    {
        var (title, author) = rows[rnd.Next(rows.Count)];
        var t = title.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (t.Length == 0) continue;
        int i = rnd.Next(t.Length); queries.Add(t[i]);
        if (i + 1 < t.Length) queries.Add(t[i] + " " + t[i + 1]);
        var a = author.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (a.Length > 0) queries.Add(a[rnd.Next(a.Length)]);
    }
}
foreach (var kv in SeforimDbCatalogTextNormalizer.AbbreviationEntries.Take(400))
{
    var k = kv.Key; if (k.Contains(' ') || k.Length < 2) continue;
    queries.Add(k[..^1] + "\"" + k[^1]);
    queries.Add(string.Join(" ", kv.Value[0]));
}
queries = queries.Distinct().ToList();

// --- compare ---
var old = new HebrewBooksCatalogDbQueries(src);
old.Search(queries[0], null, 100000); NewSearch(db, queries[0]);
long tOld = 0, tNew = 0; int same = 0, diff = 0, missing = 0, extra = 0, maxOld = 0, maxNew = 0;
for (int qi = 0; qi < queries.Count; qi++)
{
    var q = queries[qi];
    var sw = Stopwatch.StartNew();
    var a = old.Search(q, null, 100000).Select(b => b.Id).ToHashSet();
    sw.Stop(); tOld += sw.ElapsedMilliseconds; maxOld = Math.Max(maxOld, (int)sw.ElapsedMilliseconds);
    sw.Restart();
    var b2 = NewSearch(db, q);
    sw.Stop(); tNew += sw.ElapsedMilliseconds; maxNew = Math.Max(maxNew, (int)sw.ElapsedMilliseconds);
    if (a.SetEquals(b2)) same++;
    else
    {
        diff++; int m = a.Except(b2).Count(), e = b2.Except(a).Count(); missing += m; extra += e;
        Console.WriteLine($"DIFF query#{qi} words={q.Split(' ').Length} oldHits={a.Count} newHits={b2.Count} missing={m} extra={e}");
    }
    if ((qi + 1) % 100 == 0) Console.WriteLine($"PROGRESS {qi + 1}/{queries.Count}");
}
Console.WriteLine($"RESULTS queries={queries.Count} same={same} diff={diff} missingIds={missing} extraIds={extra}");
Console.WriteLine($"TIMING avgOldMs={tOld / (double)queries.Count:F1} maxOldMs={maxOld} avgNewMs={tNew / (double)queries.Count:F1} maxNewMs={maxNew}");

// Per query word: the index words containing it (fts5vocab row). Few -> one MATCH over them;
// many (a 1-2 letter word) -> the rows straight from the instance list, no huge OR.
// The tokenizer is 'ascii' so FTS5 splits only where ours did (at spaces): unicode61 split
// some of our tokens further, which made extra substring hits.
const int MaxMatchTerms = 200;

static HashSet<int> NewSearch(string db, string query)
{
    var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
    if (tokens.Count == 0) return new HashSet<int>();
    using var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly");
    c.Open();
    var v = c.CreateCommand();
    v.CommandText = "CREATE VIRTUAL TABLE IF NOT EXISTS temp.vr USING fts5vocab(main, f, row);"
        + "CREATE VIRTUAL TABLE IF NOT EXISTS temp.vi USING fts5vocab(main, f, instance)";
    v.ExecuteNonQuery();

    HashSet<int>? result = null;
    foreach (var t in tokens)
    {
        var tokenIds = new HashSet<int>();
        foreach (var alt in t.Alternatives)
        {
            HashSet<int>? altIds = null;
            foreach (var w in alt)
            {
                var ids = WordRows(c, w);
                if (altIds == null) altIds = ids; else altIds.IntersectWith(ids);
                if (altIds.Count == 0) break;
            }
            if (altIds != null) tokenIds.UnionWith(altIds);
        }
        if (result == null) result = tokenIds; else result.IntersectWith(tokenIds);
        if (result.Count == 0) break;
    }
    return result ?? new HashSet<int>();
}

static HashSet<int> WordRows(SqliteConnection c, string w)
{
    var ids = new HashSet<int>();
    var tc = c.CreateCommand();
    tc.CommandText = "SELECT term FROM temp.vr WHERE instr(term, @w) > 0";
    tc.Parameters.AddWithValue("@w", w);
    var terms = new List<string>();
    using (var tr = tc.ExecuteReader())
        while (tr.Read()) terms.Add(tr.GetString(0));
    if (terms.Count == 0) return ids;

    var cmd = c.CreateCommand();
    if (terms.Count <= MaxMatchTerms)
    {
        cmd.CommandText = "SELECT rowid FROM f WHERE f MATCH @m";
        cmd.Parameters.AddWithValue("@m", string.Join(" OR ", terms.Select(x => "\"" + x.Replace("\"", "\"\"") + "\"")));
    }
    else
    {
        cmd.CommandText = "SELECT DISTINCT doc FROM temp.vi WHERE instr(term, @w) > 0";
        cmd.Parameters.AddWithValue("@w", w);
    }
    using var r = cmd.ExecuteReader();
    while (r.Read()) ids.Add(r.GetInt32(0));
    return ids;
}
