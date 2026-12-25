using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Threading;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.OtzariaIndex;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The extra libraries beside OTZARIA'S index: this app's own small index of the extra libraries only, in
    /// Otzaria's format (the same options and documents as Otzaria's builder writes: each line laid out with its
    /// footnotes, <see cref="OtzariaIndexBuilder.BookLineDocuments"/>), attached to Otzaria's index as a PEER
    /// (<see cref="SeforimIndex.AttachPeers"/>): one search over both, one stream in position order. Otzaria's
    /// index is never written; the main library is never indexed twice.
    ///
    /// Ids are the extra libraries' lifted ids (<see cref="SeforimDbLibraryId"/>, as the composite corpus
    /// serves them). Positions follow Otzaria's: from <see cref="BaseFor"/> on (Otzaria's line count rounded up,
    /// with room for its library to grow), each library in slot order, its books in its catalog order. So the
    /// extra libraries' hits come after the main library's. When Otzaria's index outgrows the base, or the set of
    /// extra libraries or one of their files changes, the index is built again (<see cref="Stamp"/> in its
    /// payload). The folder is beside the app: the app's own index folder's sibling.
    /// </summary>
    internal static class OtzariaExtrasIndex
    {
        /// <summary>Positions kept free after Otzaria's lines (its library growing) before a rebuild.</summary>
        private const int PositionBlock = 1 << 20;

        /// <summary>The folder beside the app's own index folder.</summary>
        public static string FolderFor(string ownIndexPath) =>
            Path.Combine(Path.GetDirectoryName(Path.GetFullPath(ownIndexPath)) ?? "", Path.GetFileName(ownIndexPath.TrimEnd('\\', '/')) + "-OtzariaExtras");

        /// <summary>The first position of the extra libraries for an Otzaria index of <paramref name="otzariaLines"/>
        /// lines: past them, rounded up to a block, plus one block of room.</summary>
        public static long BaseFor(long otzariaLines) => (otzariaLines / PositionBlock + 2) * PositionBlock;

        /// <summary>The payload of a finished build: the base and the extra libraries' set and files.</summary>
        public static string Stamp(long basePosition, IReadOnlyList<SeforimDbAdditionalLibrary> libraries) =>
            "khs-otzaria-extras|base=" + basePosition.ToString(CultureInfo.InvariantCulture) + SeforimDbFtsLibrarySet.StampSuffix(libraries);

        /// <summary>Otzaria's index still fits below the built base and the payload is the current stamp.</summary>
        public static bool IsCurrent(string folder, string otzariaFolder, IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
        {
            try
            {
                if (!File.Exists(Path.Combine(folder, "meta.json"))) return false;
                long otzariaLines;
                using (var otzaria = SeforimIndex.OpenReadOnly(otzariaFolder)) otzariaLines = otzaria.GetInfo().NumLines;
                using var index = SeforimIndex.OpenReadOnly(folder);
                string? payload = index.GetInfo().Payload;
                if (payload == null) return false;
                long builtBase = BaseOf(payload);
                return builtBase >= BaseFor(0) && otzariaLines < builtBase && payload == Stamp(builtBase, libraries);
            }
            catch (SeforimEngineException) { return false; }
            catch (IOException) { return false; }
        }

        /// <summary>The folder holds a finished build (its payload is written with the last line).</summary>
        public static bool IsBuilt(string folder)
        {
            try
            {
                if (!File.Exists(Path.Combine(folder, "meta.json"))) return false;
                using var index = SeforimIndex.OpenReadOnly(folder);
                string? payload = index.GetInfo().Payload;
                return payload != null && BaseOf(payload) >= 0;
            }
            catch (SeforimEngineException) { return false; }
            catch (IOException) { return false; }
        }

        /// <summary>A build cancelled after its last commit: its merge into one segment and its sidecar, which the
        /// read-only searching handle never makes. False: there was nothing to finish.</summary>
        public static bool FinishMerge(string folder, CancellationToken ct)
        {
            using (var built = SeforimIndex.OpenReadOnly(folder)) if (built.HasFmSidecar) return false;
            using var index = SeforimIndex.Open(folder);
            using (var w = index.OpenWriter()) w.MergeAndClose(ct);
            return index.BuildFmSidecar(ct);
        }

        /// <summary>The extra libraries are gone: their index folder is deleted, under its update lock (no other step
        /// of this app or another copy writes it meanwhile). The searching handle has let go of it first. The lock's
        /// own file goes last, once the lock is released.</summary>
        public static void Remove(string folder, CancellationToken ct)
        {
            if (!Directory.Exists(folder)) return;
            using (OtzariaIndexBuilder.TakeUpdateLockWaiting(folder, SeforimDbFtsEngine.UpdateOwner, ct))
            {
                foreach (string file in Directory.GetFiles(folder))
                    if (!Path.GetFileName(file).EndsWith(".lock", StringComparison.Ordinal)) File.Delete(file);
                foreach (string sub in Directory.GetDirectories(folder)) Directory.Delete(sub, true);
            }
            Directory.Delete(folder, true);
        }

        private static long BaseOf(string payload)
        {
            const string key = "|base=";
            int at = payload.IndexOf(key, StringComparison.Ordinal);
            if (at < 0) return -1;
            int start = at + key.Length, end = start;
            while (end < payload.Length && char.IsAsciiDigit(payload[end])) end++;
            return long.TryParse(payload.AsSpan(start, end - start), NumberStyles.None, CultureInfo.InvariantCulture, out long v) ? v : -1;
        }

        /// <summary>Builds the folder afresh (the engine's create empties it) from the extra libraries, positions from
        /// the base Otzaria's index asks for now. The searching handle must have let go of it first. Returns the lines
        /// that could not be read (indexed empty, or a note left out), as the main library's build does.</summary>
        public static IReadOnlyList<OtzariaSkippedLine> Build(string folder, string otzariaFolder, IReadOnlyList<SeforimDbAdditionalLibrary> libraries,
            IProgress<OtzariaBuildProgress>? progress, CancellationToken ct)
        {
            long otzariaLines;
            using (var otzaria = SeforimIndex.OpenReadOnly(otzariaFolder)) otzariaLines = otzaria.GetInfo().NumLines;
            long basePosition = BaseFor(otzariaLines);
            Directory.CreateDirectory(folder);
            var skipped = new List<OtzariaSkippedLine>();
            var index = SeforimIndex.Create(folder, OtzariaIndexFormat.Options());
            bool committed = false;
            try
            {
                var w = index.OpenWriter();
                long position = basePosition;
                try
                {
                    progress?.Report(new OtzariaBuildProgress("extras", 0, 0, "extra libraries"));
                    var keys = new OtzariaIndexBuilder.ScopeKeys();
                    foreach (var library in libraries)
                    {
                        if (SeforimDbQueries.ProbeLibraryFile(library.Path) != null) continue;   // served as absent, as the composite corpus does
                        using var db = new OtzariaSeforimSource(library.Path);
                        foreach (long book in db.CatalogBookOrder())
                        {
                            if (SeforimDbNoteIds.IsVirtual(book) || book < 0 || book >= SeforimDbLibraryId.SmallIdBand) continue;
                            ct.ThrowIfCancellationRequested();
                            foreach (var doc in OtzariaIndexBuilder.BookLineDocuments(db, book, 0, skipped))
                            {
                                if (doc.LineId < 0 || doc.LineId > SeforimDbLibraryId.MaxLargeLocalId) continue;
                                var d = doc;
                                d.LineId = SeforimDbLibraryId.ToGlobalLarge(library.Slot, doc.LineId);
                                d.BookId = SeforimDbLibraryId.ToGlobalSmall(library.Slot, (int)doc.BookId);
                                d.Position = position++;
                                d.ScopeKey = keys.Next(d);
                                w.Add(d);
                            }
                        }
                    }
                    w.Commit(Stamp(basePosition, libraries));
                    committed = true;
                }
                catch
                {
                    try { w.Rollback(); } catch (SeforimEngineException) { }
                    w.Dispose();
                    throw;
                }
                using (w)
                {
                    progress?.Report(new OtzariaBuildProgress("merging", 0, 0, "extra libraries"));
                    w.MergeAndClose(ct);
                }
                index.BuildFmSidecar(ct);
                progress?.Report(new OtzariaBuildProgress("extras", position - basePosition, position - basePosition, "extra libraries"));
            }
            catch (OperationCanceledException) when (committed)
            {
                // cancelled in the merge or the sidecar build: every line is committed and searchable (FinishMerge)
                index.Dispose();
                throw;
            }
            catch
            {
                index.Dispose();
                // what was built is dropped: no payload, so it reads as not built
                try { SeforimIndex.Create(folder, OtzariaIndexFormat.Options()).Dispose(); } catch (SeforimEngineException) { }
                throw;
            }
            index.Dispose();
            return skipped;
        }
    }
}
