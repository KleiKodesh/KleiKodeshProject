// Written before nullable annotations (ported from the DocumentLocator library, which built
// with these warnings suppressed); not annotated yet.
#nullable disable

using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles
{
    /// <summary>
    /// Reads the NTFS USN Change Journal on a single volume since a saved cursor,
    /// yielding only the records that represent file-system changes since the last
    /// time we checked.
    ///
    /// This is the incremental counterpart to LocalFileIndexMftCrawler:
    ///   - LocalFileIndexMftCrawler  : full pass, used when no index exists yet
    ///   - LocalFileIndexUsnJournal  : delta pass, used on every subsequent startup
    ///
    /// Requires the process to run as Administrator (same as LocalFileIndexMftCrawler).
    /// </summary>
    public static class LocalFileIndexUsnJournal
    {
        // ── Win32 ─────────────────────────────────────────────────────────────────

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateFileW(
            string lpFileName, uint dwDesiredAccess, uint dwShareMode,
            IntPtr lpSecurityAttributes, uint dwCreationDisposition,
            uint dwFlagsAndAttributes, IntPtr hTemplateFile);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool DeviceIoControl(
            IntPtr hDevice, uint dwIoControlCode,
            IntPtr lpInBuffer,  uint nInBufferSize,
            IntPtr lpOutBuffer, uint nOutBufferSize,
            out uint lpBytesReturned, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CancelIoEx(IntPtr hFile, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetOverlappedResult(
            IntPtr hFile, IntPtr lpOverlapped, out uint lpNumberOfBytesTransferred, bool bWait);

        private const uint GENERIC_READ               = 0x80000000;
        private const uint FILE_SHARE_READ            = 0x00000001;
        private const uint FILE_SHARE_WRITE           = 0x00000002;
        private const uint OPEN_EXISTING              = 3;
        private const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
        private const uint FILE_FLAG_OVERLAPPED       = 0x40000000;
        private const uint FSCTL_QUERY_USN_JOURNAL    = 0x000900F4;
        private const uint FSCTL_READ_USN_JOURNAL     = 0x000900BB;
        private const int  ERROR_HANDLE_EOF           = 38;
        private const int  ERROR_IO_PENDING           = 997;
        private const int  ERROR_JOURNAL_NOT_ACTIVE   = 1179;
        private const int  ERROR_JOURNAL_ENTRY_DELETED = 1181;  // cursor too old — must full-rebuild
        private static readonly IntPtr INVALID_HANDLE = new IntPtr(-1);

        // USN_REASON flags we care about
        private const uint USN_REASON_FILE_CREATE      = 0x00000100;
        private const uint USN_REASON_FILE_DELETE      = 0x00000200;
        private const uint USN_REASON_RENAME_NEW_NAME  = 0x00002000;
        private const uint USN_REASON_RENAME_OLD_NAME  = 0x00001000;
        private const uint USN_REASON_HARD_LINK_CHANGE = 0x00010000;
        private const uint ReasonMask = USN_REASON_FILE_CREATE | USN_REASON_FILE_DELETE | USN_REASON_RENAME_OLD_NAME
            | USN_REASON_RENAME_NEW_NAME | USN_REASON_HARD_LINK_CHANGE;

        [StructLayout(LayoutKind.Sequential)]
        private struct USN_JOURNAL_DATA
        {
            public ulong UsnJournalID;
            public long  FirstUsn;
            public long  NextUsn;
            public long  LowestValidUsn;
            public long  MaxUsn;
            public ulong MaximumSize;
            public ulong AllocationDelta;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct READ_USN_JOURNAL_DATA
        {
            public long  StartUsn;
            public uint  ReasonMask;
            public uint  ReturnOnlyOnClose;
            public ulong Timeout;
            public ulong BytesToWaitFor;
            public ulong UsnJournalID;
        }

        // ── Public types ──────────────────────────────────────────────────────────

        public enum ChangeReason { Created, Deleted, RenamedOldName, RenamedNewName }

        public struct ChangeRecord
        {
            /// <summary>File Reference Number of the changed entry, whole: with the sequence part, by which a number used again
            /// by a new file is another one.</summary>
            public ulong Frn;
            /// <summary>FRN of the parent directory.</summary>
            public ulong ParentFrn;
            /// <summary>File or directory name (not full path).</summary>
            public string Name;
            public bool   IsDirectory;
            public ChangeReason Reason;
            /// <summary>The record of the creation itself. The later records of the same open file repeat the creation's flag beside
            /// theirs (the journal adds up the reasons until the last close), so those do not tell that it is new.</summary>
            public bool   JustCreated;
            /// <summary>One of the file's several names (hard links) was added or removed; which of the two is not told.</summary>
            public bool   LinkChanged;
        }

        /// <summary>
        /// Snapshot of the journal position, saved to disk after each update.
        /// On next startup, pass this back to <see cref="ReadChanges"/> to get
        /// only the delta.
        /// </summary>
        public struct Cursor
        {
            public ulong JournalId;  // if the journal was recreated, JournalId changes → full rebuild
            public long  NextUsn;    // position to start reading from next time
        }

        // ── Public API ────────────────────────────────────────────────────────────

        /// <summary>
        /// Returns true when the process has sufficient privileges to open the
        /// specified NTFS volume for USN journal access (requires Administrator).
        /// Use this as a cheap pre-flight check before starting a live-update loop —
        /// a non-elevated process should exit the loop silently rather than
        /// triggering error callbacks on every attempt.
        /// </summary>
        public static bool CanOpenVolume(char driveLetter)
        {
            char drive = char.ToUpper(driveLetter);
            IntPtr h = CreateFileW(
                $@"\\.\{drive}:",
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                IntPtr.Zero, OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                IntPtr.Zero);
            if (h == INVALID_HANDLE) return false;
            CloseHandle(h);
            return true;
        }

        /// <summary>
        /// Queries the current journal state and returns a cursor pointing to the
        /// end of the journal (i.e. "no changes yet"). Call this before a full
        /// crawl reads: what changes while it runs is then replayed.
        /// </summary>
        public static Cursor GetCurrentCursor(char driveLetter)
        {
            char drive = char.ToUpper(driveLetter);
            IntPtr hVol = OpenVolume(drive);
            try
            {
                var data = QueryJournal(hVol, drive);
                return new Cursor { JournalId = data.UsnJournalID, NextUsn = data.NextUsn };
            }
            finally { CloseHandle(hVol); }
        }

        /// <summary>
        /// Reads all change records since <paramref name="cursor"/> and advances
        /// the cursor to the current journal end.
        ///
        /// Returns null if the journal has been recreated or the cursor is too old —
        /// the caller must fall back to a full MFT rebuild in that case.
        ///
        /// Because C# iterators cannot have ref parameters, the advanced cursor is
        /// returned via <see cref="ReadChangesResult"/>; call that after enumerating.
        /// </summary>
        public static IEnumerable<ChangeRecord> ReadChanges(
            char driveLetter, Cursor cursor, out ReadChangesResult result)
        {
            result = new ReadChangesResult { Ok = false, AdvancedCursor = cursor };
            var records   = new List<ChangeRecord>();
            var finalResult = new ReadChangesResult { Ok = false, AdvancedCursor = cursor };

            char drive = char.ToUpper(driveLetter);
            IntPtr hVol;
            try { hVol = OpenVolume(drive); }
            catch { result = finalResult; return records; }

            try
            {
                USN_JOURNAL_DATA jd;
                try { jd = QueryJournal(hVol, drive); }
                catch { result = finalResult; return records; }

                if (jd.UsnJournalID != cursor.JournalId)
                {
                    result = finalResult;   // journal recreated — caller must rebuild
                    return records;
                }

                const int BUF = 512 * 1024;
                IntPtr outBuf = Marshal.AllocHGlobal(BUF);
                IntPtr inBuf  = Marshal.AllocHGlobal(Marshal.SizeOf<READ_USN_JOURNAL_DATA>());
                try
                {
                    var req = new READ_USN_JOURNAL_DATA
                    {
                        StartUsn          = cursor.NextUsn,
                        ReasonMask        = LocalFileIndexUsnJournal.ReasonMask,
                        ReturnOnlyOnClose = 0,
                        Timeout           = 0,
                        BytesToWaitFor    = 0,
                        UsnJournalID      = cursor.JournalId
                    };

                    long advancedUsn = cursor.NextUsn;

                    while (true)
                    {
                        Marshal.StructureToPtr(req, inBuf, false);

                        uint bytesOut;
                        bool ok = DeviceIoControl(
                            hVol, FSCTL_READ_USN_JOURNAL,
                            inBuf, (uint)Marshal.SizeOf<READ_USN_JOURNAL_DATA>(),
                            outBuf, BUF, out bytesOut, IntPtr.Zero);

                        if (!ok)
                        {
                            int err = Marshal.GetLastWin32Error();
                            if (err == ERROR_HANDLE_EOF) break;
                            if (err == ERROR_JOURNAL_ENTRY_DELETED)
                            {
                                result = finalResult;  // cursor too old
                                return records;
                            }
                            throw new InvalidOperationException(
                                $"FSCTL_READ_USN_JOURNAL error {err} on {drive}:");
                        }

                        if (bytesOut <= 8) break;

                        advancedUsn   = Marshal.ReadInt64(outBuf, 0);
                        req.StartUsn  = advancedUsn;

                        int offset = 8;
                        while (offset + 60 <= (int)bytesOut)
                        {
                            uint  recLen = (uint)Marshal.ReadInt32(outBuf, offset);
                            if (recLen < 60) break;

                            uint   reason = (uint)Marshal.ReadInt32(outBuf, offset + 40);
                            uint   attrs  = (uint)Marshal.ReadInt32(outBuf, offset + 52);
                            ulong  frn    = (ulong)Marshal.ReadInt64(outBuf, offset + 8);
                            ulong  parent = (ulong)Marshal.ReadInt64(outBuf, offset + 16);
                            short  fnLen  = Marshal.ReadInt16(outBuf, offset + 56);
                            short  fnOff  = Marshal.ReadInt16(outBuf, offset + 58);

                            if (fnLen > 0 && fnOff + fnLen <= (int)recLen)
                            {
                                string name = Marshal.PtrToStringUni(
                                    IntPtr.Add(outBuf, offset + fnOff), fnLen / 2);

                                if (!string.IsNullOrEmpty(name))
                                {
                                    bool isDir = (attrs & 0x10) != 0;
                                    if (isDir || LocalFileIndexMftCrawler.IsAllowedExtension(name))
                                    {
                                        records.Add(RecordOf(frn, parent, name, isDir, reason));
                                    }
                                }
                            }

                            offset += (int)recLen;
                        }
                    }

                    finalResult = new ReadChangesResult
                    {
                        Ok             = true,
                        AdvancedCursor = new Cursor { JournalId = cursor.JournalId, NextUsn = advancedUsn }
                    };
                }
                finally
                {
                    Marshal.FreeHGlobal(inBuf);
                    Marshal.FreeHGlobal(outBuf);
                }
            }
            finally { CloseHandle(hVol); }

            result = finalResult;
            return records;
        }

        /// <summary>Result of a <see cref="ReadChanges"/> call.</summary>
        public struct ReadChangesResult
        {
            /// <summary>True if the journal was readable and the cursor is valid.</summary>
            public bool   Ok;
            /// <summary>Cursor advanced to the end of the records that were read.</summary>
            public Cursor AdvancedCursor;
        }

        /// <summary>Result of a <see cref="WaitForChanges"/> call.</summary>
        public struct WaitResult
        {
            /// <summary>True when new records arrived and the cursor is still valid.
            /// False when the journal was recreated, the cursor is too old, or the
            /// wait was cancelled — caller should rebuild or exit.</summary>
            public bool Ok;
        }

        /// <summary>
        /// Blocks the calling thread (no CPU) until at least one new USN record is available on the specified drive.
        ///
        /// Uses <c>FSCTL_READ_USN_JOURNAL</c> with <c>BytesToWaitFor=1</c>: the kernel holds the request until data arrives; no
        /// polling, no Sleep loop. The request is an overlapped one, so this thread waits for its event or for
        /// <paramref name="ct"/>, whichever comes first, and cancels it itself (CancelIoEx, then GetOverlappedResult waits for
        /// its end). Only this thread closes the handle. A synchronous request cannot be ended by closing its handle from
        /// another thread: on a drive where nothing is written, closing the index hung on that.
        ///
        /// Returns <c>Ok=false</c> on cancellation, journal recreation, or a stale
        /// cursor — the caller must exit the loop or trigger a full rebuild.
        /// </summary>
        public static WaitResult WaitForChanges(char driveLetter, Cursor cursor, CancellationToken ct)
        {
            char drive = char.ToUpper(driveLetter);

            // The journal's identity through a handle of its own: on an overlapped one every request must be overlapped.
            try { if (GetCurrentCursor(drive).JournalId != cursor.JournalId) return new WaitResult { Ok = false }; }
            catch (InvalidOperationException) { return new WaitResult { Ok = false }; }

            IntPtr hVol;
            try { hVol = OpenVolume(drive, FILE_FLAG_OVERLAPPED); }
            catch (InvalidOperationException) { return new WaitResult { Ok = false }; }

            const int BUF = 4096; // minimal — we only need the new USN, not the records
            IntPtr outBuf  = Marshal.AllocHGlobal(BUF);
            IntPtr inBuf   = Marshal.AllocHGlobal(Marshal.SizeOf<READ_USN_JOURNAL_DATA>());
            IntPtr request = Marshal.AllocHGlobal(Marshal.SizeOf<NativeOverlapped>());
            using var done = new ManualResetEvent(false);
            try
            {
                Marshal.StructureToPtr(new READ_USN_JOURNAL_DATA
                {
                    StartUsn          = cursor.NextUsn,
                    ReasonMask        = LocalFileIndexUsnJournal.ReasonMask,
                    ReturnOnlyOnClose = 0,
                    Timeout           = 0,
                    BytesToWaitFor    = 1, // ← the request stays open until ≥1 byte of new data
                    UsnJournalID      = cursor.JournalId,
                }, inBuf, false);
                Marshal.StructureToPtr(new NativeOverlapped { EventHandle = done.SafeWaitHandle.DangerousGetHandle() }, request, false);

                bool ok = DeviceIoControl(
                    hVol, FSCTL_READ_USN_JOURNAL,
                    inBuf,  (uint)Marshal.SizeOf<READ_USN_JOURNAL_DATA>(),
                    outBuf, BUF, out _, request);
                int err = ok ? 0 : Marshal.GetLastWin32Error();

                if (err == ERROR_IO_PENDING)
                {
                    // Cancelled: the request must have ended before its memory is freed and the handle closed. It may
                    // still have ended by itself (CancelIoEx then finds none); the wait below is right for both.
                    if (WaitHandle.WaitAny(new[] { done, ct.WaitHandle }) == 1) CancelIoEx(hVol, request);
                    ok  = GetOverlappedResult(hVol, request, out _, true);
                    err = ok ? 0 : Marshal.GetLastWin32Error();
                }

                if (ct.IsCancellationRequested) return new WaitResult { Ok = false };
                // at the journal's end with no new data yet — harmless; any other error: the cursor is too old, or the
                // journal is gone
                return new WaitResult { Ok = ok || err == ERROR_HANDLE_EOF };
            }
            finally
            {
                Marshal.FreeHGlobal(request);
                Marshal.FreeHGlobal(inBuf);
                Marshal.FreeHGlobal(outBuf);
                CloseHandle(hVol);
            }
        }

        // ── Cursor persistence ────────────────────────────────────────────────────

        /// <summary>
        /// Returns the path where the USN cursor for a given drive is stored,
        /// alongside the index.
        /// </summary>
        public static string CursorPath(string indexPath, char driveLetter)
            => Path.Combine(indexPath, $"usn_cursor_{char.ToUpper(driveLetter)}.bin");

        /// <summary>Written after the position. A cursor without it (or with another) is not used, so the drive is crawled in
        /// full once: before 2, new and renamed files were dropped while the cursor moved past them (issue #461).</summary>
        private const int CursorVersion = 2;

        private const int CursorFileBytes = 8 + 8 + 4;

        /// <summary>What is known of the index at the saved position: one more byte after the version, when there is any.</summary>
        [Flags]
        internal enum CursorState : byte
        {
            /// <summary>The index may hold changes from after the position: a crawl's was taken before it, or a batch was being
            /// written (and nothing says how far it came).</summary>
            None = 0,
            /// <summary>The index holds what the drive had at the position, no more and no less.</summary>
            Exact = 1,
            /// <summary>Files are missing: a folder came from a place that is not indexed and could not be listed, or files went with one that is only online now.</summary>
            CrawlDue = 2,
        }

        /// <summary>Cheap check that a cursor file is one this version saved (an older or a forgotten one is shorter).</summary>
        internal static bool IsCursorFileCurrent(string path) => new FileInfo(path).Length is CursorFileBytes or CursorFileBytes + 1;

        /// <summary>Empties a drive's saved cursor, if it has one: the next build crawls that drive in full.</summary>
        internal static void ForgetCursor(string indexPath, char driveLetter)
        {
            string path = CursorPath(indexPath, driveLetter);
            if (File.Exists(path)) File.WriteAllBytes(path, Array.Empty<byte>());
        }

        internal static void SaveCursor(string indexPath, char driveLetter, Cursor cursor, CursorState state, bool toDisk = false)
        {
            string path = CursorPath(indexPath, driveLetter);
            using (var w = new BinaryWriter(File.Open(path, FileMode.Create, FileAccess.Write)))
            {
                w.Write(cursor.JournalId);
                w.Write(cursor.NextUsn);
                w.Write(CursorVersion);
                if (state != CursorState.None) w.Write((byte)state);
                w.Flush();
                if (toDisk) ((FileStream)w.BaseStream).Flush(flushToDisk: true);
            }
        }

        /// <summary>
        /// Loads the saved cursor. Returns false if no cursor file of this <see cref="CursorVersion"/> exists
        /// (first run — caller should do a full MFT build).
        /// </summary>
        internal static bool TryLoadCursor(string indexPath, char driveLetter, out Cursor cursor, out CursorState state)
        {
            state = CursorState.None;
            string path = CursorPath(indexPath, driveLetter);
            cursor = default;
            if (!File.Exists(path)) return false;
            try
            {
                using (var r = new BinaryReader(File.Open(path, FileMode.Open, FileAccess.Read)))
                {
                    cursor.JournalId = r.ReadUInt64();
                    cursor.NextUsn   = r.ReadInt64();
                    if (r.ReadInt32() != CursorVersion) return false;   // an older file ends here: the read throws
                    int more = r.BaseStream.ReadByte();
                    if (more >= 0) state = (CursorState)more;
                    return true;
                }
            }
            catch { return false; }
        }

        // ── Helpers ───────────────────────────────────────────────────────────────

        private static IntPtr OpenVolume(char drive, uint moreFlags = 0)
        {
            IntPtr h = CreateFileW(
                $@"\\.\{drive}:",
                GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                IntPtr.Zero, OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | moreFlags,
                IntPtr.Zero);

            if (h == INVALID_HANDLE)
                throw new InvalidOperationException(
                    $"Cannot open volume {drive}: (error {Marshal.GetLastWin32Error()}). " +
                    "Run as Administrator.");
            return h;
        }

        private static USN_JOURNAL_DATA QueryJournal(IntPtr hVol, char drive)
        {
            int size = Marshal.SizeOf<USN_JOURNAL_DATA>();
            IntPtr buf = Marshal.AllocHGlobal(size);
            try
            {
                uint bytesOut;
                if (!DeviceIoControl(hVol, FSCTL_QUERY_USN_JOURNAL,
                        IntPtr.Zero, 0, buf, (uint)size, out bytesOut, IntPtr.Zero))
                {
                    int err = Marshal.GetLastWin32Error();
                    if (err == ERROR_JOURNAL_NOT_ACTIVE)
                        throw new InvalidOperationException(
                            $"USN journal is not active on {drive}:. " +
                            "Enable it with: fsutil usn createjournal m=1000 a=100 C:");
                    throw new InvalidOperationException(
                        $"FSCTL_QUERY_USN_JOURNAL error {err} on {drive}:");
                }
                return Marshal.PtrToStructure<USN_JOURNAL_DATA>(buf);
            }
            finally { Marshal.FreeHGlobal(buf); }
        }

        /// <summary>A record by its raw USN reason flags.</summary>
        internal static ChangeRecord RecordOf(ulong frn, ulong parentFrn, string name, bool isDirectory, uint reason) => new()
        {
            Frn = frn,
            ParentFrn = parentFrn,
            Name = name,
            IsDirectory = isDirectory,
            Reason = ReasonFromFlags(reason),
            JustCreated = reason == USN_REASON_FILE_CREATE,
            LinkChanged = (reason & USN_REASON_HARD_LINK_CHANGE) != 0,
        };

        private static ChangeReason ReasonFromFlags(uint reason)
        {
            if ((reason & USN_REASON_FILE_DELETE)     != 0) return ChangeReason.Deleted;
            if ((reason & USN_REASON_RENAME_OLD_NAME) != 0) return ChangeReason.RenamedOldName;
            if ((reason & USN_REASON_RENAME_NEW_NAME) != 0) return ChangeReason.RenamedNewName;
            return ChangeReason.Created;
        }
    }
}
