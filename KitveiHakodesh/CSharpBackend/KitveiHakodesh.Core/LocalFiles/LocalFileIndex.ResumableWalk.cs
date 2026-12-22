using System.Globalization;
using System.Text;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles
{
    /// <summary>
    /// The drive walk used when the MFT cannot be read (no administrator rights, or not NTFS): resumable and run only when needed.
    ///
    /// Folders are walked depth first with each folder's entries in ordinal (lower-case) order, so the walk visits folders in one
    /// fixed order and "every folder up to X is done" is a single path. Each folder is replaced in the index on its own: the
    /// documents under it that are not under one of its current subfolders (its own files, and folders that are gone) are deleted,
    /// then its files are added; its subfolders follow. After a commit (every <see cref="WalkCommitEveryFiles"/> files or
    /// <see cref="WalkCommitEvery"/>) the last finished folder is saved in a small per-drive state file in the index folder (beside
    /// the app, AppFileLocator), so a walk cut short (the program closed, cancelled) goes on from there next time.
    ///
    /// When a pass completes its time is saved; a new pass starts only after <see cref="FullRescanInterval"/> (or when the folder
    /// watcher lost events). Live changes come from the folder watcher in between.
    /// </summary>
    public sealed partial class LocalFileIndex
    {
        /// <summary>
        /// How old the last completed full pass of a drive without a USN watcher may get before a new one starts (the backstop for
        /// whatever the folder watcher missed, and for changes made while the program was closed). Daily, as Everything's
        /// no-NTFS "Folder Indexing" mode; counted from the pass's end and kept on disk, so a pass is never back-to-back and a
        /// program started many times a day walks at most once a day.
        /// </summary>
        public static readonly TimeSpan FullRescanInterval = TimeSpan.FromHours(24);

        /// <summary>Measurements: the time the walks spent reading what the index holds (Stopwatch ticks).</summary>
        internal static long WalkDiffReadTicks;

        /// <summary>Folders / files per batch: one delete for the batch's folders, then its adds.</summary>
        private const int WalkBatchFolders = 512, WalkBatchFiles = 2000;

        /// <summary>Files per checkpoint (a selftest lowers it to see resumes on a small tree).</summary>
        internal static int WalkCommitEveryFiles = 20_000;
        private static readonly TimeSpan WalkCommitEvery = TimeSpan.FromSeconds(30);

        /// <summary>A walk that failed (not cancelled) is tried again after this, never every minute.</summary>
        private static readonly TimeSpan WalkRetryAfterFailure = TimeSpan.FromHours(1);

        internal enum DriveWalkNeed { None, Resume, NewPass }

        /// <summary>One drive's walk progress, as kept on disk.</summary>
        internal sealed class DriveWalkState
        {
            /// <summary>UTC ticks of the last completed pass; 0 = never.</summary>
            public long LastCompletedUtcTicks;
            /// <summary>null = no pass in progress; "" = a pass started, no folder done yet; else the last finished folder
            /// (lower case, no trailing separator, e.g. "c:\users\me").</summary>
            public string? ResumeAfter;
        }

        private const string WalkStateHeader = "walk-state-v1";

        internal static string WalkStatePath(string indexPath, char driveLetter)
            => Path.Combine(indexPath, $"walk_state_{char.ToUpperInvariant(driveLetter)}.txt");

        internal static DriveWalkState LoadWalkState(string indexPath, char driveLetter)
        {
            var state = new DriveWalkState();
            string path = WalkStatePath(indexPath, driveLetter);
            if (!File.Exists(path)) return state;
            try
            {
                string[] lines = File.ReadAllLines(path, Encoding.UTF8);
                if (lines.Length < 3 || lines[0] != WalkStateHeader) return state;
                long.TryParse(lines[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out state.LastCompletedUtcTicks);
                state.ResumeAfter = lines[2] == "-" ? null : lines[2].Length > 0 && lines[2][0] == '>' ? lines[2].Substring(1) : null;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                HandledErrorLog.Report("LocalFileIndex.LoadWalkState", ex);
            }
            return state;
        }

        internal static void SaveWalkState(string indexPath, char driveLetter, DriveWalkState state)
        {
            string path = WalkStatePath(indexPath, driveLetter);
            string temp = path + ".new";
            string resume = state.ResumeAfter is null ? "-" : ">" + state.ResumeAfter;
            File.WriteAllText(temp, WalkStateHeader + "\n"
                + state.LastCompletedUtcTicks.ToString(CultureInfo.InvariantCulture) + "\n" + resume + "\n", new UTF8Encoding(false));
            File.Move(temp, path, overwrite: true);
        }

        /// <summary>Whether a drive without a USN watcher needs walking now: a pass in progress resumes; else a new pass when the
        /// last completed one is older than <see cref="FullRescanInterval"/> (or there is none, or the index is empty).</summary>
        internal DriveWalkNeed WalkNeedOf(char driveLetter, bool indexEmpty)
        {
            DriveWalkState state = LoadWalkState(_indexPath, driveLetter);
            if (state.ResumeAfter is not null) return DriveWalkNeed.Resume;
            if (indexEmpty || state.LastCompletedUtcTicks <= 0) return DriveWalkNeed.NewPass;
            long age = DateTime.UtcNow.Ticks - state.LastCompletedUtcTicks;
            return age < 0 || age >= FullRescanInterval.Ticks ? DriveWalkNeed.NewPass : DriveWalkNeed.None;
        }

        /// <summary>Records a completed full pass of a drive (also one read from the MFT).</summary>
        private void MarkWalkCompleted(char driveLetter)
        {
            try { SaveWalkState(_indexPath, driveLetter, new DriveWalkState { LastCompletedUtcTicks = DateTime.UtcNow.Ticks }); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { HandledErrorLog.Report("LocalFileIndex.MarkWalkCompleted", ex); }
        }

        /// <summary>
        /// Walks a drive into the index, resuming the pass in progress unless <paramref name="newPass"/>. Runs on the calling
        /// thread in Windows background mode, holding the drive's walk gate (giving way to folder listings at checkpoints).
        /// The caller holds <c>_rebuildLock</c>. Returns the number of files written.
        /// </summary>
        /// <param name="root">Selftests only: the folder walked instead of the drive root (lower case, no trailing separator).</param>
        /// <param name="roots">The folders walked instead of the drive root (a per-volume index: the user-space folders on the volume,
        /// lower case, no trailing separator, none inside another; letter-free alias paths). One pass walks them in walk order.</param>
        /// <param name="gateDrive">The letter whose walk gate and background mode the walk takes; NUL = <paramref name="driveLetter"/>
        /// (a per-volume index keys its state by a fixed letter and walks under the volume's current letter).</param>
        internal long WalkDriveResumable(char driveLetter, bool newPass, Action<string>? progress, Action<long>? filesSoFar, CancellationToken ct,
            string? root = null, IReadOnlyList<string>? roots = null, char gateDrive = '\0', string? gateKey = null, TimeSpan? budget = null)
        {
            char drive = char.ToUpperInvariant(driveLetter);
            char gate = gateDrive == '\0' ? drive : char.ToUpperInvariant(gateDrive);
            DriveWalkState state = LoadWalkState(_indexPath, drive);
            if (newPass || state.ResumeAfter is null)
            {
                state.ResumeAfter = "";
                SaveWalkState(_indexPath, drive, state);
            }
            string[]? resume = state.ResumeAfter.Length > 0 ? state.ResumeAfter.Split('\\') : null;
            progress?.Invoke(resume is null ? $"{drive}: walking folders (no MFT access)…" : $"{drive}: resuming the folder walk after {state.ResumeAfter}…");

            // an empty index has nothing to replace: the first pass only adds (no delete per folder)
            bool nothingToReplace = Count() == 0;
            // Folders are brought up to date in batches, as a DIFF: one read of what the index holds directly in the batch's folders
            // (each folder a term range minus its subfolders' ranges), then ONE delete by exact path terms of the files gone or
            // changed (size of the change, not of the drive) and the adds of the files new or changed. An unchanged folder costs no
            // write at all. (A delete query per folder - a regex automaton each, held to the commit - took gigabytes and minutes.)
            var batchFolders = new List<string>();
            var batchGone = new List<string>();
            var batchFiles = new List<(string Path, long Ms)>();
            bool wroteSinceCommit = false;
            void FlushBatch()
            {
                if (batchFolders.Count == 0 && batchFiles.Count == 0) return;
                var listed = new Dictionary<string, (string Path, long Ms)>(batchFiles.Count, StringComparer.Ordinal);
                foreach (var f in batchFiles) listed[f.Path.ToLowerInvariant()] = f;
                var gone = new List<string>();
                if (!nothingToReplace && batchFolders.Count > 0)
                {
                    // the batch's folders' own files: ONE term-set lookup on the parent term
                    string own = "{\"type\":\"terms\",\"field\":\"" + FLD_PARENT + "\",\"values\":[" + string.Join(",", batchFolders.Select(JsonString)) + "]}";
                    foreach ((string lowerPath, long ms) in IndexedPathsAndDates(own))
                    {
                        if (listed.TryGetValue(lowerPath, out var now) && now.Ms == ms) listed.Remove(lowerPath);   // unchanged: kept as it is
                        else gone.Add(lowerPath);   // deleted, or changed (re-added below)
                    }
                }
                if (gone.Count > 0) _writer.DeleteQuery(EnginePathTermsQuery(gone));
                if (batchGone.Count > 0)
                {
                    // folders deleted since the last pass: what the index holds under a batch folder outside its current subfolders
                    string goneFolders = batchGone.Count == 1 ? batchGone[0] : "{\"type\":\"bool\",\"should\":[" + string.Join(",", batchGone) + "]}";
                    bool any;
                    using (var probe = _view.Index.Search(goneFolders)) any = probe.Count > 0;
                    if (any) { _writer.DeleteQuery(goneFolders); wroteSinceCommit = true; }
                }
                foreach (var f in listed.Values) _writer.AddDocument(DocumentParts.Of(f.Path, null));
                if (gone.Count > 0 || listed.Count > 0) wroteSinceCommit = true;
                batchFolders.Clear();
                batchGone.Clear();
                batchFiles.Clear();
            }
            long files = 0;
            long sinceCommit = 0;
            DateTime lastCommit = DateTime.UtcNow;
            string? lastDone = null;

            using LocalDriveWalkGate.Hold gateHold = gateKey is not null ? LocalDriveWalkGate.EnterLong(gateKey, ct) : LocalDriveWalkGate.EnterLong(gate, ct);
            // a time-limited walk (a search's catch-up) counts its time from here, once it has the drive: never spent waiting its turn;
            // cut short, it stops at its checkpoint like an unplug and the next one resumes
            using CancellationTokenSource? budgetStop = budget is { } limit ? CancellationTokenSource.CreateLinkedTokenSource(ct) : null;
            if (budgetStop is not null) { budgetStop.CancelAfter(budget!.Value); ct = budgetStop.Token; }
            using (LocalFileIndexDirectoryCrawler.EnterBackgroundMode(gate, progress))
            {
                var pending = new Stack<string>();
                var walkRoots = roots is not null ? roots.ToList() : new List<string> { root ?? char.ToLowerInvariant(drive) + ":" };
                // a folder that cannot be listed keeps what the index holds for it - unless its walk root is gone (the drive was
                // pulled out): then the walk stops with its checkpoint, never going on to "complete" over folders it could not read
                void ThrowIfRootGone(string folder)
                {
                    string? walkRoot = walkRoots.FirstOrDefault(r => LocalVolumes.IsUnderRoot(folder, r));
                    if (walkRoot is not null && !Directory.Exists(walkRoot + "\\"))
                        throw new IOException($"The walk's folder {walkRoot} is no longer reachable (its drive was disconnected?)");
                }
                if (roots is not null)
                {
                    var ordered = roots.ToList();
                    ordered.Sort((a, b) => CompareWalkOrder(a.Split('\\'), b.Split('\\')));
                    for (int i = ordered.Count - 1; i >= 0; i--) pending.Push(ordered[i]);
                }
                else pending.Push(root ?? char.ToLowerInvariant(drive) + ":");
                while (pending.Count > 0)
                {
                    ct.ThrowIfCancellationRequested();
                    string dir = pending.Pop();
                    string[] segments = dir.Split('\\');
                    int order = resume is null ? 1 : CompareWalkOrder(segments, resume);
                    // done before: skip it, and its whole subtree too unless the resume point lies inside it
                    if (order <= 0 && !IsSameOrAncestor(segments, resume!)) continue;

                    FileSystemInfo[]? children = null;
                    try { children = new DirectoryInfo(dir + "\\").GetFileSystemInfos(); }
                    catch (UnauthorizedAccessException) { }
                    catch (System.Security.SecurityException) { }
                    catch (DirectoryNotFoundException) { }
                    catch (IOException) { }
                    if (children is null) { ThrowIfRootGone(dir); continue; }   // unreadable now: what the index holds for it stays
                    string[] lowerNames = Array.ConvertAll(children, c => c.Name.ToLowerInvariant());
                    Array.Sort(lowerNames, children, StringComparer.Ordinal);

                    var subfolders = new List<string>();
                    var ownFiles = new List<(string Path, long Ms)>();
                    foreach (FileSystemInfo child in children)
                    {
                        if ((child.Attributes & FileAttributes.Directory) != 0)
                        {
                            if ((child.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                            if (LocalFileIndexMftCrawler.IsSkippedDirectoryName(child.Name)) continue;
                            subfolders.Add(dir + "\\" + child.Name.ToLowerInvariant());
                        }
                        else if (LocalFileIndexMftCrawler.IsAllowedExtension(child.Name))
                            ownFiles.Add((child.FullName, (long)(child.LastWriteTimeUtc - UnixEpoch).TotalMilliseconds));
                    }

                    if (order > 0)
                    {
                        // one folder replaced as a whole: its delete and its adds land in the same commit (batched below)
                        if (!nothingToReplace)
                        {
                            batchFolders.Add(dir);
                            batchGone.Add(GoneSubfoldersQuery(dir, subfolders));
                        }
                        batchFiles.AddRange(ownFiles);
                        if (batchFolders.Count >= WalkBatchFolders || batchFiles.Count >= WalkBatchFiles) FlushBatch();
                        files += ownFiles.Count;
                        sinceCommit += ownFiles.Count;
                        lastDone = dir;
                        filesSoFar?.Invoke(files);
                    }
                    for (int i = subfolders.Count - 1; i >= 0; i--) pending.Push(subfolders[i]);

                    if (lastDone is not null && (sinceCommit >= WalkCommitEveryFiles || DateTime.UtcNow - lastCommit >= WalkCommitEvery))
                    {
                        FlushBatch();
                        if (wroteSinceCommit) _writer.Commit();   // nothing changed: no commit, no reader reload
                        state.ResumeAfter = lastDone;
                        SaveWalkState(_indexPath, drive, state);
                        if (wroteSinceCommit) _view.RefreshBlocking();
                        wroteSinceCommit = false;
                        sinceCommit = 0;
                        lastCommit = DateTime.UtcNow;
                        gateHold.YieldIfWanted(ct);
                    }
                }
            }

            FlushBatch();
            if (wroteSinceCommit) _writer.Commit();
            state.ResumeAfter = null;
            state.LastCompletedUtcTicks = DateTime.UtcNow.Ticks;
            SaveWalkState(_indexPath, drive, state);
            if (wroteSinceCommit) _view.RefreshBlocking();
            progress?.Invoke($"✓ {drive}: folder walk done ({files:N0} files written)");
            return files;
        }

        /// <summary>The lower-cased path and stored write time (Unix ms) of every document <paramref name="queryJson"/> matches, as of
        /// the last commit (a walk batch's folders: their own files only, a few at a time).</summary>
        private List<(string Path, long Ms)> IndexedPathsAndDates(string queryJson)
        {
            var found = new List<(string, long)>();
            long started = System.Diagnostics.Stopwatch.GetTimestamp();
            // the path and date fast columns: no stored document is decoded
            using var matches = _view.Index.Search(queryJson, "{\"fast\":[\"" + FLD_PATH + "\",\"" + FLD_DATE + "\"]}");
            string[][] paths = matches.Strings(0);
            KitveiHakodesh.Search.DocumentNumbers dates = matches.Numbers(1);
            int dateAt = 0;
            for (int i = 0; i < paths.Length; i++)
            {
                long ms = -1;
                uint count = i < dates.Counts.Length ? dates.Counts[i] : 0;
                if (count > 0) ms = unchecked((long)dates.Values[dateAt]);
                dateAt += (int)count;
                if (paths[i].Length > 0) found.Add((paths[i][0], ms));
            }
            WalkDiffReadTicks += System.Diagnostics.Stopwatch.GetTimestamp() - started;
            return found;
        }

        /// <summary>The documents of these exact paths (one engine operation, a term set: no automaton).</summary>
        internal static string EnginePathTermsQuery(IEnumerable<string> lowerPaths)
            => "{\"type\":\"terms\",\"field\":\"" + FLD_PATH + "\",\"values\":[" + string.Join(",", lowerPaths.Select(JsonString)) + "]}";

        /// <summary>Walk order of two folders (segment by segment, ordinal): below 0 when <paramref name="a"/> is walked first.
        /// A folder comes before everything under it.</summary>
        internal static int CompareWalkOrder(string[] a, string[] b)
        {
            int n = Math.Min(a.Length, b.Length);
            for (int i = 0; i < n; i++)
            {
                int c = string.CompareOrdinal(a[i], b[i]);
                if (c != 0) return c;
            }
            return a.Length.CompareTo(b.Length);
        }

        private static bool IsSameOrAncestor(string[] folder, string[] of)
        {
            if (folder.Length > of.Length) return false;
            for (int i = 0; i < folder.Length; i++)
                if (!string.Equals(folder[i], of[i], StringComparison.Ordinal)) return false;
            return true;
        }

        /// <summary>The documents under folders of <paramref name="lowerFolder"/> that are gone: in its subtree (by the parent term,
        /// a term-dictionary range) but not in one of its <paramref name="lowerSubfolders"/> now (each excluded as a term and a range).</summary>
        internal static string GoneSubfoldersQuery(string lowerFolder, IReadOnlyList<string> lowerSubfolders)
        {
            var sb = new StringBuilder("{\"type\":\"bool\",\"must\":[").Append(FolderRangeQuery(lowerFolder, FLD_PARENT)).Append(']');
            if (lowerSubfolders.Count > 0)
            {
                sb.Append(",\"must_not\":[");
                for (int i = 0; i < lowerSubfolders.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    sb.Append("{\"type\":\"term\",\"field\":\"").Append(FLD_PARENT).Append("\",\"value\":").Append(JsonString(lowerSubfolders[i])).Append("},")
                      .Append(FolderRangeQuery(lowerSubfolders[i], FLD_PARENT));
                }
                sb.Append(']');
            }
            return sb.Append('}').ToString();
        }

        /// <summary>Every path under <paramref name="lowerFolder"/> (lower case, no trailing separator) as a term range: from
        /// "folder\" to "folder\" followed by the highest code point twice (no real path sorts after that and still starts with it).</summary>
        internal static string FolderRangeQuery(string lowerFolder, string field = FLD_PATH)
        {
            string from = lowerFolder + "\\";
            return "{\"type\":\"range\",\"field\":\"" + field + "\",\"min\":" + JsonString(from)
                + ",\"max\":" + JsonString(from + "\U0010FFFF\U0010FFFF") + "}";
        }
    }
}
