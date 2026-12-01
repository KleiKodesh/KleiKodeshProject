using System;
using System.Collections.Generic;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Threading;
using ZstdSharp.Unsafe;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// Rebuilds a new file from the old one and a "zstd-patch": a zstd frame made by
    /// <c>zstd --patch-from=OLD NEW</c>, which is decompressed with the OLD file as its reference prefix
    /// (<c>zstd -d --patch-from=OLD</c>). Pure managed: ZstdSharp.Port exposes the C API it ports
    /// (<c>ZSTD_DCtx_refPrefix</c>, <c>ZSTD_d_windowLogMax</c>, <c>ZSTD_d_stableOutBuffer</c>).
    ///
    /// Memory: neither file enters the managed heap. The old file is a read-only memory-mapped view (the
    /// prefix; only the pages the patch refers to are read), and the new file is a writable mapped view of
    /// its final size used as zstd's stable output buffer - so the decoder allocates no window buffer
    /// (a window of ~2 GB otherwise). Pages of both maps are file-backed: the OS writes them out or drops
    /// them as it needs; the process's private memory stays at the decoder state plus one input chunk.
    /// 64-bit only (two views of ~1.7 GB each).
    /// </summary>
    internal static unsafe class SeforimLibraryZstdPatchFrom
    {
        /// <summary>Internal switch: false makes every update take the full download.</summary>
        internal static readonly bool Enabled = true;

        /// <summary>The manifest's compression value this decoder handles.</summary>
        internal const string Compression = "zstd-patch";

        /// <summary>zstd's largest window on 64-bit (--long=31): the old file may be referenced up to 2 GB back.</summary>
        private const int WindowLogMax = 31;

        /// <summary>ZSTD_d_stableOutBuffer is zstd's experimental decoder parameter 2.</summary>
        private const ZSTD_dParameter StableOutBuffer = ZSTD_dParameter.ZSTD_d_experimentalParam2;

        private const int InputChunkBytes = 256 * 1024;

        /// <summary>Writes the file the patch describes to <paramref name="outputPath"/> (created or overwritten).</summary>
        /// <param name="patchParts">The patch file(s), in order; each part's sha256 (when given) is checked as it is read.</param>
        /// <param name="outputSize">The new file's exact size (the manifest's): the frame must fill it, no more, no less.</param>
        /// <param name="onProgress">Bytes of the new file written so far, of <paramref name="outputSize"/>.</param>
        /// <exception cref="InvalidDataException">The patch is damaged, does not fit the old file, or does not produce exactly <paramref name="outputSize"/> bytes.</exception>
        /// <exception cref="NotSupportedException">A 32-bit process, or the decoder refused its settings.</exception>
        public static void Apply(string oldPath, IReadOnlyList<SeforimLibraryArchivePart> patchParts, string outputPath, long outputSize,
            Action<long, long> onProgress, CancellationToken ct)
        {
            if (!Environment.Is64BitProcess) throw new NotSupportedException("Patching a library needs a 64-bit process.");
            if (outputSize <= 0) throw new InvalidDataException("The patch's target size is not positive.");

            using var patch = new SeforimLibraryArchiveExtractor.ConcatenatedPartsStream(patchParts);
            using var oldFile = new FileStream(oldPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            long oldLength = oldFile.Length;
            if (oldLength == 0) throw new InvalidDataException("The installed library file is empty.");
            using var oldMap = MemoryMappedFile.CreateFromFile(oldFile, null, 0, MemoryMappedFileAccess.Read, HandleInheritability.None, leaveOpen: false);
            using var oldView = oldMap.CreateViewAccessor(0, 0, MemoryMappedFileAccess.Read);

            using var newFile = new FileStream(outputPath, FileMode.Create, FileAccess.ReadWrite, FileShare.None);
            newFile.SetLength(outputSize);
            using var newMap = MemoryMappedFile.CreateFromFile(newFile, null, outputSize, MemoryMappedFileAccess.ReadWrite, HandleInheritability.None, leaveOpen: false);
            using var newView = newMap.CreateViewAccessor(0, outputSize, MemoryMappedFileAccess.ReadWrite);

            byte* oldBase = null, newBase = null;
            ZSTD_DCtx_s* dctx = null;
            try
            {
                oldView.SafeMemoryMappedViewHandle.AcquirePointer(ref oldBase);
                newView.SafeMemoryMappedViewHandle.AcquirePointer(ref newBase);
                dctx = Methods.ZSTD_createDCtx();
                if (dctx == null) throw new OutOfMemoryException("The zstd decoder could not be created.");

                RequireSetting(Methods.ZSTD_DCtx_setParameter(dctx, ZSTD_dParameter.ZSTD_d_windowLogMax, WindowLogMax), "windowLogMax");
                RequireSetting(Methods.ZSTD_DCtx_setParameter(dctx, StableOutBuffer, 1), "stableOutBuffer");
                RequireSetting(Methods.ZSTD_DCtx_refPrefix(dctx, oldBase + oldView.PointerOffset, (nuint)oldLength), "refPrefix");

                var output = new ZSTD_outBuffer_s { dst = newBase + newView.PointerOffset, size = (nuint)outputSize, pos = 0 };
                byte[] chunk = new byte[InputChunkBytes];
                bool frameDone = false;
                int read;
                fixed (byte* chunkBase = chunk)
                {
                    while ((read = patch.Read(chunk, 0, chunk.Length)) > 0)
                    {
                        ct.ThrowIfCancellationRequested();
                        if (frameDone) throw new InvalidDataException("The patch has data after its zstd frame.");
                        var input = new ZSTD_inBuffer_s { src = chunkBase, size = (nuint)read, pos = 0 };
                        while (input.pos < input.size)
                        {
                            nuint inBefore = input.pos, outBefore = output.pos;
                            nuint ret = Methods.ZSTD_decompressStream(dctx, &output, &input);
                            if (Methods.ZSTD_isError(ret))
                            {
                                // A damaged part breaks the frame before its end: read the rest so a part that
                                // fails its sha256 is named as such (as the full archive's extractor does).
                                patch.DrainAndVerify();
                                throw new InvalidDataException("The patch does not decode against the installed library: " + Methods.ZSTD_getErrorName(ret));
                            }
                            if (ret == 0)
                            {
                                frameDone = true;
                                if (input.pos < input.size) throw new InvalidDataException("The patch has data after its zstd frame.");
                                break;
                            }
                            if (input.pos == inBefore && output.pos == outBefore)
                                throw new InvalidDataException("The patch's output does not fit the size the manifest gives.");
                        }
                        onProgress((long)output.pos, outputSize);
                    }
                }
                // The last part's sha256 is checked only once it is read to its end.
                patch.DrainAndVerify();
                if (!frameDone) throw new InvalidDataException("The patch ends before its zstd frame does (truncated).");
                if ((long)output.pos != outputSize)
                    throw new InvalidDataException("The patch produced " + (long)output.pos + " bytes; the manifest says " + outputSize + ".");
            }
            finally
            {
                if (dctx != null) Methods.ZSTD_freeDCtx(dctx);
                if (newBase != null) newView.SafeMemoryMappedViewHandle.ReleasePointer();
                if (oldBase != null) oldView.SafeMemoryMappedViewHandle.ReleasePointer();
            }
        }

        private static void RequireSetting(nuint ret, string what)
        {
            if (Methods.ZSTD_isError(ret))
                throw new NotSupportedException("The zstd decoder refused " + what + ": " + Methods.ZSTD_getErrorName(ret));
        }
    }
}
