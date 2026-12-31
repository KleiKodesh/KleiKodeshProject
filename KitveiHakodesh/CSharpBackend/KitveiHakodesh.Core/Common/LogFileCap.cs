using System;
using System.IO;

namespace KitveiHakodesh.Core.Common
{
    /// <summary>
    /// Keeps a log of the app from growing for as long as the app is installed: past <see cref="MaxBytes"/> only its newest
    /// half stays. Linked into FtsLib too, which Core references and so cannot reference Core.
    /// </summary>
    internal static class LogFileCap
    {
        internal const int MaxBytes = 2 * 1024 * 1024;

        /// <summary>Called after each line, under the log's own lock.</summary>
        internal static void Apply(string path)
        {
            if (new FileInfo(path).Length <= MaxBytes) return;
            byte[] kept = new byte[MaxBytes / 2];
            int read = 0;
            using (var log = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                log.Seek(-kept.Length, SeekOrigin.End);
                int got;
                while (read < kept.Length && (got = log.Read(kept, read, kept.Length - read)) > 0) read += got;
            }
            int from = Array.IndexOf(kept, (byte)'\n', 0, read) + 1; // from a whole line on
            using (var log = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read))
                log.Write(kept, from, read - from);
        }
    }
}
