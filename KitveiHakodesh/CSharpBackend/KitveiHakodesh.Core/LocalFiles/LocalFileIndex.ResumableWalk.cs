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
        internal long WalkDriveResumable(char driveLetter, bool newPass, Action<string>? progress, Action<long>? filesSoFar, CancellationToken ct,
            string? root = null)
        {
            char drive = char.ToUpperInvariant(driveLetter);
            DriveWalkState state = LoadWalkState(_indexPath, drive);
            if (newPass || state.ResumeAfter is null)
            {
                state.ResumeAfter = "";
                SaveWalkState(_indexPath, drive, state);
            }
            string[]? resume = state.ResumeAfter.Length > 0 ? state.ResumeAfter.Split('\\') : null;
            progress?.Invoke(resume is null ? $"{drive}: walking folders (no MFT access)…" : $"{drive}: resuming the folder walk after {state.ResumeAfter}…");

            long files = 0;
            long sinceCommit = 0;
            DateTime lastCommit = DateTime.UtcNow;
            string? lastDone = null;

            using LocalDriveWalkGate.Hold gate = LocalDriveWalkGate.EnterLong(drive, ct);
            using (LocalFileIndexDirectoryCrawler.EnterBackgroundMode(drive, progress))
            {
                var pending = new Stack<string>();
                pending.Push(root ?? char.ToLowerInvariant(drive) + ":");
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
                    if (children is null) continue;   // unreadable now: what the index holds for it stays
                    string[] lowerNames = Array.ConvertAll(children, c => c.Name.ToLowerInvariant());
                    Array.Sort(lowerNames, children, StringComparer.Ordinal);

                    var subfolders = new List<string>();
                    var ownFiles = new List<string>();
                    foreach (FileSystemInfo child in children)
                    {
                        if ((child.Attributes & FileAttributes.Directory) != 0)
                        {
                            if ((child.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                            if (LocalFileIndexMftCrawler.IsSkippedDirectoryName(child.Name)) continue;
                            subfolders.Add(dir + "\\" + child.Name.ToLowerInvariant());
                        }
                        else if (LocalFileIndexMftCrawler.IsAllowedExtension(child.Name))
                            ownFiles.Add(child.FullName);
                    }

                    if (order > 0)
                    {
                        // one folder replaced as a whole: the delete and its adds land in the same commit
                        _writer.DeleteQuery(FolderOwnDocumentsQuery(dir, subfolders));
                        foreach (string file in ownFiles) _writer.AddDocument(DocumentParts.Of(file, null));
                        files += ownFiles.Count;
                        sinceCommit += ownFiles.Count;
                        lastDone = dir;
                        filesSoFar?.Invoke(files);
                    }
                    for (int i = subfolders.Count - 1; i >= 0; i--) pending.Push(subfolders[i]);

                    if (lastDone is not null && (sinceCommit >= WalkCommitEveryFiles || DateTime.UtcNow - lastCommit >= WalkCommitEvery))
                    {
                        _writer.Commit();
                        state.ResumeAfter = lastDone;
                        SaveWalkState(_indexPath, drive, state);
                        _view.RefreshBlocking();
                        sinceCommit = 0;
                        lastCommit = DateTime.UtcNow;
                        gate.YieldIfWanted(ct);
                    }
                }
            }

            _writer.Commit();
            state.ResumeAfter = null;
            state.LastCompletedUtcTicks = DateTime.UtcNow.Ticks;
            SaveWalkState(_indexPath, drive, state);
            _view.RefreshBlocking();
            progress?.Invoke($"✓ {drive}: folder walk done ({files:N0} files written)");
            return files;
        }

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

        /// <summary>The documents a folder's walk replaces: everything under it that is not under one of its current subfolders
        /// (its own files, and folders deleted since).</summary>
        internal static string FolderOwnDocumentsQuery(string lowerFolder, IReadOnlyList<string> lowerSubfolders)
        {
            string under = "{\"type\":\"prefix\",\"field\":\"" + FLD_PATH + "\",\"value\":" + JsonString(lowerFolder + "\\") + "}";
            if (lowerSubfolders.Count == 0) return under;
            var sb = new StringBuilder("{\"type\":\"bool\",\"must\":[").Append(under).Append("],\"must_not\":[");
            for (int i = 0; i < lowerSubfolders.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\"type\":\"prefix\",\"field\":\"").Append(FLD_PATH).Append("\",\"value\":").Append(JsonString(lowerSubfolders[i] + "\\")).Append('}');
            }
            return sb.Append("]}").ToString();
        }
    }
}
