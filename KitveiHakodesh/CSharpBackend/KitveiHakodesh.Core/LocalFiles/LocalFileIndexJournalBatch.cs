using ChangeReason = KitveiHakodesh.Core.LocalFiles.LocalFileIndexUsnJournal.ChangeReason;
using ChangeRecord = KitveiHakodesh.Core.LocalFiles.LocalFileIndexUsnJournal.ChangeRecord;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// What a batch of journal records changes in the file index, by work that follows the records, never the drive. A changed
/// entry is not looked up, its records tell its name and folder; only the folders on the way to the root that have no record are, each
/// once, in the order of the file table. Nothing is kept after it.
/// <para>The tree as it was when the batch began (what the index holds: the oldest record of each entry that left tells its name and
/// folder then) is compared with the tree as it is after the batch's last record ("now" below). What left goes by its path of then;
/// what is there is added by its path of now. The files inside a moved folder have no records: the index's own paths tell them. Only a folder that comes out of a place
/// that is not indexed (the Recycle Bin, a Temp folder) is listed from the disk.</para>
/// <para>That is for an index that stands exactly where the batch begins. One that may be further (a full crawl saw some of the
/// changes; a batch was written and its position not saved, or half written) can hold a file under any name and folder it had
/// meanwhile, and under paths that never were (a crawl reads a folder before it moves and the one above it after). All of them go,
/// and every moved folder is listed from the disk. That is right whatever the index holds of the batch.</para>
/// <para>The drive goes on changing meanwhile, so what is looked up may already be further. The journal read on afterwards tells how
/// each entry was: the oldest later record of one that left tells the name and folder it had. So the batch keeps its end however
/// busy the drive is, no lookup is made twice, and the later records are the next batch's.</para>
/// </summary>
internal static class LocalFileIndexJournalBatch
{
    /// <summary>A file's or folder's name and the folder it is in.</summary>
    internal readonly record struct Entry(string Name, ulong Parent);

    /// <summary>An entry directly in a folder. A link's contents are not the drive's own (as the whole-drive crawl has it).</summary>
    internal readonly record struct Child(ulong Frn, string Name, bool IsDirectory);

    /// <summary>What the batch asks of the drive and of the index. Folder and file paths are lower case, no trailing separator.</summary>
    internal interface ISource
    {
        /// <summary>One entry as it is now, by its whole number (with its sequence part: a number used again is another entry);
        /// null when it is gone.</summary>
        Entry? Now(ulong frn);

        /// <summary>What is directly in the folder now; null when it cannot be listed. A link's contents are not there.</summary>
        IReadOnlyList<Child>? ChildrenNow(ulong folder);

        /// <summary>The folder's contents are not on the computer (a cloud drive's folder): it is not to be listed. Asked before a moved folder, or one in it, is.</summary>
        bool IsOnlineOnly(ulong folder);

        /// <summary>The journal's records from the batch's last one to its end now.</summary>
        IReadOnlyList<ChangeRecord> ReadOn();

        /// <summary>The index holds a file somewhere under the folder.</summary>
        bool AnyIndexed(string folder);

        /// <summary>The index's files anywhere under the folder.</summary>
        IEnumerable<string> Indexed(string folder);
    }

    /// <summary>What to write, in this order: the folders and the files that go, then the files to add (or write again).</summary>
    internal sealed class Plan
    {
        public readonly List<string> GoneFolders = new();
        public readonly List<string> GoneFiles = new();
        public readonly List<string> Files = new();
        /// <summary>Folders that came out of a place that is not indexed and could not be listed: only a full crawl has their files.</summary>
        public readonly List<string> NotListed = new();
        /// <summary>Online-only folders, not listed, of which the index had files that go here with the folders they were in: only a crawl knows whether they
        /// are still there.</summary>
        public readonly List<string> OnlineOnly = new();

        /// <summary>How often the batch was worked out: more than once when something it looked up had changed meanwhile.</summary>
        public int Rounds;

        public bool IsEmpty => GoneFolders.Count == 0 && GoneFiles.Count == 0 && Files.Count == 0;
    }

    /// <summary>Works <paramref name="records"/> (oldest first) out.
    /// <paramref name="exact"/>: the index is as the drive was before the first record. If not, the records must reach at least as
    /// far as the index may be (the journal read to its end does). Reads only; throws when the drive and its
    /// journal do not agree (then only a full crawl is right).
    /// <para><paramref name="root"/>: how the index spells the drive's root (lower case, no trailing separator).
    /// <paramref name="scope"/>: the folders that the index holds, spelled so, instead of the whole drive; only for an index that may
    /// be further.</para></summary>
    internal static Plan Work(string root, List<ChangeRecord> records, bool exact, ISource source, IReadOnlyCollection<string>? scope = null, CancellationToken ct = default)
    {
        // the files of a folder that moves in or out of the scope are not worked out from the index's own paths
        if (exact && scope is not null) throw new ArgumentException("an index of some folders is never taken to be exact", nameof(exact));
        var tree = new Trees(root, scope, records, source, ct);
        for (int rounds = 1, readsKnown = 0; ; rounds++)
        {
            Plan plan = WorkOnce(records, exact, tree, source, ct);
            plan.Rounds = rounds;
            // Everything that was read from the drive must be seen beside what the journal has until after it was read. The tree at the
            // batch's end does not change any more, so there is less left to read each time.
            if (tree.Reads > readsKnown)
            {
                readsKnown = tree.Reads;
                if (tree.ReadOn(source.ReadOn())) continue;
            }
            if (tree.Missing is { } frn) throw new InvalidOperationException($"{root} folder {frn:X} is neither in the file table nor in the journal");
            return plan;
        }
    }

    private static bool Leaves(in ChangeRecord record) => record.Reason is ChangeReason.Deleted or ChangeReason.RenamedOldName;

    private static Plan WorkOnce(List<ChangeRecord> records, bool exact, Trees tree, ISource source, CancellationToken ct)
    {
        var plan = new Plan();
        var files = new HashSet<string>(StringComparer.Ordinal);

        var goneFiles = new HashSet<string>(StringComparer.Ordinal);
        var arrived = new List<ulong>();
        var seen = new HashSet<ulong>();
        tree.LookUpAll(records, exact);
        foreach (ChangeRecord record in records)
        {
            if (record.IsDirectory || !(Leaves(record) || record.LinkChanged)) continue;
            // By the path of then under every name the file left: one that it got in the batch was no path of the index.
            if (exact && !tree.IsNew(record.Frn) && tree.FilesThen(record.ParentFrn) is { } then) goneFiles.Add(PathIn(then, record.Name));
            if (!Leaves(record) && tree.FilesNow(record.ParentFrn) is { } now)
            {
                // A file with several names got or lost this one; the record does not say which. The folder tells, by its number: it or one above it may have
                // another name by now.
                string path = PathIn(now, record.Name);
                if (tree.ChildrenNow(record.ParentFrn) is not { } there) { if (!plan.NotListed.Contains(now)) plan.NotListed.Add(now); }
                else if (there.Contains(new Child(record.Frn, record.Name, false))) files.Add(path);
                else goneFiles.Add(path);
            }
        }
        foreach (Entry file in tree.ChangedFiles())
            if (tree.FilesNow(file.Parent) is { } folder) files.Add(PathIn(folder, file.Name));
        if (exact) MovedFolders();
        else EveryPathOnTheWay();

        void MovedFolders()
        {
            // The folders that left their place, by the path of then: where each is now (null: nowhere that is indexed). Also one that
            // is back at the same path: the folder it was in may have gone elsewhere. In the records' order: of two that had one path
            // the first to leave it is the one the index knows.
            var folders = new Dictionary<string, string?>(StringComparer.Ordinal);
            seen.Clear();
            foreach (ChangeRecord record in records)
            {
                if (!record.IsDirectory || !Leaves(record) || !seen.Add(record.Frn) || tree.IsNew(record.Frn)) continue;
                ct.ThrowIfCancellationRequested();
                string? then = tree.FolderThen(record.Frn);
                if (then is not null) folders.TryAdd(then, tree.FolderNow(record.Frn));
                else if (tree.FolderNow(record.Frn) is not null) arrived.Add(record.Frn);
            }
            var left = folders.Where(folder => folder.Key != folder.Value).Select(folder => folder.Key).ToHashSet(StringComparer.Ordinal);
            // the folders of then that are still somewhere, and those above them
            var kept = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (then, now) in folders)
                if (now is not null && kept.Add(then)) foreach (string above in ParentsOf(then)) if (!kept.Add(above)) break;
            foreach (string top in left.Where(folder => !ParentsOf(folder).Any(left.Contains)))
            {
                ct.ThrowIfCancellationRequested();
                if (!kept.Contains(top))
                {
                    if (source.AnyIndexed(top)) plan.GoneFolders.Add(top);
                    continue;
                }
                bool any = false;
                foreach (string path in source.Indexed(top))
                {
                    any = true;
                    if (goneFiles.Contains(path)) continue;   // it has records of its own
                    // it went with the nearest folder above it that left; the folders between are where they were in it
                    string from = ParentsOf(path).First(folders.ContainsKey);
                    if (folders[from] is { } to) files.Add(to + path[from.Length..]);
                }
                if (any) plan.GoneFolders.Add(top);
            }
        }

        void EveryPathOnTheWay()
        {
            // Any path made of names and folders that entries had at some moment of the batch, not all of them of one moment. Take the
            // topmost entry in it that is not where it is now: everything above it is, so the path begins with the present path of the
            // folder it left and the name it left there. Those are all that has to go. What is there now came there in the batch: a
            // file has a record, a folder is listed below.
            var goneFolders = new HashSet<string>(StringComparer.Ordinal);
            seen.Clear();
            foreach (ChangeRecord record in records)
            {
                if (!Leaves(record)) continue;
                ct.ThrowIfCancellationRequested();
                if (!record.IsDirectory)
                {
                    if (tree.FilesNow(record.ParentFrn) is { } folder) goneFiles.Add(PathIn(folder, record.Name));
                    continue;
                }
                if (tree.FolderNow(record.ParentFrn, record.Name) is { } gone) goneFolders.Add(gone);
                if (seen.Add(record.Frn) && !tree.IsNew(record.Frn)) arrived.Add(record.Frn);
            }
            // The index is not asked whether it holds any: after a failed commit it does not show what its writer still holds.
            plan.GoneFolders.AddRange(goneFolders.Where(folder => !ParentsOf(folder).Any(goneFolders.Contains)));
        }

        var pending = new Stack<ulong>(arrived);
        var onlineOnly = new List<(ulong Frn, string Path)>();
        seen.Clear();
        while (pending.Count > 0)
        {
            ct.ThrowIfCancellationRequested();
            ulong folder = pending.Pop();
            // each once: listed while folders were moved into one another, they can be in a circle (then the later records tell)
            if (!seen.Add(folder) || tree.FolderNow(folder) is not { } path) continue;
            if (tree.IsOnlineOnly(folder)) { onlineOnly.Add((folder, path)); continue; }
            if (tree.ChildrenNow(folder) is not { } children) { plan.NotListed.Add(path); continue; }
            foreach (Child child in children)
            {
                if (child.IsDirectory) pending.Push(child.Frn);
                else if (LocalFileIndexMftCrawler.IsAllowedExtension(child.Name) && tree.FilesNow(folder) is not null) files.Add(PathIn(path, child.Name));
            }
        }

        // (an exact index had none: only a folder out of a place that is not indexed is listed)
        if (!exact && onlineOnly.Count > 0) OnlineOnlyWithFiles();

        // The files of the index under a folder that goes, on whose way there is a folder of any name that the online-only one had.
        void OnlineOnlyWithFiles()
        {
            var had = new HashSet<string>(StringComparer.Ordinal);   // the names of the folders with files that go
            foreach (string gone in plan.GoneFolders)
            {
                ct.ThrowIfCancellationRequested();
                foreach (string path in source.Indexed(gone))
                    foreach (string above in ParentsOf(path).TakeWhile(above => above.Length >= gone.Length)) had.Add(above[(above.LastIndexOf('\\') + 1)..]);
            }
            var names = records.Where(record => record.IsDirectory).ToLookup(record => record.Frn, record => record.Name.ToLowerInvariant());
            foreach (var (frn, path) in onlineOnly)
                if (had.Contains(path[(path.LastIndexOf('\\') + 1)..]) || names[frn].Any(had.Contains)) plan.OnlineOnly.Add(path);
        }

        var goneWith = plan.GoneFolders.ToHashSet(StringComparer.Ordinal);
        plan.GoneFiles.AddRange(goneFiles.Where(path => !files.Contains(path) && !ParentsOf(path).Any(goneWith.Contains)));
        plan.Files.AddRange(files);
        return plan;
    }

    private static string PathIn(string folder, string name) => folder + "\\" + name.ToLowerInvariant();

    /// <summary>The folders above a path, the nearest first.</summary>
    private static IEnumerable<string> ParentsOf(string path)
    {
        for (int cut = path.LastIndexOf('\\'); cut > 0; cut = path.LastIndexOf('\\', cut - 1)) yield return path[..cut];
    }

    /// <summary>The tree when the batch began and the tree after its last record, each only as far as it is asked for.</summary>
    private sealed class Trees
    {
        private readonly string _root;
        private readonly HashSet<string>? _scope, _aboveScope;
        private readonly ISource _source;
        private readonly CancellationToken _ct;
        // of the batch's records: what left its place (the name and folder it had when the batch began), and the changed folders at its end
        private readonly Dictionary<ulong, Entry> _then = new();
        private readonly HashSet<ulong> _new = new();
        private readonly Dictionary<ulong, Entry?> _changedFolders = new();
        private readonly Dictionary<ulong, List<Entry>> _changedFiles = new();
        // as the drive had them when they were read
        private readonly Dictionary<ulong, Entry?> _read = new();
        private readonly Dictionary<ulong, IReadOnlyList<Child>?> _listed = new();
        private readonly Dictionary<ulong, bool> _onlineOnly = new();
        // of the records after the batch
        private readonly Dictionary<ulong, Entry> _laterLeft = new();
        private readonly HashSet<ulong> _laterNew = new(), _laterDeleted = new();
        private readonly Dictionary<ulong, List<ChangeRecord>> _laterIn = new();
        private readonly Dictionary<ulong, Place> _foldersThen = new(), _foldersNow = new();

        /// <summary>A folder's path, null when neither it nor anything below it is indexed; and whether its own files are (they are
        /// not in a folder above one of the scope).</summary>
        private readonly record struct Place(string? Path, bool Indexed);

        public Trees(string root, IReadOnlyCollection<string>? scope, List<ChangeRecord> records, ISource source, CancellationToken ct)
        {
            (_root, _source, _ct) = (root, source, ct);
            if (scope is not null)
            {
                _scope = scope.ToHashSet(StringComparer.Ordinal);
                _aboveScope = scope.SelectMany(ParentsOf).ToHashSet(StringComparer.Ordinal);
            }
            var left = new HashSet<(ulong, Entry)>();
            foreach (ChangeRecord record in records)
            {
                var entry = new Entry(record.Name, record.ParentFrn);
                if (record.JustCreated) _new.Add(record.Frn);
                if (Leaves(record)) _then.TryAdd(record.Frn, entry);   // the oldest one
                if (record.IsDirectory)
                {
                    if (record.Reason == ChangeReason.Deleted) _changedFolders[record.Frn] = null;
                    else if (record.Reason == ChangeReason.RenamedOldName) _changedFolders.Remove(record.Frn);   // its new name follows
                    else if (record.Reason == ChangeReason.RenamedNewName || !_then.ContainsKey(record.Frn)) _changedFolders[record.Frn] = entry;
                    continue;
                }
                // A file may have several names (hard links), each with records of its own.
                if (!_changedFiles.TryGetValue(record.Frn, out List<Entry>? names)) _changedFiles.Add(record.Frn, names = new List<Entry>(1));
                if (Leaves(record))
                {
                    left.Add((record.Frn, entry));
                    if (record.Reason == ChangeReason.Deleted) names.Clear(); else names.Remove(entry);
                }
                else if (!record.LinkChanged && (record.Reason == ChangeReason.RenamedNewName || !left.Contains((record.Frn, entry))) && !names.Contains(entry)) names.Add(entry);
            }
        }

        /// <summary>How many entries and folders were read from the drive.</summary>
        public int Reads => _read.Count + _listed.Count;

        /// <summary>A folder that was found nowhere.</summary>
        public ulong? Missing { get; private set; }

        public bool IsNew(ulong frn) => _new.Contains(frn);

        /// <summary>The names and folders that the files with records have after the batch.</summary>
        public IEnumerable<Entry> ChangedFiles() => _changedFiles.Values.SelectMany(names => names);

        /// <summary>The records after the batch. True when they touch something that was read: the batch is to be worked out again.</summary>
        public bool ReadOn(IReadOnlyList<ChangeRecord> later)
        {
            _laterLeft.Clear(); _laterNew.Clear(); _laterDeleted.Clear(); _laterIn.Clear();
            bool touched = false;
            foreach (ChangeRecord record in later)
            {
                if (Leaves(record)) _laterLeft.TryAdd(record.Frn, new Entry(record.Name, record.ParentFrn));
                else if (record.JustCreated) _laterNew.Add(record.Frn);
                else if (record.Reason != ChangeReason.RenamedNewName) continue;
                if (record.Reason == ChangeReason.Deleted) _laterDeleted.Add(record.Frn);
                bool listed = _listed.ContainsKey(record.ParentFrn);
                if (listed)
                {
                    if (!_laterIn.TryGetValue(record.ParentFrn, out List<ChangeRecord>? there)) _laterIn.Add(record.ParentFrn, there = new List<ChangeRecord>());
                    there.Add(record);
                }
                touched |= listed || _read.ContainsKey(record.Frn);
            }
            if (!touched) return false;
            _foldersThen.Clear(); _foldersNow.Clear();
            Missing = null;
            return true;
        }

        public bool IsOnlineOnly(ulong folder)
        {
            if (_listed.ContainsKey(folder)) return false;
            if (!_onlineOnly.TryGetValue(folder, out bool onlineOnly)) _onlineOnly.Add(folder, onlineOnly = _source.IsOnlineOnly(folder));
            return onlineOnly;
        }

        /// <summary>What is directly in a folder after the batch; null when it cannot be listed.</summary>
        public IReadOnlyCollection<Child>? ChildrenNow(ulong folder)
        {
            if (!_listed.TryGetValue(folder, out IReadOnlyList<Child>? listed)) _listed.Add(folder, listed = _source.ChildrenNow(folder));
            if (listed is null && !_laterDeleted.Contains(folder)) return null;
            var children = new HashSet<Child>(listed ?? Array.Empty<Child>());
            if (_laterIn.TryGetValue(folder, out List<ChangeRecord>? later))
                for (int i = later.Count - 1; i >= 0; i--)   // the changes taken back, the last one first
                {
                    var child = new Child(later[i].Frn, later[i].Name, later[i].IsDirectory);
                    if (Leaves(later[i])) children.Add(child); else children.Remove(child);
                }
            foreach (Child child in children)
                if (child.IsDirectory) _read.TryAdd(child.Frn, new Entry(child.Name, folder));
            return children;
        }

        /// <summary>The path of a folder when the batch began; null when nothing in it is indexed, or it was not there.</summary>
        public string? FolderThen(ulong frn) => FolderPlace(frn, _foldersThen, Then).Path;

        /// <summary>The same after the batch.</summary>
        public string? FolderNow(ulong frn) => FolderPlace(frn, _foldersNow, Now).Path;

        /// <summary>The path that a folder of this name in the folder has.</summary>
        public string? FolderNow(ulong parent, string name) => Below(FolderPlace(parent, _foldersNow, Now), name).Path;

        /// <summary>The path of a folder whose own files are indexed.</summary>
        public string? FilesThen(ulong frn) => FolderPlace(frn, _foldersThen, Then) is { Indexed: true } place ? place.Path : null;

        /// <summary>The same after the batch.</summary>
        public string? FilesNow(ulong frn) => FolderPlace(frn, _foldersNow, Now) is { Indexed: true } place ? place.Path : null;

        private Place Below(Place above, string name)
        {
            if (above.Path is null) return default;
            string path = PathIn(above.Path, name);
            // A folder of the scope is indexed whatever its own name and those above it are (the user chose it), as the walk has it.
            bool indexed = above.Indexed && !LocalFileIndexMftCrawler.IsSkippedDirectoryName(name) || _scope?.Contains(path) == true;
            return indexed || _aboveScope?.Contains(path) == true ? new Place(path, indexed) : default;
        }

        /// <summary>Nothing under a folder of this name is indexed, wherever it is.</summary>
        private bool EndsTheWay(string name) => _scope is null && LocalFileIndexMftCrawler.IsSkippedDirectoryName(name);

        private Entry? Then(ulong folder) => _new.Contains(folder) ? null : _then.TryGetValue(folder, out Entry entry) ? entry : Now(folder);

        private Entry? Now(ulong folder)
        {
            if (_changedFolders.TryGetValue(folder, out Entry? entry)) return entry;
            if (_read.TryGetValue(folder, out entry))
                return _laterLeft.TryGetValue(folder, out Entry left) ? left : _laterNew.Contains(folder) ? null : entry;
            entry = _source.Now(folder);
            _read.Add(folder, entry);
            return entry;
        }

        /// <summary>Where NTFS keeps its own: the records before 24, but the root. $Extend\$Deleted is there, to which Windows moves
        /// what is deleted while a program holds it open. Nothing in it is indexed.</summary>
        private static bool IsNtfsOwn(ulong folder) => (folder & LocalFileIndexMftCrawler.RecordNumber) is < 24 and not LocalFileIndexMftCrawler.RootFrn;

        private static bool IsRoot(ulong folder) => (folder & LocalFileIndexMftCrawler.RecordNumber) == LocalFileIndexMftCrawler.RootFrn;

        /// <summary>Looks up the folders that the batch needs, all of one depth together in the order of the file table: neighbours come
        /// from the same clusters. (A folder met later is looked up then.)
        /// <para>Measured on a cold drive with 1.4 million records (a GitHub runner's C:, branch wip/journal-probe-cold): 10,000 anywhere
        /// with the folders above them took 47 s in this order and 89 s in no order; one read of the whole table, 38 s; the same
        /// lookups warm, 0.6 s. So only changes in about 10,000 folders all over a cold drive cost more than reading the table. The
        /// changed entries themselves are not looked up: 10,000 files unpacked into 300 folders are some 300 lookups, a few if the folders are
        /// new (FileIndexJournalBatchCheck.Sizes).</para></summary>
        public void LookUpAll(List<ChangeRecord> records, bool exact)
        {
            var now = new List<ulong>(ChangedFiles().Select(file => file.Parent));
            var then = new List<ulong>();
            foreach (ChangeRecord record in records)
            {
                if (record.LinkChanged) now.Add(record.ParentFrn);
                if (record.LinkChanged && exact) then.Add(record.ParentFrn);
                if (!Leaves(record)) continue;
                if (!exact) now.Add(record.ParentFrn);
                else if (!record.IsDirectory && !_new.Contains(record.Frn)) then.Add(record.ParentFrn);
                if (!record.IsDirectory || _new.Contains(record.Frn)) continue;
                now.Add(record.Frn);
                if (exact) then.Add(record.Frn);
            }
            Climb(now, Now);
            Climb(then, Then);

            void Climb(List<ulong> folders, Func<ulong, Entry?> entryOf)
            {
                var seen = new HashSet<ulong>();
                while (folders.Count > 0)
                {
                    var above = new List<ulong>();
                    foreach (ulong folder in folders.Where(folder => !IsRoot(folder) && !IsNtfsOwn(folder) && seen.Add(folder)).OrderBy(folder => folder & LocalFileIndexMftCrawler.RecordNumber))
                    {
                        _ct.ThrowIfCancellationRequested();
                        if (entryOf(folder) is { } entry && !EndsTheWay(entry.Name)) above.Add(entry.Parent);
                    }
                    folders = above;
                }
            }
        }

        private Place FolderPlace(ulong frn, Dictionary<ulong, Place> known, Func<ulong, Entry?> entryOf)
        {
            var way = new List<(ulong Frn, string Name)>();
            var root = new Place(_root, _scope is null || _scope.Contains(_root));
            Place place = root;
            for (ulong at = frn; !IsRoot(at);)
            {
                if (IsNtfsOwn(at)) { place = default; break; }
                if (known.TryGetValue(at, out place)) break;
                Entry? entry = entryOf(at);
                if (entry is null && !_new.Contains(at) && !_laterNew.Contains(at) && !_changedFolders.ContainsKey(at)) Missing ??= at;
                // looked up while folders were moved into one another, the way can close in a circle: such a tree never was
                if (entry is not null && way.Count > 16_384) { Missing ??= at; entry = null; }
                if (entry is null || EndsTheWay(entry.Value.Name)) { known[at] = place = default; break; }
                way.Add((at, entry.Value.Name));
                at = entry.Value.Parent;
                place = root;
            }
            for (int i = way.Count - 1; i >= 0; i--) known[way[i].Frn] = place = Below(place, way[i].Name);
            return place;
        }
    }
}
