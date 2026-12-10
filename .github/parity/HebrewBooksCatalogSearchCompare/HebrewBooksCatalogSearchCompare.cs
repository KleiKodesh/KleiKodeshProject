// The old HebrewBooks catalog search (tokenizer run on every row per query + LIKE, kept here as
// the reference) vs Core's search over the word index, both fresh and typed letter by letter
// through a search session (narrowing). Compares full hit sets (limit 100000).
// Prints numbers only (no catalog text in the log).
using System.Diagnostics;
using System.Text;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.HebrewBooks;
using KitveiHakodesh.Core.SeforimDbCatalog;

string src = args[0], work = args[1];
string db = Path.Combine(work, "indexed.db");
string reference = Path.Combine(work, "reference.db");
Directory.CreateDirectory(work);
File.Copy(src, db, true);
File.Copy(src, reference, true);

var build = Stopwatch.StartNew();
bool rebuilt = HebrewBooksCatalogDbQueries.BuildSearchIndex(db);
build.Stop();
Console.WriteLine($"SIZE source={new FileInfo(src).Length} indexed={new FileInfo(db).Length} rebuilt={rebuilt} buildMs={build.ElapsedMilliseconds}");

// --- queries: random title / author words and pairs, plus abbreviations both ways ---
var queries = new List<string>();
var rnd = new Random(7);
using (var c = new SqliteConnection("Data Source=" + reference + ";Mode=ReadOnly"))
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
var core = new HebrewBooksCatalogDbQueries(db);
OldSearch(reference, queries[0]); core.Search(queries[0], null, 100000);
long tOld = 0, tNew = 0, tKey = 0; int keys = 0, same = 0, diff = 0, typedDiff = 0, maxOld = 0, maxNew = 0, maxKey = 0;
var keyTimes = new List<long>();
var sharedSession = new HebrewBooksCatalogSearchSession();
for (int qi = 0; qi < queries.Count; qi++)
{
    var q = queries[qi];
    var sw = Stopwatch.StartNew();
    var expected = OldSearch(reference, q);
    sw.Stop(); tOld += sw.ElapsedMilliseconds; maxOld = Math.Max(maxOld, (int)sw.ElapsedMilliseconds);

    sw.Restart();
    var fresh = core.Search(q, null, 100000).Select(b => b.Id).ToHashSet();
    sw.Stop(); tNew += sw.ElapsedMilliseconds; maxNew = Math.Max(maxNew, (int)sw.ElapsedMilliseconds);
    if (expected.SetEquals(fresh)) same++;
    else { diff++; Console.WriteLine($"DIFF fresh query#{qi} words={q.Split(' ').Length} old={expected.Count} new={fresh.Count} missing={expected.Except(fresh).Count()} extra={fresh.Except(expected).Count()}"); }

    // Typed letter by letter, then erased to half, through ONE session shared by all queries
    // (like the app): every keystroke's answer must equal a fresh search.
    var steps = new List<string>();
    for (int n = 1; n <= q.Length; n++) steps.Add(q[..n]);
    for (int n = q.Length - 1; n >= Math.Max(1, q.Length / 2); n--) steps.Add(q[..n]);
    for (int step = 0; step < steps.Count; step++)
    {
        var prefix = steps[step];
        int n = step + 1;
        sw.Restart();
        var typed = core.Search(prefix, null, 100000, default, sharedSession).Select(b => b.Id).ToHashSet();
        sw.Stop(); tKey += sw.ElapsedMilliseconds; keys++; keyTimes.Add(sw.ElapsedMilliseconds); maxKey = Math.Max(maxKey, (int)sw.ElapsedMilliseconds);
        if (prefix.Length == q.Length ? !typed.SetEquals(expected) : !typed.SetEquals(core.Search(prefix, null, 100000).Select(b => b.Id)))
        {
            typedDiff++;
            Console.WriteLine($"DIFF typed query#{qi} step={n}/{steps.Count} chars={prefix.Length}/{q.Length}");
            break;
        }
    }
    if ((qi + 1) % 100 == 0) Console.WriteLine($"PROGRESS {qi + 1}/{queries.Count}");
}
keyTimes.Sort();
Console.WriteLine($"RESULTS queries={queries.Count} same={same} diff={diff} typedDiff={typedDiff}");
Console.WriteLine($"TIMING avgOldMs={tOld / (double)queries.Count:F1} maxOldMs={maxOld} avgFreshMs={tNew / (double)queries.Count:F1} maxFreshMs={maxNew}");
Console.WriteLine($"TYPING keystrokes={keys} avgMs={tKey / (double)keys:F1} p50={keyTimes[keys / 2]} p95={keyTimes[keys * 95 / 100]} max={maxKey}");

// The search as it was before the word index: every row tokenized per query, then one
// LIKE per word (AND across tokens, OR across a token's alternatives).
static HashSet<int> OldSearch(string db, string query)
{
    var ids = new HashSet<int>();
    var tokens = SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
    if (tokens.Count == 0) return ids;
    var where = new StringBuilder(); var ps = new List<string>();
    foreach (var tok in tokens)
    {
        if (where.Length > 0) where.Append(" AND ");
        where.Append('(');
        for (int a = 0; a < tok.Alternatives.Length; a++)
        {
            if (a > 0) where.Append(" OR ");
            where.Append('(');
            var ws = tok.Alternatives[a];
            for (int w = 0; w < ws.Length; w++) { if (w > 0) where.Append(" AND "); where.Append("hay LIKE @w").Append(ps.Count); ps.Add(ws[w]); }
            where.Append(')');
        }
        where.Append(')');
    }
    using var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly");
    c.Open();
    c.CreateFunction<string?, string>("kh_catalog_norm", t => string.Join(" ", SeforimDbCatalogTextNormalizer.Tokenize(t ?? "")), isDeterministic: true);
    var cmd = c.CreateCommand();
    cmd.CommandText = "WITH src AS MATERIALIZED (SELECT id, kh_catalog_norm(coalesce(title,'') || ' ' || coalesce(author,'') || ' ' || coalesce(categories,'')) AS hay FROM hebrewBooks) SELECT id FROM src WHERE " + where;
    for (int i = 0; i < ps.Count; i++) cmd.Parameters.AddWithValue("@w" + i, "%" + ps[i] + "%");
    using var r = cmd.ExecuteReader();
    while (r.Read()) ids.Add(r.GetInt32(0));
    return ids;
}
