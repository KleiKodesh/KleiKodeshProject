// CI rig for links / commentary / footnotes of extra-library books (.github/workflows/library-links-check.yml).
//
// Args: <seforim.db> <extra library .db>
//
// 1. MAIN before: 50 sampled main-library lines that have links; for each, the commentary list of the
//    line and of a small range around it, the text of the panel's lines and the book's info, as the
//    service serializes them (MessagePack). No extra library is configured yet.
// 2. The community library is registered the way the settings page does it (AddAdditionalLibrary).
// 3. MAIN after: the same answers from a fresh reader; every byte must match step 1.
// 4. Title resolution of every distinct external_link target title; the query plans of the new queries.
// 5. ~20 sampled library lines of each connection type: the panel's groups, each external link
//    checked against the panel (target book, line index, line id = the line targetLineIndex of
//    that book in its own file), target text, timings.
// Lines to read in the log start with SCHEMA, PLAN, MAIN, TITLES, SAMPLE, LINK, TIMING, FLAGS, RESULT.
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using MessagePack;
using Microsoft.Data.Sqlite;

static class LibraryLinksCheck
{
    const long LibraryLineStart = 1L << 40;
    const int SmallIdBand = 50_000_000;

    static int failures;
    static void Fail(string what) { failures++; Console.WriteLine("RESULT FAIL " + what); }

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string db = Path.GetFullPath(args[0]), libraryPath = Path.GetFullPath(args[1]);

        var before = new SeforimDbQueries(db);
        if (before.GetAdditionalLibraries().Rows.Count > 0) { Fail("a library is configured before the run"); return 1; }

        // ── 1. Main library, no extra library configured ──
        var mainSamples = SampleMainLines(db, 50);
        Console.WriteLine($"MAIN sampled {mainSamples.Count} linked main-library lines");
        var answersBefore = MainAnswers(before, mainSamples, out int groupsBefore);
        IntLongEncodingCheck(before, mainSamples);

        // ── 2. Register the library ──
        PrintSchema(libraryPath);
        var added = before.AddAdditionalLibrary(libraryPath, "community");
        var row = added.Rows.FirstOrDefault();
        if (row == null || !string.IsNullOrEmpty(row.Problem)) { Fail("the library was not registered: " + row?.Problem); return 1; }
        int slot = row.Slot;
        Console.WriteLine($"SCHEMA library slot {slot}: {row.Label} = {row.Path}");

        // ── 3. Main library again, library configured ──
        var after = new SeforimDbQueries(db);
        var answersAfter = MainAnswers(after, mainSamples, out int groupsAfter);
        int same = answersBefore.Zip(answersAfter).Count(p => p.First == p.Second);
        Console.WriteLine($"MAIN {same}/{answersBefore.Count} answers byte-identical with and without the library ({groupsBefore} / {groupsAfter} groups)");
        string hashBefore = Hash(string.Join("\n", answersBefore)), hashAfter = Hash(string.Join("\n", answersAfter));
        Console.WriteLine($"MAIN sha256 without library {hashBefore[..16]}, with library {hashAfter[..16]}");
        if (same != answersBefore.Count) Fail("main-library answers differ once a library is configured");

        // ── 4. Titles, plans ──
        using var lib = new SqliteConnection("Data Source=" + libraryPath + ";Mode=ReadOnly");
        lib.Open();
        using var main = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly");
        main.Open();
        ResolveTitles(after, lib, slot);
        PrintPlans(lib);

        // ── 5. Samples per connection type ──
        foreach (string type in new[] { "FOOTNOTES", "SOURCE", "REFERENCE", "COMMENTARY" })
            CheckType(after, lib, main, slot, type, 20);

        Console.WriteLine(failures == 0 ? "RESULT OK" : $"RESULT {failures} FAILURE(S)");
        return failures == 0 ? 0 : 1;
    }

    // ── Main library ──

    /// <summary>Lines spread over the link table: half link sources, half link targets.</summary>
    static List<(long Line, int Book, int Index)> SampleMainLines(string db, int count)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly");
        c.Open();
        long maxRow = Scalar(c, "SELECT MAX(rowid) FROM link");
        var picked = new List<(long, int, int)>();
        var seen = new HashSet<long>();
        for (int i = 0; picked.Count < count && i < count * 4; i++)
        {
            long rowid = 1 + (long)((i + 0.5) * maxRow / (count * 4));
            using var cmd = c.CreateCommand();
            cmd.CommandText = (i % 2 == 0 ? "SELECT l.sourceLineId" : "SELECT l.targetLineId") +
                ", ln.bookId, ln.lineIndex FROM link l JOIN line ln ON ln.id = " + (i % 2 == 0 ? "l.sourceLineId" : "l.targetLineId") +
                " WHERE l.rowid >= @r ORDER BY l.rowid LIMIT 1";
            cmd.Parameters.AddWithValue("@r", rowid);
            using var r = cmd.ExecuteReader();
            if (r.Read() && seen.Add(r.GetInt64(0))) picked.Add((r.GetInt64(0), r.GetInt32(1), r.GetInt32(2)));
        }
        return picked;
    }

    /// <summary>Per line, the serialized answers the book view asks for, hashed.</summary>
    static List<string> MainAnswers(SeforimDbQueries q, List<(long Line, int Book, int Index)> samples, out int groups)
    {
        var answers = new List<string>();
        groups = 0;
        foreach (var (line, book, index) in samples)
        {
            var single = ListOf(q, new List<long> { line }, book, 0, 0);
            var range = ListOf(q, new List<long>(), book, Math.Max(0, index - 3), index + 4);
            var ids = single.Groups.SelectMany(g => g.LineIds).Distinct().Take(200).ToList();
            var contents = q.GetLineContentsAcrossLibraries(ids);
            var info = q.GetBookById(book);
            groups += single.Groups.Count;
            var bytes = new List<byte>();
            bytes.AddRange(MessagePackSerializer.Serialize(single));
            bytes.AddRange(MessagePackSerializer.Serialize(range));
            bytes.AddRange(MessagePackSerializer.Serialize(new LineContentsWire { Rows = contents }));
            bytes.AddRange(MessagePackSerializer.Serialize(info));
            answers.Add($"{line} {single.Groups.Count} {range.Groups.Count} {contents.Count} {Hash(bytes.ToArray())}");
        }
        return answers;
    }

    /// <summary>One group of a panel's list, read whole through the window API (the check needs every line).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FullGroup
    {
        public int BookId { get; set; }
        public string Type { get; set; } = "";
        public string[] ConnectionTypes { get; set; } = Array.Empty<string>();
        public string SectionLabel { get; set; } = "";
        public string? SubSectionLabel { get; set; }
        public string BookTitle { get; set; } = "";
        public string TocPath { get; set; } = "";
        public long[] LineIds { get; set; } = Array.Empty<long>();
        public int[] LineIndexes { get; set; } = Array.Empty<int>();
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class FullList { public List<FullGroup> Groups { get; set; } = new(); }

    /// <summary>A panel's whole list: GetCommentaryWindow (groups as metadata), then one
    /// GetCommentaryRows for every group's every row with details.</summary>
    static FullList ListOf(SeforimDbQueries q, List<long> lineIds, int book, int from, int to)
    {
        var window = q.GetCommentaryWindow(new CommentaryWindowRequest { LineIds = lineIds, BookId = book, FromIndex = from, ToIndex = to });
        var ranges = window.Groups.Select((g, i) => new CommentaryGroupRange
        {
            GroupIndex = i, BookId = g.BookId, Type = g.Type, Placeholder = g.Placeholder,
            FromPos = 0, ToPos = g.LineCount, WithDetails = true, BookTypes = g.ConnectionTypes.ToList(),
        }).ToList();
        var rows = q.GetCommentaryRows(new CommentaryRowsRequest { LineIds = lineIds, BookId = book, FromIndex = from, ToIndex = to, Ranges = ranges });
        var list = new FullList();
        for (int i = 0; i < window.Groups.Count; i++)
        {
            var head = window.Groups[i];
            var d = rows.Details.FirstOrDefault(x => x.GroupIndex == i);
            var mine = rows.Rows.Where(r => r.GroupIndex == i).OrderBy(r => r.Position).ToList();
            if (mine.Count != head.LineCount) Fail($"group {i} (book {head.BookId}) counted {head.LineCount} line(s), rows read {mine.Count}");
            list.Groups.Add(new FullGroup
            {
                BookId = head.BookId, Type = head.Type, ConnectionTypes = d?.ConnectionTypes ?? head.ConnectionTypes,
                SectionLabel = d?.SectionLabel ?? "", SubSectionLabel = d?.SubSectionLabel, BookTitle = d?.BookTitle ?? "", TocPath = d?.TocPath ?? "",
                LineIds = mine.Select(r => r.LineId).ToArray(), LineIndexes = mine.Select(r => r.LineIndex).ToArray(),
            });
        }
        return list;
    }

    /// <summary>CommentaryGroup line ids and LineContentRow.Id became long: MessagePack must write
    /// the main library's ids exactly as it wrote them as int.</summary>
    static void IntLongEncodingCheck(SeforimDbQueries q, List<(long Line, int Book, int Index)> samples)
    {
        int arrays = 0, equal = 0;
        foreach (var (line, book, _) in samples)
            foreach (var g in ListOf(q, new List<long> { line }, book, 0, 0).Groups)
            {
                arrays++;
                var asInt = MessagePackSerializer.Serialize(g.LineIds.Select(id => (int)id).ToArray());
                var asLong = MessagePackSerializer.Serialize(g.LineIds);
                if (asInt.AsSpan().SequenceEqual(asLong)) equal++;
            }
        Console.WriteLine($"MAIN int[] vs long[] encoding of the groups' line ids: {equal}/{arrays} identical");
        if (equal != arrays) Fail("long line ids encode differently from int");
    }

    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class LineContentsWire { public List<LineContentRow> Rows { get; set; } = new(); }

    // ── Titles ──

    static void ResolveTitles(SeforimDbQueries q, SqliteConnection lib, int slot)
    {
        var resolve = typeof(SeforimDbQueries).GetMethod("ResolveExternalTargetBook", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var titles = new List<(string Source, string Title, long Links)>();
        using (var cmd = lib.CreateCommand())
        {
            cmd.CommandText = "SELECT targetSource, targetTitle, COUNT(*) FROM external_link GROUP BY targetSource, targetTitle";
            using var r = cmd.ExecuteReader();
            while (r.Read()) titles.Add((r.IsDBNull(0) ? "" : r.GetString(0), r.GetString(1), r.GetInt64(2)));
        }
        var byMatch = new Dictionary<string, (int Titles, long Links)>();
        var unresolved = new List<(string, string, long)>();
        var sw = Stopwatch.StartNew();
        foreach (var (source, title, links) in titles)
        {
            object result = resolve.Invoke(q, new object[] { slot, source, title });
            int bookId = (int)result.GetType().GetField("Item1")!.GetValue(result)!;
            string match = result.GetType().GetField("Item2")!.GetValue(result)!.ToString()!;
            string key = (source == "official" ? "main/" : "library/") + match;
            byMatch[key] = byMatch.TryGetValue(key, out var t) ? (t.Titles + 1, t.Links + links) : (1, links);
            if (bookId == 0) unresolved.Add((source, title, links));
        }
        long all = titles.Sum(t => t.Links), lost = unresolved.Sum(u => u.Item3);
        int distinct = titles.Select(t => t.Title).Distinct().Count();
        Console.WriteLine($"TITLES {titles.Count} (source, title) pairs, {distinct} distinct titles, resolved in {sw.ElapsedMilliseconds} ms (first call reads the title indexes)");
        foreach (var (key, v) in byMatch.OrderBy(k => k.Key)) Console.WriteLine($"TITLES {key}: {v.Titles} titles, {v.Links:N0} links");
        Console.WriteLine($"TITLES resolved {titles.Count - unresolved.Count}/{titles.Count} pairs; usable links {all - lost:N0}/{all:N0} ({100.0 * (all - lost) / all:F2}%)");
        foreach (var (source, title, links) in unresolved.OrderByDescending(u => u.Item3).Take(40))
            Console.WriteLine($"TITLES unresolved [{source}] {title} ({links:N0} links)");
    }

    static void PrintPlans(SqliteConnection lib)
    {
        using (var cmd = lib.CreateCommand())
        {
            cmd.CommandText = "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='external_link'";
            using var r = cmd.ExecuteReader();
            while (r.Read()) Console.WriteLine($"PLAN index {r.GetString(0)}: {(r.IsDBNull(1) ? "" : r.GetString(1))}");
        }
        var strings = typeof(SeforimDbQueries).Assembly.GetType("KitveiHakodesh.Core.SeforimDb.SeforimDbSqlStrings", true)!;
        string Sql(string name, params object[] a)
        {
            var m = strings.GetMethod(name, BindingFlags.Static | BindingFlags.Public);
            if (m != null) return (string)m.Invoke(null, a)!;
            return (string)strings.GetField(name, BindingFlags.Static | BindingFlags.Public)!.GetValue(null)!;
        }
        foreach (var (name, sql) in new[]
        {
            ("ExternalLinkGroupCounts(3)", Sql("ExternalLinkGroupCounts", 3)),
            ("ExternalLinkGroupCounts(range)", Sql("ExternalLinkGroupCounts", 0)),
            ("ExternalLinkGroupWindow(3, 1)", Sql("ExternalLinkGroupWindow", 3, 1)),
            ("ExternalLinkTypesOfBook", Sql("ExternalLinkTypesOfBook")),
        })
        {
            using var cmd = lib.CreateCommand();
            cmd.CommandText = "EXPLAIN QUERY PLAN " + sql;
            foreach (string p in new[] { "@bookId", "@from", "@to", "@p0", "@p1", "@p2", "@ks0", "@kt0", "@kc0", "@limit", "@offset" })
                if (sql.Contains(p)) cmd.Parameters.AddWithValue(p, 1);
            using var r = cmd.ExecuteReader();
            var steps = new List<string>();
            while (r.Read()) steps.Add(r.GetString(3));
            string plan = string.Join(" | ", steps);
            Console.WriteLine($"PLAN {name}: {plan}");
            if (!plan.Contains("idx_external_link_source")) Fail($"{name} does not use idx_external_link_source");
        }
    }

    // ── Library samples ──

    static void CheckType(SeforimDbQueries q, SqliteConnection lib, SqliteConnection main, int slot, string type, int count)
    {
        // Source lines spread evenly over this type's rows (each type sits in clusters of the table).
        var sources = new List<(int Book, int Index)>();
        var seen = new HashSet<(int, int)>();
        using (var cmd = lib.CreateCommand())
        {
            cmd.CommandText = @"SELECT sourceBookId, sourceLineIndex FROM (
                  SELECT sourceBookId, sourceLineIndex, ROW_NUMBER() OVER (ORDER BY rowid) AS rn, COUNT(*) OVER () AS n
                  FROM external_link WHERE connectionType = @t)
                WHERE (rn - 1) % MAX(1, n / @k) = 0 ORDER BY rn";
            cmd.Parameters.AddWithValue("@t", type);
            cmd.Parameters.AddWithValue("@k", count * 3);
            using var r = cmd.ExecuteReader();
            while (r.Read() && sources.Count < count)
                if (seen.Add((r.GetInt32(0), r.GetInt32(1)))) sources.Add((r.GetInt32(0), r.GetInt32(1)));
        }

        int samplesOk = 0, linksAll = 0, linksResolved = 0, linksVerified = 0;
        var listTimes = new List<double>(); var rangeTimes = new List<double>(); var textTimes = new List<double>(); var infoTimes = new List<double>();
        foreach (var (localBook, index) in sources)
        {
            int globalBook = slot * SmallIdBand + localBook;
            long localLine = Scalar(lib, $"SELECT id FROM line WHERE bookId = {localBook} AND lineIndex = {index}");
            long globalLine = ((long)slot << 40) + localLine;

            var sw = Stopwatch.StartNew();
            var info = q.GetBookById(globalBook);
            infoTimes.Add(sw.Elapsed.TotalMilliseconds);
            sw.Restart();
            var list = ListOf(q, new List<long> { globalLine }, globalBook, 0, 0);
            listTimes.Add(sw.Elapsed.TotalMilliseconds);
            sw.Restart();
            var range = ListOf(q, new List<long>(), globalBook, Math.Max(0, index - 5), index + 6);
            rangeTimes.Add(sw.Elapsed.TotalMilliseconds);
            var ids = list.Groups.SelectMany(g => g.LineIds).Distinct().ToList();
            sw.Restart();
            var texts = q.GetLineContentsAcrossLibraries(ids).ToDictionary(r => r.Id, r => r.Content);
            textTimes.Add(sw.Elapsed.TotalMilliseconds);

            string flags = info == null ? "no book" :
                $"src={info.HasSourceConnection} ref={info.HasReferenceConnection} com={info.HasCommentaryConnection}";
            Console.WriteLine($"SAMPLE {type} book {localBook} \"{info?.Title}\" line {index}: {list.Groups.Count} group(s), range ±5: {range.Groups.Count} group(s); flags {flags}");
            bool flagOk = info != null && (type == "SOURCE" ? info.HasSourceConnection == 1
                : type == "REFERENCE" ? info.HasReferenceConnection == 1 : info.HasCommentaryConnection == 1);
            if (!flagOk) Fail($"{type} book {localBook}: the book's has-links flag is not set");
            foreach (var g in list.Groups)
                Console.WriteLine($"SAMPLE   group [{string.Join(",", g.ConnectionTypes)}] {g.SectionLabel}{(g.SubSectionLabel != null ? " / " + g.SubSectionLabel : "")}: {g.BookTitle} (book {g.BookId}) {g.LineIds.Length} line(s), path \"{g.TocPath}\"");

            bool sampleOk = true;
            foreach (var link in LinksOf(lib, localBook, index))
            {
                linksAll++;
                bool official = link.Source == "official";
                var (globalTarget, match) = Resolve(q, slot, link.Source, link.Title);
                if (globalTarget == 0)
                {
                    Console.WriteLine($"LINK {link.Type} -> [{link.Source}] \"{link.Title}\" #{link.TargetIndex}: title not resolved");
                    continue;
                }
                linksResolved++;
                int target = official ? globalTarget : globalTarget - slot * SmallIdBand;
                // An exact title must be the book a plain lookup finds (lowest id of that title).
                if (match == "Exact" && FindBook(official ? main : lib, link.Title) != target)
                    Fail($"\"{link.Title}\": Core resolved book {target}, a raw exact lookup finds {FindBook(official ? main : lib, link.Title)}");
                long rawLocal = Scalar(official ? main : lib, $"SELECT id FROM line WHERE bookId = {target} AND lineIndex = {link.TargetIndex}");
                long expectedId = rawLocal <= 0 ? -1 : official ? rawLocal : ((long)slot << 40) + rawLocal;
                var group = list.Groups.FirstOrDefault(g => g.BookId == globalTarget && Array.IndexOf(g.LineIds, expectedId) >= 0);
                int at = group == null ? -1 : Array.IndexOf(group.LineIds, expectedId);
                bool ok = group != null && group.LineIndexes[at] == link.TargetIndex && expectedId > 0;
                string text = texts.TryGetValue(expectedId, out var t) ? Plain(t) : "(no text)";
                if (text.Length > 60) text = text[..60];
                Console.WriteLine($"LINK {link.Type} -> [{link.Source}] \"{link.Title}\" ({match}, book {globalTarget}) #{link.TargetIndex} ref \"{link.Ref}\": " +
                                  $"{(ok ? "OK" : "MISSING")} line {expectedId} | {text}");
                if (ok) linksVerified++;
                else sampleOk = false;
            }
            if (sampleOk) samplesOk++;
        }
        Console.WriteLine($"TIMING {type}: book info median {Median(infoTimes):F1} ms, list median {Median(listTimes):F1} ms (max {listTimes.DefaultIfEmpty().Max():F1}), range ±5 median {Median(rangeTimes):F1} ms, texts median {Median(textTimes):F1} ms");
        Console.WriteLine($"RESULT {type}: {sources.Count} lines, {samplesOk} fully shown; links {linksAll}, title found {linksResolved}, shown at the right line {linksVerified}");
        if (sources.Count == 0) Fail($"{type}: no sample lines");
        if (linksVerified != linksResolved) Fail($"{type}: {linksResolved - linksVerified} resolvable link(s) not shown at their line");
    }

    static (int BookId, string Match) Resolve(SeforimDbQueries q, int slot, string source, string title)
    {
        var resolve = typeof(SeforimDbQueries).GetMethod("ResolveExternalTargetBook", BindingFlags.Instance | BindingFlags.NonPublic)!;
        object result = resolve.Invoke(q, new object[] { slot, source, title });
        return ((int)result.GetType().GetField("Item1")!.GetValue(result)!, result.GetType().GetField("Item2")!.GetValue(result)!.ToString()!);
    }

    static List<(string Source, string Title, int TargetIndex, string Type, string Ref)> LinksOf(SqliteConnection lib, int book, int index)
    {
        var rows = new List<(string, string, int, string, string)>();
        using var cmd = lib.CreateCommand();
        cmd.CommandText = "SELECT targetSource, targetTitle, targetLineIndex, connectionType, targetRef FROM external_link WHERE sourceBookId = @b AND sourceLineIndex = @i";
        cmd.Parameters.AddWithValue("@b", book);
        cmd.Parameters.AddWithValue("@i", index);
        using var r = cmd.ExecuteReader();
        while (r.Read())
            rows.Add((r.IsDBNull(0) ? "" : r.GetString(0), r.GetString(1), r.GetInt32(2), r.IsDBNull(3) ? "" : r.GetString(3), r.IsDBNull(4) ? "" : r.GetString(4)));
        return rows;
    }

    /// <summary>The raw exact-title lookup (lowest id), independent of Core: the panel must agree with it
    /// for every link it can resolve this way.</summary>
    static int FindBook(SqliteConnection c, string title)
    {
        using var cmd = c.CreateCommand();
        cmd.CommandText = "SELECT MIN(id) FROM book WHERE trim(title) = trim(@t)";
        cmd.Parameters.AddWithValue("@t", title);
        var v = cmd.ExecuteScalar();
        return v is long l ? (int)l : 0;
    }

    static long Scalar(SqliteConnection c, string sql)
    {
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        var v = cmd.ExecuteScalar();
        return v is long l ? l : -1;
    }

    static double Median(List<double> v)
    {
        if (v.Count == 0) return 0;
        var s = v.OrderBy(x => x).ToList();
        return s[s.Count / 2];
    }

    static string Plain(string html) =>
        System.Text.RegularExpressions.Regex.Replace(html, "<[^>]*>", "").Replace('\n', ' ').Trim();

    static string Hash(string s) => Hash(Encoding.UTF8.GetBytes(s));
    static string Hash(byte[] b) => Convert.ToHexString(SHA256.HashData(b));

    static void PrintSchema(string path)
    {
        using var c = new SqliteConnection("Data Source=" + path + ";Mode=ReadOnly");
        c.Open();
        foreach (string sql in new[]
        {
            "SELECT COUNT(*) FROM book", "SELECT COUNT(*) FROM external_link",
            "SELECT COUNT(DISTINCT sourceBookId) FROM external_link", "SELECT COUNT(DISTINCT targetTitle) FROM external_link",
        })
        {
            using var cmd = c.CreateCommand();
            cmd.CommandText = sql;
            Console.WriteLine($"SCHEMA library {sql}: {cmd.ExecuteScalar()}");
        }
        using var t = c.CreateCommand();
        t.CommandText = "SELECT connectionType, targetSource, COUNT(*) FROM external_link GROUP BY 1, 2 ORDER BY 1, 2";
        using var r = t.ExecuteReader();
        while (r.Read()) Console.WriteLine($"SCHEMA library links {r.GetValue(0)} / {r.GetValue(1)}: {r.GetInt64(2):N0}");
    }
}
