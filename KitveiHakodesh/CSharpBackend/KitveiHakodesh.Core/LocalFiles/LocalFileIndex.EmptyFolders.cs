#nullable enable
using System.Runtime.InteropServices;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles
{
    // Which folders surely hold no file the app opens: the open-file dialog leaves them out.
    public sealed partial class LocalFileIndex
    {
        /// <summary>Changes reach the index within moments, or after a day's walk on a drive without a journal: a folder changed since is not judged.</summary>
        private static readonly TimeSpan JudgedAfter = TimeSpan.FromDays(1);

        /// <summary>
        /// Of these subfolders of <paramref name="folder"/>, the ones with no indexed file anywhere under them - and only where the index is
        /// sure to know: the drive was read whole, and no folder on the way is one the crawl does not enter. One term lookup a folder.
        /// (An .xml is not in the index: a folder whose only documents are Word .xml files counts as empty.)
        /// </summary>
        public List<string> FoldersWithoutFiles(string folder, IReadOnlyList<string> names)
        {
            var none = new List<string>();
            folder = folder.Replace('/', '\\').TrimEnd('\\') + "\\";
            if (names.Count == 0 || TestIndexFolder != null || folder.Length < 3 || folder[1] != ':' || !IsWhollyIndexed(folder[0]) || !IsEntered(folder)) return none;
            var candidates = names.Where(name => name.Length > 0 && name.IndexOfAny(new[] { '\\', '/' }) < 0 && !LocalFileIndexMftCrawler.IsSkippedDirectoryName(name)).ToList();
            foreach (string name in _view.WithoutPathsUnder(folder, candidates))
            {
                try
                {
                    var info = new DirectoryInfo(folder + name);
                    if (info.Exists && !IsLinkOrCloud(info.FullName) && DateTime.UtcNow - info.LastWriteTimeUtc > JudgedAfter && DateTime.UtcNow - info.CreationTimeUtc > JudgedAfter) none.Add(name);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }   // not known: shown
            }
            return none;
        }

        /// <summary>The drive had a whole pass, and no folder of it waits for another.</summary>
        private bool IsWhollyIndexed(char letter)
        {
            if (!LocalFileIndexMftCrawler.GetNtfsDrives().Any(drive => char.ToUpperInvariant(drive.Name[0]) == char.ToUpperInvariant(letter))) return false;
            return LocalFileIndexUsnJournal.TryLoadCursor(_indexPath, letter, out _, out var state)
                ? !state.HasFlag(LocalFileIndexUsnJournal.CursorState.CrawlDue)
                : LoadWalkState(_indexPath, letter).LastCompletedUtcTicks > 0;
        }

        /// <summary>The crawl enters every folder down to this one (its path ends with a separator).</summary>
        private static bool IsEntered(string folder)
        {
            if (LocalFileIndexMftCrawler.IsInSkippedDirectory(folder + "_")) return false;
            try
            {
                for (var at = new DirectoryInfo(folder); at.Parent != null; at = at.Parent)
                    if (IsLinkOrCloud(at.FullName)) return false;
                return true;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return false; }
        }

        /// <summary>0 = as it was, 1 = OneDrive's folders look like ordinary ones (what Windows gives a program that does not ask), 2 = as they are.</summary>
        [DllImport("ntdll.dll")] private static extern sbyte RtlSetThreadPlaceholderCompatibilityMode(sbyte mode);

        internal static bool IsLinkOrCloud(string path)
        {
            const FileAttributes RecallOnOpen = (FileAttributes)0x00040000, RecallOnDataAccess = (FileAttributes)0x00400000;
            sbyte before = RtlSetThreadPlaceholderCompatibilityMode(2);
            FileAttributes attributes;
            try { attributes = File.GetAttributes(path); }
            finally { if (before >= 0) RtlSetThreadPlaceholderCompatibilityMode(before); }
            return (attributes & (FileAttributes.ReparsePoint | FileAttributes.Offline | RecallOnOpen | RecallOnDataAccess)) != 0;
        }
    }
}
