using System.Diagnostics;
using global::KitveiHakodesh.Core.LocalFiles;
using ChangeReason = global::KitveiHakodesh.Core.LocalFiles.LocalFileIndexUsnJournal.ChangeReason;
using ChangeRecord = global::KitveiHakodesh.Core.LocalFiles.LocalFileIndexUsnJournal.ChangeRecord;
using Batch = global::KitveiHakodesh.Core.LocalFiles.LocalFileIndexJournalBatch;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --file-index-batch-selftest: what a batch of journal records changes in the file index (LocalFileIndexJournalBatch), on a drive and a
/// journal made up in memory: random creations, renames, moves, replacements and deletions, the records cut into batches anywhere, the
/// drive also changing while a batch is worked out. The index must equal a fresh listing, and the lookups must not grow with the drive.
/// Needs no Windows call.
/// </summary>
internal static class FileIndexJournalBatchCheck
{
    private const uint Create = 0x100, Delete = 0x200, Old = 0x1000, New = 0x2000, Close = 0x80000000;
    private const ulong Root = 0x0005000000000005;
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        if (!ok) _failures++;
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
    }

    private sealed class Node { public ulong Frn; public string Name = ""; public Node? Parent; public bool IsDirectory; public readonly Dictionary<string, Node> Children = new(StringComparer.OrdinalIgnoreCase); }

    /// <summary>A drive with its journal and the index that follows it.</summary>
    private sealed class Drive(int seed) : Batch.ISource
    {
        public readonly Random Random = new(seed);
        public readonly Node Top = new() { Frn = Root, IsDirectory = true };
        private readonly Dictionary<ulong, Node> _nodes = new();
        private readonly List<ChangeRecord> _journal = new();
        private readonly Stack<(uint Record, uint Sequence)> _freed = new();
        private uint _nextRecord = 100;
        private int _taken;
        /// <summary>What the index's writer holds, and what a search finds: the last commit.</summary>
        public readonly SortedSet<string> Index = new(StringComparer.Ordinal), View = new(StringComparer.Ordinal);
        public int Lookups, IndexReads, Listed, WorkedAgain;
        /// <summary>How often the drive changes under a lookup, and whether its folders can be listed.</summary>
        public double Changing;
        public bool Listable = true;
        /// <summary>The folders that the index holds; null: the whole drive.</summary>
        public string[]? Scope;

        private bool IsIndexed(string path)
        {
            if (Scope is null) return true;
            foreach (string folder in Scope)
                if (path.StartsWith(folder + "\\", StringComparison.Ordinal) && !path[(folder.Length + 1)..].Split('\\')[..^1].Any(LocalFileIndexMftCrawler.IsSkippedDirectoryName)) return true;
            return false;
        }

        // ── the drive ──

        private void Write(Node node, uint reason, string? name = null, Node? parent = null)
        {
            name ??= node.Name;
            // what LocalFileIndexUsnJournal.ReadChanges keeps
            if (!node.IsDirectory && !LocalFileIndexMftCrawler.IsAllowedExtension(name)) return;
            _journal.Add(new ChangeRecord
            {
                Frn = node.Frn, ParentFrn = (parent ?? node.Parent!).Frn, Name = name, IsDirectory = node.IsDirectory, JustCreated = reason == Create,
                Reason = (reason & Delete) != 0 ? ChangeReason.Deleted : (reason & Old) != 0 ? ChangeReason.RenamedOldName : (reason & New) != 0 ? ChangeReason.RenamedNewName : ChangeReason.Created,
            });
        }

        public Node Add(Node parent, string name, bool isDirectory)
        {
            // a freed record is used again under the next sequence, as NTFS does
            var (record, sequence) = _freed.Count > 0 && Random.Next(3) > 0 ? _freed.Pop() : (_nextRecord++, 1u);
            var node = new Node { Frn = (ulong)sequence << 48 | record, Name = name, Parent = parent, IsDirectory = isDirectory };
            parent.Children.Add(name, node);
            _nodes.Add(node.Frn, node);
            _byRecord.Add(record, node);
            Write(node, Create);
            if (Random.Next(3) > 0) Write(node, Create | Close);
            return node;
        }

        public void Remove(Node node)
        {
            foreach (Node child in node.Children.Values.ToList()) Remove(child);
            node.Parent!.Children.Remove(node.Name);
            _nodes.Remove(node.Frn);
            _byRecord.Remove((uint)node.Frn);
            _freed.Push(((uint)node.Frn, (uint)(node.Frn >> 48) + 1));
            Write(node, Delete | Close);
        }

        public bool Move(Node node, Node to, string name)
        {
            for (Node? above = to; above is not null; above = above.Parent) if (above == node) return false;
            if (to.Children.TryGetValue(name, out Node? there) && there != node)
            {
                if (there.IsDirectory || node.IsDirectory) return false;
                Remove(there);
            }
            Write(node, Old);
            node.Parent!.Children.Remove(node.Name);
            (node.Parent, node.Name) = (to, name);
            to.Children.Add(name, node);
            Write(node, New);
            if (Random.Next(3) > 0) Write(node, New | Close);
            return true;
        }

        /// <summary>One more name of a file (a hard link), or one name less. The record tells the name, not which of the two.</summary>
        public void Link(Node file, Node folder, string name) { folder.Children.Add(name, new Node { Frn = file.Frn, Name = name, Parent = folder }); LinkRecord(file.Frn, folder, name); }
        public void Unlink(Node file, Node folder, string name) { folder.Children.Remove(name); LinkRecord(file.Frn, folder, name); }
        private void LinkRecord(ulong frn, Node folder, string name)
            => _journal.Add(new ChangeRecord { Frn = frn, ParentFrn = folder.Frn, Name = name, Reason = ChangeReason.Created, LinkChanged = true });

        /// <summary>NTFS's own folder for what is deleted while it is open: $Extend\$Deleted. No lookup finds $Extend.</summary>
        public Node DeletedWhileOpen()
        {
            var extend = new Node { Frn = 11, Name = "$Extend", Parent = Top, IsDirectory = true };
            return Add(extend, "$Deleted", true);
        }

        private static readonly string[] FolderNames = { "a", "b", "C", "Temp", "$Recycle.Bin", "ab", "a b" };
        private static readonly string[] FileNames = { "a.txt", "B.docx", "c.pdf", "d.tmp", "a", "e.TXT" };

        /// <summary>Folders and files picked anywhere on the drive; a way down is as likely as a leaf.</summary>
        private Node Any(bool folder)
        {
            for (Node at = Top; ;)
            {
                var below = at.Children.Values.Where(child => child.IsDirectory).ToList();
                if (below.Count > 0 && Random.Next(4) > 0) { at = below[Random.Next(below.Count)]; continue; }
                if (folder) return at;
                var files = at.Children.Values.Where(child => !child.IsDirectory).ToList();
                return files.Count > 0 ? files[Random.Next(files.Count)] : at;
            }
        }

        public void Change()
        {
            int what = Random.Next(12);
            Node folder = Any(true);
            string folderName = FolderNames[Random.Next(FolderNames.Length)], fileName = FileNames[Random.Next(FileNames.Length)];
            if (what < 3) { if (!folder.Children.ContainsKey(fileName)) Add(folder, fileName, false); }
            else if (what < 5) { if (!folder.Children.ContainsKey(folderName)) Add(folder, folderName, true); }
            else if (what == 5) { if (Any(false) is { IsDirectory: false } file) Remove(file); }
            else if (what == 6) { Node gone = Any(true); if (gone != Top && Random.Next(3) == 0) Remove(gone); }
            else if (what < 9) { if (Any(false) is { IsDirectory: false } file) Move(file, folder, fileName); }
            else if (Any(true) is { Parent: not null } moved) Move(moved, Random.Next(2) == 0 ? moved.Parent : folder, folderName);
        }

        public SortedSet<string> Listing()
        {
            var paths = new SortedSet<string>(StringComparer.Ordinal);
            void Found(string path) { if (IsIndexed(path)) paths.Add(path); }
            void Walk(Node folder, string path)
            {
                foreach (Node child in folder.Children.Values)
                    if (!child.IsDirectory) { if (LocalFileIndexMftCrawler.IsAllowedExtension(child.Name)) Found(path + "\\" + child.Name.ToLowerInvariant()); }
                    else if (Scope is not null || !LocalFileIndexMftCrawler.IsSkippedDirectoryName(child.Name)) Walk(child, path + "\\" + child.Name.ToLowerInvariant());
            }
            Walk(Top, "c:");
            return paths;
        }

        // ── the index ──

        /// <summary>The next records (at most <paramref name="most"/>) worked out and written; the plan, or null when there are none.</summary>
        public Batch.Plan? Follow(int most, bool stopped = false)
        {
            int count = Math.Min(most, _journal.Count - _taken);
            if (count == 0) return null;
            int from = _taken;
            _taken += count;
            Batch.Plan plan = Batch.Work("c:", _journal.GetRange(from, count), _exact, this, Scope);
            if (plan.Rounds > 1) WorkedAgain++;
            Note(from, plan);
            if (stopped)
            {
                // stopped somewhere in the write, or before the position was saved
                Write(plan, Random.Next(plan.GoneFolders.Count + plan.GoneFiles.Count + plan.Files.Count + 1));
                int how = Random.Next(3);
                if (how == 0) Commit();                                          // the program closed: what was written is committed
                else if (how == 1) { Index.Clear(); Index.UnionWith(View); }     // it was killed: that is lost
                // else the commit failed: the writer still holds it, and no search sees it
                // the drive goes on, and then the same records again
                for (int i = Random.Next(4); i > 0; i--) Change();
                _taken = from;
                _exact = false;
                return Follow(count + Random.Next(4));
            }
            Write(plan, int.MaxValue);
            if (!plan.IsEmpty || !_exact) Commit();
            _exact = Scope is null;
            return plan;
        }

        /// <summary>Works all that is there out, and writes nothing.</summary>
        public Batch.Plan Work() => Batch.Work("c:", _journal.GetRange(_taken, _journal.Count - _taken), _exact, this, Scope);

        private void Commit() { View.Clear(); View.UnionWith(Index); }

        private void Write(Batch.Plan plan, int writes)
        {
            foreach (string folder in plan.GoneFolders) if (writes-- > 0) foreach (string path in Under(Index, folder).ToList()) Index.Remove(path);
            foreach (string path in plan.GoneFiles) if (writes-- > 0) Index.Remove(path);
            foreach (string path in plan.Files) if (writes-- > 0) Index.Add(path);
        }

        /// <summary>The last batches in words, for a round that goes wrong.</summary>
        public IEnumerable<string> LastBatches => _notes;
        private readonly Queue<string> _notes = new();

        private void Note(int from, Batch.Plan plan)
        {
            var records = _journal.GetRange(from, _taken - from);
            string text = string.Concat(records.Select(r => $"      {r.Frn:X} in {r.ParentFrn:X} {r.Name} {r.Reason}{(r.IsDirectory ? " folder" : "")}{(r.JustCreated ? " new" : "")}\n"));
            _notes.Enqueue($"    batch\n{text}      -> gone folders [{string.Join("|", plan.GoneFolders)}] gone files [{string.Join("|", plan.GoneFiles)}] files [{string.Join("|", plan.Files)}]");
            if (_notes.Count > 6) _notes.Dequeue();
        }

        public void ToEnd() => _taken = _journal.Count;
        public int Waiting => _journal.Count - _taken;
        public bool Behind => _taken < _journal.Count;
        public void Start() { _taken = _journal.Count; Crawl(); _exact = Scope is null; }

        /// <summary>A full crawl whose position was taken before it: record after record of the table, the drive changing meanwhile, then
        /// the paths out of what was read. The index has changes that the next batch tells of again, and paths that never were.</summary>
        public void CrawlAhead()
        {
            var read = new Dictionary<ulong, LocalFileIndexMftCrawler.MftSnapshotEntry>();
            for (uint record = 0; record < _nextRecord; record++)
            {
                if (Random.Next(6) == 0) Change();
                if (!_byRecord.TryGetValue(record, out Node? node)) continue;
                read[node.Frn] = new() { Frn = node.Frn, ParentFrn = node.Parent!.Frn, Name = node.Name, IsDirectory = node.IsDirectory };
            }
            Index.Clear();
            foreach (var entry in read.Values)
                if (!entry.IsDirectory && LocalFileIndexMftCrawler.IsAllowedExtension(entry.Name)
                    && (Scope is null ? LocalFileIndexMftCrawler.ResolvePath(entry.Name, entry.ParentFrn, read, "c:") : PathIn(entry)) is { } path && IsIndexed(path.ToLowerInvariant())) Index.Add(path.ToLowerInvariant());

            string? PathIn(LocalFileIndexMftCrawler.MftSnapshotEntry entry)   // whatever the folders are called
            {
                string path = entry.Name;
                for (int i = 0; entry.ParentFrn != Root; i++)
                {
                    if (i > 1000 || !read.TryGetValue(entry.ParentFrn, out entry)) return null;
                    path = entry.Name + "\\" + path;
                }
                return @"c:\" + path;
            }
            NeverWere += Index.Except(Listing()).Count();
            Commit();
            _exact = false;
        }
        private readonly Dictionary<uint, Node> _byRecord = new();
        public int NeverWere, NotAsked;

        /// <summary>The crawl gave these paths too, made of names that were not there together.</summary>
        public void CrawlAheadWith(params string[] paths) { Crawl(); Index.UnionWith(paths); Commit(); _exact = false; }
        private void Crawl() { Index.Clear(); Index.UnionWith(Listing()); Commit(); }
        private bool _exact;

        private IEnumerable<string> Under(SortedSet<string> of, string folder) => of.GetViewBetween(folder + "\\", folder + "\\\uffff");

        private void Meanwhile() { if (Changing > 0) while (Random.NextDouble() < Changing) Change(); }

        Batch.Entry? Batch.ISource.Now(ulong frn)
        {
            Meanwhile();
            Lookups++;
            return _nodes.TryGetValue(frn, out Node? node) ? new Batch.Entry(node.Name, node.Parent!.Frn) : null;
        }

        IReadOnlyList<Batch.Child>? Batch.ISource.ChildrenNow(ulong folder)
        {
            Meanwhile();
            Listed++;
            if (!AskedOnline.Contains(folder)) NotAsked++;
            return Listable && _nodes.TryGetValue(folder, out Node? node) ? node.Children.Values.Select(c => new Batch.Child(c.Frn, c.Name, c.IsDirectory)).ToList() : null;
        }

        IReadOnlyList<ChangeRecord> Batch.ISource.ReadOn() => _journal.GetRange(_taken, _journal.Count - _taken);
        public readonly HashSet<ulong> Online = new(), AskedOnline = new();
        bool Batch.ISource.IsOnlineOnly(ulong folder) { AskedOnline.Add(folder); return Online.Contains(folder); }
        bool Batch.ISource.AnyIndexed(string folder) { IndexReads++; return Under(View, folder).Any(); }
        IEnumerable<string> Batch.ISource.Indexed(string folder) { foreach (string path in Under(View, folder)) { IndexReads++; yield return path; } }
    }

    public static int Run()
    {
        _failures = 0;
        var watch = Stopwatch.StartNew();
        RandomRounds("the drive still while a batch is worked out", 0);
        RandomRounds("the drive changing under the lookups", 0.03);
        // of one volume the folders that the user chose, one of them in a folder that is not indexed otherwise
        RandomRounds("an index of three folders", 0, new[] { @"c:\a", @"c:\temp\b", @"c:\b\a b" });
        RandomRounds("an index of three folders, the drive changing", 0.03, new[] { @"c:\a", @"c:\temp\b", @"c:\b\a b" });
        RandomRounds("an index of a whole volume by its root folder", 0.03, new[] { "c:" });
        Cases();
        Sizes();
        Console.WriteLine($"  {watch.Elapsed.TotalSeconds:0.0} s");
        Console.WriteLine(_failures == 0 ? "file-index batch selftest: PASS" : $"file-index batch selftest: {_failures} FAILED");
        return _failures;
    }

    private static void RandomRounds(string what, double changing, string[]? scope = null)
    {
        const int Drives = 6000;
        int batches = 0, compared = 0, again = 0, moved = 0, listed = 0, other = 0;
        for (int seed = 0; seed < Drives; seed++)
        {
            var drive = new Drive(seed) { Scope = scope };
            for (int i = 0; i < 40; i++) drive.Change();
            drive.Start();
            string? wrong = null;
            try
            {
                for (int round = 0; round < 12 && wrong is null; round++)
                {
                    int changes = drive.Random.Next(1, 12);
                    for (int i = 0; i < changes; i++) drive.Change();
                    drive.Changing = changing;
                    // some rounds leave records behind, cut anywhere: between the two of a rename too
                    int cuts = drive.Random.Next(1, 4);
                    for (int i = 0; i < cuts; i++) if (drive.Follow(drive.Random.Next(1, 30), stopped: drive.Random.Next(4) == 0) is { } plan) { batches++; if (plan.GoneFolders.Count > 0) moved++; }
                    drive.Changing = 0;
                    // the position of a crawl is the journal's end: the crawl is ahead by what changes until it has read
                    if (drive.Random.Next(8) == 0) { drive.ToEnd(); drive.CrawlAhead(); for (int i = drive.Random.Next(3); i > 0; i--) drive.Change(); drive.Follow(int.MaxValue); }
                    if (drive.Random.Next(3) == 0) continue;
                    while (drive.Behind) { drive.Follow(drive.Random.Next(1, 30)); batches++; }
                    var fresh = drive.Listing();
                    compared++;
                    if (!fresh.SetEquals(drive.View))
                        wrong = $"round {round}: missing {string.Join(" ", fresh.Except(drive.View).Take(5))}; too many {string.Join(" ", drive.View.Except(fresh).Take(5))}";
                }
            }
            catch (Exception exception) { wrong = exception.ToString(); }
            again += drive.WorkedAgain;
            listed += drive.Listed;
            other += drive.NeverWere;
            if (wrong is null) continue;
            Check(false, $"{what}: drive {seed}, {wrong}");
            foreach (string batch in drive.LastBatches) Console.WriteLine(batch);
            return;
        }
        Check(moved > 1000 && listed > 1000 && again > 1000, $"{what}: the rounds hold what they are for: {moved:N0} batches moved folders, {listed:N0} folders listed, {again:N0} batches worked out again, {other:N0} paths of crawls not (any more) there");
        Check(true, $"{what}: {Drives:N0} drives, {batches:N0} batches, the index equal to a fresh listing {compared:N0} times");
    }

    private static void Cases()
    {
        // each on a drive with two folders of files
        static (Drive, Node One, Node Two) Start()
        {
            var drive = new Drive(1);
            Node one = drive.Add(drive.Top, "one", true), two = drive.Add(drive.Top, "two", true);
            for (int i = 0; i < 5; i++) { drive.Add(one, $"file {i}.txt", false); drive.Add(two, $"other {i}.txt", false); }
            drive.Start();
            return (drive, one, two);
        }
        static bool Right(Drive drive) => drive.Listing().SetEquals(drive.View);

        var (d, a, b) = Start();
        d.Move(a, d.Top, "x"); d.Move(b, d.Top, "one"); d.Move(a, d.Top, "two");
        d.Follow(1000);
        Check(Right(d), "two folders that change names");

        (d, a, b) = Start();
        d.Move(a, b, "in"); d.Move(b, d.Top, "three"); d.Remove(a.Children["file 3.txt"]); d.Move(a.Children["file 4.txt"], d.Top, "top.txt");
        d.Follow(1000);
        Check(Right(d), "a folder moved into one that is renamed, a file of it deleted, another moved out");

        // the crawl read "in" while it was in "one", then "one" by its new name: a path that never was
        (d, a, b) = Start();
        d.Move(b, a, "in"); d.ToEnd();
        d.Move(b, d.Top, "out"); d.Move(a, d.Top, "one new");
        d.CrawlAheadWith(@"c:\one new\in\other 1.txt");
        d.Follow(1000);
        Check(Right(d), "a crawl's path of a folder's old place under a new name goes with the batch after it");

        (d, a, _) = Start();
        Node bin = d.Add(d.Top, "$Recycle.Bin", true);
        d.Move(a, bin, "$R1");
        d.Follow(1000);
        Check(Right(d) && d.Index.Count == 5, "a folder to the Recycle Bin: its files leave");
        d.Move(a, d.Top, "back");
        d.Follow(1000);
        Check(Right(d) && d.Index.Count == 10, "and back out of it: listed from the disk");

        (d, a, _) = Start();
        bin = d.Add(d.Top, "$Recycle.Bin", true);
        d.Move(a, bin, "$R1"); d.Follow(1000);
        d.Move(a, d.Top, "back"); d.Listable = false;
        Batch.Plan plan = d.Follow(1000)!;
        Check(plan.NotListed.SequenceEqual(new[] { @"c:\back" }), "a folder that cannot be listed is named");

        (d, a, b) = Start();
        Node deleted = d.DeletedWhileOpen();
        d.Start();
        d.Move(a, deleted, "0001000000000100AB"); d.Move(b.Children["other 1.txt"], deleted, "0001000000000101AB.txt"); d.Remove(a.Children["file 2.txt"]);
        d.Follow(1000);
        Check(Right(d) && d.View.Count == 4, "a folder and a file deleted while open, to NTFS's own $Extend\\$Deleted: they leave");
        d.Remove(a);
        Check(d.Follow(1000)!.IsEmpty && Right(d), "and gone from there when they are closed: nothing written");

        // the batch ends with "two" in "one"; the drive is further, "one" is in "two"
        (d, a, b) = Start();
        d.Move(b, a, "two"); d.Start(); d.CrawlAheadWith();
        d.Move(a, d.Top, "one new");
        int records = d.Waiting;
        d.Move(b, d.Top, "two"); d.Move(a, b, "one");
        d.Follow(records);
        bool atItsEnd = d.View.SetEquals(Enumerable.Range(0, 5).SelectMany(i => new[] { $@"c:\one new\file {i}.txt", $@"c:\one new\two\other {i}.txt" }));
        d.Follow(1000);
        Check(atItsEnd && Right(d), "two folders that are in one another by now: the batch as it was at its end, and then the next");

        foreach (bool sure in new[] { true, false })
        {
            (d, a, b) = Start();
            if (!sure) d.CrawlAheadWith();
            Node file = a.Children["file 1.txt"];
            d.Link(file, b, "second.txt");
            d.Follow(1000);
            bool added = Right(d) && d.View.Count == 11;
            if (!sure) d.CrawlAheadWith();
            d.Unlink(file, b, "second.txt"); d.Link(file, a, "third.txt"); d.Move(a, d.Top, "one new");
            d.Follow(1000);
            Check(added && Right(d) && d.View.Count == 11, $"a second name of a file comes and goes{(sure ? "" : ", an index that may be further")}");
        }

        foreach (bool sure in new[] { true, false })
        {
            // the file gets its second name in the batch, and the folder of that name another name after it
            (d, a, b) = Start();
            if (!sure) d.CrawlAheadWith();
            d.Link(a.Children["file 1.txt"], b, "second.txt");
            int linked = d.Waiting;
            d.Move(b, d.Top, "two new");
            d.Follow(linked);
            d.Follow(1000);
            Check(Right(d) && d.View.Contains(@"c:\two new\second.txt"), $"a second name in a folder renamed since{(sure ? "" : ", an index that may be further")}");
        }

        foreach (bool itself in new[] { true, false })
        {
            // the folder that moves is only online, or one in it
            (d, a, b) = Start();
            if (!itself) { d.Move(b, a, "in"); d.Start(); }
            d.CrawlAheadWith();
            d.Online.Add(itself ? a.Frn : b.Frn); d.Listed = d.NotAsked = 0;
            d.Move(a, d.Top, "moved");
            plan = d.Follow(1000)!;
            Check(plan.OnlineOnly.SequenceEqual(new[] { itself ? @"c:\moved" : @"c:\moved\in" }) && d.NotAsked == 0 && d.Listed == (itself ? 0 : 1),
                $"{(itself ? "a moved folder" : "a folder in a moved one")} that is only online: not listed, and its files that the index had are told of");
            d.CrawlAheadWith();
            foreach (string path in d.View.Where(path => path.StartsWith(@"c:\moved") && (itself || path.StartsWith(@"c:\moved\in"))).ToList()) { d.Index.Remove(path); d.View.Remove(path); }
            d.Move(a, d.Top, "again");
            Check(d.Follow(1000)!.OnlineOnly.Count == 0, "    and when the index had none of it, not");
        }

        (d, a, _) = Start();
        for (int i = 0; i < 50; i++) d.Remove(d.Add(d.Add(d.Top, "short", true), "x.txt", false).Parent!);
        d.Lookups = d.IndexReads = 0;
        Check(d.Follow(1000)!.IsEmpty && d.Lookups == 0 && d.IndexReads == 0, $"folders and files made and deleted in one batch: nothing looked up, nothing written ({d.Lookups}, {d.IndexReads})");

        (d, a, _) = Start();
        Node temp = d.Add(d.Add(d.Top, "Temp", true), "deep", true), below = temp;
        for (int i = 0; i < 10; i++) below = d.Add(below, "level", true);
        for (int i = 0; i < 100; i++) d.Add(d.Add(below, "f" + i, true), "x.txt", false);
        d.Start();
        d.Remove(below);
        d.Lookups = d.IndexReads = 0;
        Check(d.Follow(1000)!.IsEmpty && d.Lookups <= 12 && d.IndexReads == 0, $"100 folders deleted in a place that is not indexed: the way to it once, nothing written ({d.Lookups} lookups)");

        (d, a, _) = Start();
        Node empty = d.Add(a, "empty", true);
        d.Start();
        d.Remove(empty);
        d.Lookups = d.IndexReads = 0;
        Check(d.Follow(1000)!.IsEmpty && d.Lookups == 1 && d.IndexReads == 1, $"a folder deleted that held nothing of the index: nothing written ({d.Lookups} lookups, {d.IndexReads} index reads)");

        (d, a, _) = Start();
        d.Move(a, d.Top, "ONE");
        d.IndexReads = 0;
        Check(d.Follow(1000)!.IsEmpty && d.IndexReads == 0 && Right(d), "a folder's name in other letters only: nothing written");
    }

    private static void Sizes()
    {
        foreach (bool exact in new[] { true, false })
        {
            var drive = new Drive(5);
            Node all = drive.Add(drive.Top, "all", true);
            for (int i = 0; i < 20_000; i++) { Node one = drive.Add(all, "folder " + i, true); for (int j = 0; j < 5; j++) drive.Add(one, $"{j}.txt", false); }
            drive.Start();
            if (!exact) drive.CrawlAheadWith();
            foreach (Node one in all.Children.Values.ToList()) drive.Remove(one);
            var watch = Stopwatch.StartNew();
            Batch.Plan plan = drive.Work();
            // 5.2 s when the time was square; a bound far from both
            Check(watch.Elapsed.TotalSeconds < 2 && plan.GoneFolders.Count == 20_000, $"20,000 folders side by side deleted{(exact ? "" : ", an index that may be further")}: worked out in {watch.Elapsed.TotalSeconds:0.00} s");
        }

        foreach (bool folderIsNew in new[] { true, false })
        {
            var drive = new Drive(6);
            Node target = drive.Add(drive.Add(drive.Top, "users", true), "unpacked", true);
            var folders = new List<Node>();
            void Folders() { for (int i = 0; i < 300; i++) folders.Add(drive.Add(target, "folder " + i, true)); }
            if (!folderIsNew) Folders();
            drive.Start();
            if (folderIsNew) Folders();
            for (int i = 0; i < 10_000; i++) drive.Add(folders[i % 300], $"{i}.txt", false);
            drive.Lookups = 0;
            drive.Follow(int.MaxValue);
            Check(drive.Listing().SetEquals(drive.View) && drive.Lookups == (folderIsNew ? 2 : 302), $"10,000 files unpacked into 300 {(folderIsNew ? "new" : "old")} folders: {drive.Lookups} lookups");
        }

        var counts = new List<string>();
        foreach (int files in new[] { 1000, 50_000 })
        {
            var drive = new Drive(7);
            Node users = drive.Add(drive.Top, "users", true), me = drive.Add(users, "me", true), documents = drive.Add(me, "documents", true), moved = drive.Add(documents, "moved", true);
            for (int i = 0; i < 20; i++) drive.Add(moved, $"m{i}.docx", false);
            Node folder = users;
            for (int i = 0; i < files; i++) { if (i % 50 == 0) folder = drive.Add(documents, "folder " + i, true); drive.Add(folder, $"f{i}.txt", false); }
            drive.Start();
            var each = new List<string>();
            void One(string what, Action change)
            {
                change();
                drive.Lookups = drive.IndexReads = 0;
                Batch.Plan plan = drive.Follow(1000)!;
                each.Add($"{what} {drive.Lookups}+{drive.IndexReads}+{plan.GoneFiles.Count + plan.GoneFolders.Count + plan.Files.Count}");
            }
            One("new file", () => drive.Add(moved, "new.docx", false));
            One("renamed file", () => drive.Move(moved.Children["new.docx"], moved, "named.docx"));
            One("deleted file", () => drive.Remove(moved.Children["named.docx"]));
            One("new folder", () => drive.Add(documents, "empty", true));
            One("deleted folder", () => drive.Remove(documents.Children["empty"]));
            One("renamed folder of 20", () => drive.Move(moved, documents, "again"));
            Check(drive.Listing().SetEquals(drive.View), $"{files:N0} files: the index equal to a fresh listing");
            counts.Add(string.Join(", ", each));
        }
        Check(counts[0] == counts[1], $"1,000 and 50,000 files, the same work (lookups + index reads + writes): {counts[0]}{(counts[0] == counts[1] ? "" : " against " + counts[1])}");
    }
}
