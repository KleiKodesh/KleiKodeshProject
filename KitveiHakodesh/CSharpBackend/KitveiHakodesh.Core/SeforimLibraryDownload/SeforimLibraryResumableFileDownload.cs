using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// Fetches one release asset into a .part file that survives the process: if the process
    /// stops, the next run continues from the bytes already on disk instead of starting over.
    ///
    /// Resuming uses an HTTP Range request guarded by If-Range with the ETag saved in the
    /// <see cref="SeforimLibraryDownloadResumeRecord"/>. GitHub's asset host (verified
    /// 2026-10-26) answers 206 with Content-Range and a strong ETag. If the file changed
    /// upstream, the server ignores the range and sends the whole file with 200 — the part is
    /// then truncated and refilled, never appended to.
    ///
    /// A dropped connection mid-file is retried here with the bytes kept. Only when every
    /// retry fails does the exception reach the caller, and the part still stays for the next run.
    ///
    /// Big files are fetched as <see cref="ParallelConnections"/> range requests at once, each
    /// writing its own <see cref="ChunkBytes"/> slice of a preallocated file; finished slices are
    /// listed in the record, so a restart fetches only the missing ones. One connection to
    /// GitHub's asset host gave ~43 Mbit/s, six ~73 Mbit/s (measured 2026-12-20). A server that
    /// will not answer a range with 206 and a strong ETag gets the single-stream path.
    /// </summary>
    public sealed class SeforimLibraryResumableFileDownload
    {
        private const int CopyBufferBytes = 1 << 20;
        private const int MaxAttempts = 6;
        private const long ChunkBytes = 8L << 20;
        private const int ParallelConnections = 6;

        /// <summary>No byte for this long means the connection is dead, whatever TCP thinks.</summary>
        private static readonly TimeSpan StallTimeout = TimeSpan.FromSeconds(60);

        private readonly HttpClient _http;

        public SeforimLibraryResumableFileDownload(HttpClient http)
        {
            _http = http ?? throw new ArgumentNullException(nameof(http));
        }

        /// <summary>Downloads <paramref name="asset"/> into <paramref name="partPath"/> until it
        /// holds exactly <see cref="SeforimLibraryReleaseAsset.Size"/> bytes.</summary>
        /// <param name="onProgress">Bytes on disk so far, of the asset's size. Called often; throttle in the caller.</param>
        public async Task DownloadAsync(
            string releaseTag,
            SeforimLibraryReleaseAsset asset,
            string partPath,
            string resumeRecordPath,
            Action<long, long> onProgress,
            CancellationToken cancellationToken)
        {
            var record = SeforimLibraryDownloadResumeRecord.Load(resumeRecordPath);
            if (record == null || !record.Describes(releaseTag, asset))
            {
                DeleteIfExists(partPath);
                record = new SeforimLibraryDownloadResumeRecord
                {
                    ReleaseTag = releaseTag,
                    AssetName = asset.Name,
                    Size = asset.Size,
                    Sha256 = asset.Sha256,
                };
                record.Save(resumeRecordPath);
            }
            else if (record.Sha256 == null && asset.Sha256 != null)
            {
                // A sha256 learned since the part was started: kept, so a later run without one still matches it.
                record.Sha256 = asset.Sha256;
                record.Save(resumeRecordPath);
            }

            if (asset.Size >= 2 * ChunkBytes
                && await TryDownloadChunkedAsync(releaseTag, asset, partPath, record, resumeRecordPath, onProgress, cancellationToken)
                    .ConfigureAwait(false))
                return;

            if (record.DoneChunks != null)
            {
                // A preallocated chunked part: its length is not a prefix, so it cannot stream on.
                DeleteIfExists(partPath);
                record.DoneChunks = null;
                record.ChunkBytes = 0;
                record.ETag = null;
                record.Save(resumeRecordPath);
            }

            for (int attempt = 1; ; attempt++)
            {
                long onDisk = LengthOf(partPath);
                onProgress(onDisk, asset.Size);
                if (onDisk == asset.Size) return;
                if (onDisk > asset.Size)
                {
                    // More bytes than the asset has: not this file. Start over.
                    DeleteIfExists(partPath);
                    continue;
                }

                try
                {
                    await FetchRemainderAsync(asset, partPath, onDisk, record, resumeRecordPath, onProgress, cancellationToken)
                        .ConfigureAwait(false);
                }
                catch (Exception ex) when (attempt < MaxAttempts && IsTransient(ex, cancellationToken))
                {
                    await Task.Delay(TimeSpan.FromSeconds(Math.Min(30, 2 << attempt)), cancellationToken).ConfigureAwait(false);
                }
            }
        }

        private async Task FetchRemainderAsync(
            SeforimLibraryReleaseAsset asset,
            string partPath,
            long onDisk,
            SeforimLibraryDownloadResumeRecord record,
            string resumeRecordPath,
            Action<long, long> onProgress,
            CancellationToken cancellationToken)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, asset.DownloadUrl);
            bool resuming = onDisk > 0 && record.ETag != null;
            if (resuming)
            {
                request.Headers.Range = new RangeHeaderValue(onDisk, null);
                request.Headers.IfRange = new RangeConditionHeaderValue(EntityTagHeaderValue.Parse(record.ETag!));
            }

            using var stall = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            stall.CancelAfter(StallTimeout);
            using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, stall.Token)
                .ConfigureAwait(false);

            if (response.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
            {
                // The range is past the end: the part is not a prefix of this file.
                DeleteIfExists(partPath);
                throw new HttpRequestException("416 on resume; restarting from zero");
            }
            response.EnsureSuccessStatusCode();

            bool appending = resuming && response.StatusCode == HttpStatusCode.PartialContent;
            if (!appending)
            {
                // A full body — first fetch, a part with no ETag to guard it, or the file
                // changed upstream. Whatever is on disk is not a prefix of it.
                onDisk = 0;
                string? etag = response.Headers.ETag is { IsWeak: false } strong ? strong.ToString() : null;
                if (!string.Equals(record.ETag, etag, StringComparison.Ordinal))
                {
                    record.ETag = etag;
                    record.Save(resumeRecordPath);
                }
            }

            using var source = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
            using var destination = new FileStream(
                partPath, appending ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.Read,
                CopyBufferBytes, FileOptions.SequentialScan);

            byte[] buffer = new byte[CopyBufferBytes];
            long written = onDisk;
            while (true)
            {
                stall.CancelAfter(StallTimeout);
                int read = await source.ReadAsync(buffer, 0, buffer.Length, stall.Token).ConfigureAwait(false);
                if (read == 0) break;
                await destination.WriteAsync(buffer, 0, read, cancellationToken).ConfigureAwait(false);
                written += read;
                onProgress(written, asset.Size);
            }
        }

        /// <summary>The parallel path. False (nothing changed on disk) when the server cannot do
        /// guarded ranges - then the caller streams the file in one piece.</summary>
        private async Task<bool> TryDownloadChunkedAsync(
            string releaseTag,
            SeforimLibraryReleaseAsset asset,
            string partPath,
            SeforimLibraryDownloadResumeRecord record,
            string resumeRecordPath,
            Action<long, long> onProgress,
            CancellationToken cancellationToken)
        {
            for (int restart = 0; ; restart++)
            {
                string? etag = await ProbeRangeETagAsync(asset, record.DoneChunks is { Count: > 0 }, cancellationToken)
                    .ConfigureAwait(false);
                if (etag == null) return false;

                int chunkCount = (int)((asset.Size + ChunkBytes - 1) / ChunkBytes);
                bool sameFile = string.Equals(record.ETag, etag, StringComparison.Ordinal);
                if (record.ChunkBytes != ChunkBytes || record.DoneChunks == null || !sameFile)
                {
                    // A single-stream part of the same file keeps its whole leading chunks.
                    long prefix = sameFile && record.DoneChunks == null ? Math.Min(LengthOf(partPath), asset.Size) : 0;
                    if (prefix == 0) DeleteIfExists(partPath);
                    record.ETag = etag;
                    record.ChunkBytes = ChunkBytes;
                    record.DoneChunks = new List<int>();
                    for (int i = 0; i < prefix / ChunkBytes; i++) record.DoneChunks.Add(i);
                    record.Save(resumeRecordPath);
                }

                using (var file = new FileStream(partPath, FileMode.OpenOrCreate, FileAccess.Write, FileShare.ReadWrite))
                    if (file.Length != asset.Size) file.SetLength(asset.Size);

                var done = new HashSet<int>(record.DoneChunks);
                var pending = new Queue<int>();
                for (int i = 0; i < chunkCount; i++) if (!done.Contains(i)) pending.Enqueue(i);

                object gate = new object();
                long received = done.Sum(i => ChunkLength(i, asset.Size));
                onProgress(received, asset.Size);

                void Report(long delta)
                {
                    lock (gate)
                    {
                        received += delta;
                        onProgress(received, asset.Size);
                    }
                }

                async Task WorkerAsync(CancellationToken token)
                {
                    while (true)
                    {
                        int index;
                        lock (gate)
                        {
                            if (pending.Count == 0) return;
                            index = pending.Dequeue();
                        }
                        await FetchChunkAsync(asset, partPath, etag, index, Report, token).ConfigureAwait(false);
                        lock (gate)
                        {
                            record.DoneChunks!.Add(index);
                            record.Save(resumeRecordPath);
                        }
                    }
                }

                using var stopAll = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                var workers = Enumerable.Range(0, Math.Min(ParallelConnections, Math.Max(1, pending.Count)))
                    .Select(_ => Task.Run(async () =>
                    {
                        try { await WorkerAsync(stopAll.Token).ConfigureAwait(false); }
                        catch { stopAll.Cancel(); throw; }
                    }))
                    .ToArray();
                try
                {
                    await Task.WhenAll(workers).ConfigureAwait(false);
                    return true;
                }
                catch when (restart == 0 && !cancellationToken.IsCancellationRequested
                    && workers.Any(w => w.Exception?.InnerException is FileChangedUpstreamException))
                {
                    // The file was replaced mid-download: its slices do not belong together. Start over once.
                    record.DoneChunks = null;
                    record.ETag = null;
                    DeleteIfExists(partPath);
                    record.Save(resumeRecordPath);
                }
                catch when (!cancellationToken.IsCancellationRequested)
                {
                    // Report the worker's own error, not the cancel it caused in the others.
                    var errors = workers.Select(w => w.Exception?.InnerException).Where(e => e != null).ToList();
                    var error = errors.FirstOrDefault(e => e is not OperationCanceledException) ?? errors.FirstOrDefault();
                    if (error == null) throw;
                    System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(error).Throw();
                    throw;
                }
            }
        }

        /// <summary>The strong ETag of a 206 answer to a one-byte range, or null when the server
        /// cannot serve guarded ranges of this exact file.</summary>
        /// <param name="keepsSlices">Slices are already written: a server that stays busy or answers with an error (an
        /// expired link, 403 / 404) fails the download, the part kept for the next try, instead of falling back to one
        /// stream, which would throw those slices away. Only a server that truly cannot serve guarded ranges of this
        /// file (a whole body, another size, no strong ETag) still falls back.</param>
        private async Task<string?> ProbeRangeETagAsync(SeforimLibraryReleaseAsset asset, bool keepsSlices, CancellationToken cancellationToken)
        {
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    using var request = new HttpRequestMessage(HttpMethod.Get, asset.DownloadUrl);
                    request.Headers.Range = new RangeHeaderValue(0, 0);
                    using var stall = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    stall.CancelAfter(StallTimeout);
                    using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, stall.Token)
                        .ConfigureAwait(false);
                    // A busy or failing server says nothing about ranges: tried again, so a resumable part is not
                    // thrown away for the one-stream path.
                    if (IsRetryStatus(response.StatusCode))
                    {
                        if (attempt >= MaxAttempts && !keepsSlices) return null;
                        throw new HttpRequestException($"range probe: {(int)response.StatusCode}", null, response.StatusCode);
                    }
                    if (keepsSlices && !response.IsSuccessStatusCode)
                        throw new HttpRequestException($"range probe: {(int)response.StatusCode}", null, response.StatusCode);
                    if (response.StatusCode != HttpStatusCode.PartialContent) return null;
                    if (response.Content.Headers.ContentRange?.Length != asset.Size) return null;
                    return response.Headers.ETag is { IsWeak: false } strong ? strong.ToString() : null;
                }
                catch (Exception ex) when (attempt < MaxAttempts && IsTransient(ex, cancellationToken))
                {
                    await Task.Delay(TimeSpan.FromSeconds(Math.Min(30, 2 << attempt)), cancellationToken).ConfigureAwait(false);
                }
            }
        }

        /// <summary>Writes slice <paramref name="index"/> at its offset, retrying from the byte the
        /// connection dropped at.</summary>
        private async Task FetchChunkAsync(
            SeforimLibraryReleaseAsset asset, string partPath, string etag, int index,
            Action<long> report, CancellationToken cancellationToken)
        {
            long start = index * ChunkBytes;
            long end = start + ChunkLength(index, asset.Size);
            long position = start;
            byte[] buffer = new byte[CopyBufferBytes];
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    using var request = new HttpRequestMessage(HttpMethod.Get, asset.DownloadUrl);
                    request.Headers.Range = new RangeHeaderValue(position, end - 1);
                    request.Headers.IfRange = new RangeConditionHeaderValue(EntityTagHeaderValue.Parse(etag));
                    using var stall = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    stall.CancelAfter(StallTimeout);
                    using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, stall.Token)
                        .ConfigureAwait(false);
                    if (response.StatusCode == HttpStatusCode.OK) throw new FileChangedUpstreamException();
                    response.EnsureSuccessStatusCode();
                    if (response.StatusCode != HttpStatusCode.PartialContent || response.Content.Headers.ContentRange?.From != position)
                        throw new FileChangedUpstreamException();

                    using var source = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
                    using var destination = new FileStream(partPath, FileMode.Open, FileAccess.Write, FileShare.ReadWrite,
                        CopyBufferBytes, FileOptions.None);
                    destination.Position = position;
                    while (position < end)
                    {
                        stall.CancelAfter(StallTimeout);
                        int read = await source.ReadAsync(buffer, 0, (int)Math.Min(buffer.Length, end - position), stall.Token)
                            .ConfigureAwait(false);
                        if (read == 0) throw new HttpRequestException("Range body ended early");
                        await destination.WriteAsync(buffer, 0, read, cancellationToken).ConfigureAwait(false);
                        position += read;
                        report(read);
                    }
                    await destination.FlushAsync(cancellationToken).ConfigureAwait(false);
                    return;
                }
                catch (Exception ex) when (attempt < MaxAttempts && IsTransient(ex, cancellationToken))
                {
                    await Task.Delay(TimeSpan.FromSeconds(Math.Min(30, 2 << attempt)), cancellationToken).ConfigureAwait(false);
                }
            }
        }

        private static long ChunkLength(int index, long size) => Math.Min(ChunkBytes, size - index * ChunkBytes);

        /// <summary>A range answered with the whole file or another range: the file was replaced.</summary>
        private sealed class FileChangedUpstreamException : Exception
        {
            public FileChangedUpstreamException() : base("The file changed on the server during the download") { }
        }

        /// <summary>Worth another try with the bytes kept: the network, or our own stall timer —
        /// never the user's cancel, and never a disk error.</summary>
        private static bool IsTransient(Exception ex, CancellationToken userCancel) =>
            ex is HttpRequestException
            || (ex is OperationCanceledException && !userCancel.IsCancellationRequested)
            || (ex is IOException && ex.InnerException is System.Net.Sockets.SocketException);

        private static bool IsRetryStatus(HttpStatusCode status) =>
            status is HttpStatusCode.InternalServerError or HttpStatusCode.BadGateway or HttpStatusCode.ServiceUnavailable
                or HttpStatusCode.GatewayTimeout or HttpStatusCode.RequestTimeout or HttpStatusCode.TooManyRequests;

        private static long LengthOf(string path)
        {
            var file = new FileInfo(path);
            return file.Exists ? file.Length : 0;
        }

        private static void DeleteIfExists(string path)
        {
            if (File.Exists(path)) File.Delete(path);
        }
    }
}
