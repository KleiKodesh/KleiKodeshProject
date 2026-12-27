using ChangeReason = KitveiHakodesh.Core.LocalFiles.LocalFileIndexUsnJournal.ChangeReason;
using ChangeRecord = KitveiHakodesh.Core.LocalFiles.LocalFileIndexUsnJournal.ChangeRecord;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// What a batch of journal records changes in the file index, by work that follows the records, never the drive: only the changed
/// entries and the folders on their way to the root are looked up, one at a time, each once a batch. Nothing is kept after it.
/// <para>The tree as it was when the batch began (what the index holds: the oldest record of each entry that left tells its name and
/// folder then) is compared with the tree as it is now. What left goes by its path of then; what is there is added by its path of
/// now. The files inside a moved folder have no records: the index's own paths tell them. Only a folder that comes out of a place
/// that is not indexed (the Recycle Bin, a Temp folder) is listed from the disk.</para>
/// <para>That is for an index that stands exactly where the batch begins. One that may be further (a full crawl saw some of the
/// changes; a batch was written and its position not saved, or half written) can hold every path the records tell of: all of them
/// go, and every moved folder is listed from the disk. That is right whatever the index holds of the batch.</para>
/// <para>The drive goes on changing meanwhile. Every entry that was looked up must still be as the last record of the batch left it:
/// when the journal, read on, has such an entry leaving its place (or just made), its records join the batch and it is worked out again.</para>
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

        /// <summary>What is directly in the folder now; null when it cannot be listed.</summary>
        IReadOnlyList<Child>? ChildrenNow(ulong folder);

        /// <summary>The journal's records after the batch's last one. They stay there until <see cref="Take"/>.</summary>
        IReadOnlyList<ChangeRecord> ReadOn();

        /// <summary>The records the last <see cref="ReadOn"/> gave are the batch's now.</summary>
        void Take();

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

        public bool IsEmpty => GoneFolders.Count == 0 && GoneFiles.Count == 0 && Files.Count == 0;
    }

    /// <summary>Works <paramref name="records"/> (oldest first) out, adding to them what the journal has meanwhile when it matters.
    /// <paramref name="exact"/>: the index is as the drive was before the first record. If not, the records must reach at least as
    /// far as the index may be (the journal read to its end does). Reads only; throws when the drive and its
    /// journal do not agree (then only a full crawl is right).</summary>
    internal static Plan Work(char driveLetter, List<ChangeRecord> records, bool exact, ISource source, CancellationToken ct = default)
    {
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            var tree = new Trees(char.ToLowerInvariant(driveLetter) + ":", records, source);
            Plan plan = WorkOnce(records, exact, tree, source, ct);

            IReadOnlyList<ChangeRecord> later = source.ReadOn();
            // Also what a folder's listing has or lacks only by a change after the batch: made in it since, or gone from it before
            // it was listed (what left takes its files along, and the index would never have had them).
            if (later.Any(record => (Leaves(record) || record.JustCreated) && tree.LookedUp.Contains(record.Frn)
                                    || Leaves(record) && tree.Listed.Contains(record.ParentFrn)))
            {
                source.Take();
                records.AddRange(later);
                continue;
            }
            if (tree.Missing is { } frn) throw new InvalidOperationException($"{driveLetter}: folder {frn:X} is neither in the file table nor in the journal");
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
        foreach (ChangeRecord record in records)
        {
            if (record.IsDirectory || !seen.Add(record.Frn)) continue;
            ct.ThrowIfCancellationRequested();
            if (exact && tree.FilePathThen(record.Frn) is { } then) goneFiles.Add(then);
            if (tree.FilePathNow(record.Frn) is { } now) files.Add(now);
        }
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
            foreach (string top in left.Where(folder => !ParentsOf(folder).Any(left.Contains)))
            {
                ct.ThrowIfCancellationRequested();
                if (!folders.Any(folder => folder.Value is not null && (folder.Key == top || IsUnder(folder.Key, top))))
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
            var goneFolders = new HashSet<string>(StringComparer.Ordinal);
            for (int i = records.Count - 1; i >= 0; i--)
            {
                ct.ThrowIfCancellationRequested();
                if (Leaves(records[i]) && tree.PathBefore(records[i]) is { } path) (records[i].IsDirectory ? goneFolders : goneFiles).Add(path);
            }
            plan.GoneFolders.AddRange(goneFolders.Where(source.AnyIndexed));
            seen.Clear();
            foreach (ChangeRecord record in records)
                if (record.IsDirectory && Leaves(record) && seen.Add(record.Frn) && !tree.IsNew(record.Frn)) arrived.Add(record.Frn);
        }

        var pending = new Stack<ulong>(arrived);
        while (pending.Count > 0)
        {
            ct.ThrowIfCancellationRequested();
            ulong folder = pending.Pop();
            if (tree.FolderNow(folder) is not { } path) continue;
            tree.Listed.Add(folder);
            IReadOnlyList<Child>? children = source.ChildrenNow(folder);
            if (children is null) { plan.NotListed.Add(path); continue; }
            foreach (Child child in children)
            {
                tree.Learn(child, folder);
                if (child.IsDirectory) pending.Push(child.Frn);
                else if (tree.FilePathNow(child.Frn) is { } file) files.Add(file);
            }
        }

        plan.GoneFiles.AddRange(goneFiles.Where(path => !files.Contains(path) && !plan.GoneFolders.Any(folder => IsUnder(path, folder))));
        plan.Files.AddRange(files);
        return plan;
    }

    private static bool IsUnder(string path, string folder)
        => path.Length > folder.Length && path[folder.Length] == '\\' && path.StartsWith(folder, StringComparison.Ordinal);

    /// <summary>The folders above a path, the nearest first.</summary>
    private static IEnumerable<string> ParentsOf(string path)
    {
        for (int cut = path.LastIndexOf('\\'); cut > 0; cut = path.LastIndexOf('\\', cut - 1)) yield return path[..cut];
    }

    /// <summary>The tree when the batch began and the tree now, each only as far as it is asked for.</summary>
    private sealed class Trees
    {
        private const ulong Ordinal = 0x0000FFFFFFFFFFFF;   // a file number without its sequence part
        private readonly string _root;
        private readonly ISource _source;
        private readonly Dictionary<ulong, Entry> _then = new();         // what left its place: the name and folder it had
        private readonly HashSet<ulong> _new = new(), _deleted = new();
        private readonly Dictionary<ulong, Entry?> _now = new();
        private readonly Dictionary<ulong, string?> _foldersThen = new(), _foldersNow = new();

        public Trees(string root, List<ChangeRecord> records, ISource source)
        {
            (_root, _source) = (root, source);
            foreach (ChangeRecord record in records)
            {
                if (record.JustCreated) _new.Add(record.Frn);
                if (record.Reason == ChangeReason.Deleted) _deleted.Add(record.Frn);
                if (Leaves(record)) _then.TryAdd(record.Frn, new Entry(record.Name, record.ParentFrn));   // the oldest one
            }
        }

        /// <summary>Every entry whose present place the plan rests on.</summary>
        public HashSet<ulong> LookedUp { get; } = new();

        /// <summary>The folders whose contents were listed.</summary>
        public HashSet<ulong> Listed { get; } = new();

        /// <summary>A folder that was found nowhere. (A file may well be: its last records are not in the batch when it had a name of
        /// another type by then, as a program's temporary copy has.)</summary>
        public ulong? Missing { get; private set; }

        public bool IsNew(ulong frn) => _new.Contains(frn);

        public void Learn(Child child, ulong folder)
        {
            LookedUp.Add(child.Frn);
            _now.TryAdd(child.Frn, new Entry(child.Name, folder));
        }

        /// <summary>The path a file that left its place had when the batch began; null: none that the index can hold.</summary>
        public string? FilePathThen(ulong frn)
            => !_new.Contains(frn) && _then.TryGetValue(frn, out Entry entry) ? PathOf(entry, FolderThen) : null;

        public string? FilePathNow(ulong frn)
            => !_deleted.Contains(frn) && Now(frn) is { } entry && LocalFileIndexMftCrawler.IsAllowedExtension(entry.Name) ? PathOf(entry, FolderNow) : null;

        /// <summary>The path an entry left with <paramref name="record"/>, by the tree of that moment: to be asked for each record that
        /// leaves, the newest first.</summary>
        public string? PathBefore(in ChangeRecord record)
        {
            var entry = new Entry(record.Name, record.ParentFrn);
            if (!record.IsDirectory) return PathOf(entry, Folder);
            _undone[record.Frn] = entry;
            _foldersUndone.Clear();
            return Folder(record.Frn);

            string? Folder(ulong frn) => FolderPath(frn, _foldersUndone, folder => _undone.TryGetValue(folder, out Entry before) ? before : Now(folder));
        }
        private readonly Dictionary<ulong, Entry> _undone = new();
        private readonly Dictionary<ulong, string?> _foldersUndone = new();

        /// <summary>The path of a folder; null when it is in (or is) a folder that is not indexed, or was not there.</summary>
        public string? FolderThen(ulong frn)
            => FolderPath(frn, _foldersThen, folder => _new.Contains(folder) ? null : _then.TryGetValue(folder, out Entry entry) ? entry : Now(folder));

        public string? FolderNow(ulong frn)
            => FolderPath(frn, _foldersNow, folder => _deleted.Contains(folder) ? null : Now(folder));

        private static string? PathOf(Entry entry, Func<ulong, string?> folder)
            => folder(entry.Parent) is { } path ? path + "\\" + entry.Name.ToLowerInvariant() : null;

        private Entry? Now(ulong frn)
        {
            if (_now.TryGetValue(frn, out Entry? entry)) return entry;
            LookedUp.Add(frn);
            entry = _source.Now(frn);
            return _now[frn] = entry;
        }

        private string? FolderPath(ulong frn, Dictionary<ulong, string?> known, Func<ulong, Entry?> entryOf)
        {
            var way = new List<(ulong Frn, string Name)>();
            string? path = _root;
            for (ulong at = frn; (at & Ordinal) != LocalFileIndexMftCrawler.RootFrn;)
            {
                if (known.TryGetValue(at, out path)) break;
                Entry? entry = entryOf(at);
                if (entry is null && !_new.Contains(at) && !_deleted.Contains(at)) Missing ??= at;
                // looked up while folders were moved into one another, the way can close in a circle: such a tree never was
                if (entry is not null && way.Count > 16_384) { Missing ??= at; entry = null; }
                way.Add((at, entry?.Name.ToLowerInvariant() ?? ""));
                if (entry is null || LocalFileIndexMftCrawler.IsSkippedDirectoryName(entry.Value.Name)) { path = null; break; }
                at = entry.Value.Parent;
                path = _root;
            }
            for (int i = way.Count - 1; i >= 0; i--) known[way[i].Frn] = path = path is null ? null : path + "\\" + way[i].Name;
            return path;
        }
    }
}
