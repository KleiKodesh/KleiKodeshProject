using System;

namespace FtsLib.Indexing
{
    /// <summary>
    /// Thrown when an index directory cannot be updated now: another process holds the engine's
    /// update lock on it (an update, a merge, or a build in another program sharing the folder),
    /// or another build of this process is running on it. Nothing was changed; searches go on
    /// over the current index. Retry later.
    /// </summary>
    public sealed class IndexWriteLockException : Exception
    {
        public IndexWriteLockException(string indexPath)
            : base($"Another process is already writing to the index directory: {indexPath}") { }

        /// <param name="indexPath">The index directory.</param>
        /// <param name="reason">Why, as the engine said it (names the program holding the lock).</param>
        /// <param name="inner">The engine's busy error, when there is one.</param>
        public IndexWriteLockException(string indexPath, string reason, Exception inner = null)
            : base($"The index directory is being updated elsewhere: {indexPath} ({reason})", inner) { }
    }
}
