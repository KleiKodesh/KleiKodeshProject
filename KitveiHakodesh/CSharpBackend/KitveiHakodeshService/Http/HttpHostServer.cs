using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodeshService.Diagnostics;
using KitveiHakodeshService.Ipc;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshService.Http;

/// <summary>
/// Loopback HTTP host — a SECOND transport in front of the shared <see cref="Dispatcher"/>,
/// added alongside the named pipe (<see cref="PipeServer"/>) without replacing it. It exists so
/// a BROWSER (which cannot speak named pipes) can reach the service directly over
/// http://127.0.0.1:&lt;port&gt; with the exact same MessagePack {op,args} envelope the pipe carries.
///
/// The port is OS-assigned (bind to port 0 → a guaranteed-free ephemeral port; each spawned
/// instance gets its own) and is handed to the spawner ONLY over the private named pipe
/// (the <c>getHttpPort</c> op via <see cref="HttpHostState"/>). It is deliberately never written
/// to a file or printed to stdout — a discovery file would leak the endpoint machine-wide.
///
/// Bound to 127.0.0.1 ONLY (never a routable address): loopback is exempt from the Windows
/// firewall and needs no URL-ACL/admin, so it works where http.sys/HttpListener or an opened
/// port would be blocked. See <see cref="HttpProtocol"/> for why we hand-roll HTTP.
///
///   POST /rpc         → one request → one buffered MessagePack response.
///   POST /rpc-stream  → many pushed frames (FTS results, index progress), each a
///                       [4-byte LE length][envelope] frame inside chunked encoding —
///                       identical framing to the pipe so the client's frame splitter is shared.
///   OPTIONS *         → CORS preflight (the dev app is a cross-origin localhost page).
/// </summary>
public sealed class HttpHostServer(
    Dispatcher dispatcher, HttpHostState state, LocalFileGrants localFileGrants,
    IdleMemoryTrimmer trimmer, KitveiHakodeshService.SeforimDb.FullTextSearchService fts,
    KitveiHakodeshService.Catalog.CatalogTocSearchService catalogToc,
    KitveiHakodeshService.LocalFiles.LocalFileIndexService localFiles,
    global::KitveiHakodesh.Core.FastDocView.FastDocViewOpenDocuments fastDocViewDocuments,
    global::KitveiHakodesh.Core.WebsiteIcons.WebsiteIconCache websiteIcons,
    ILogger<HttpHostServer> logger) : BackgroundService
{
    private TcpListener? _listener;

    private (string, string)[] DiagComponents() =>
    [
        ("catalog TOC index", catalogToc.DescribeResidentState()),
        ("full-text search", fts.DescribeResidentState()),
        ("local-file index", localFiles.DescribeResidentState()),
    ];

    private static readonly bool DiagTrimEnabled =
        Environment.GetEnvironmentVariable("KHS_DIAG_TRIM") is "1" or "true";

    // Loopback TCP is reachable by any local process before the bearer token is checked, so the
    // pre-auth phase is bounded in both directions: a cap on how many sockets can sit in a handler
    // at once, and a deadline on how long one may take to finish sending its request. Without them
    // a single local process can hold this service (which idles at ~1 MB) open indefinitely.
    private const int MaxConcurrentConnections = 128;
    private const int RequestReadTimeoutMs = 15_000;
    private int _activeConnections;

    // The per-instance token's UTF-8 bytes, precomputed for the fixed-time comparison below.
    private readonly byte[] _tokenBytes = Encoding.UTF8.GetBytes(state.Token);

    /// <summary>True when the request carries OUR instance's bearer token. Fixed-time
    /// comparison so the check can't be turned into a byte-at-a-time timing oracle.
    /// This is the security boundary of the loopback host: loopback TCP is reachable by any
    /// local process (and, via CORS-passing requests, by web pages), but only a caller that
    /// received the token over the ACL'd named pipe can use the data endpoints.</summary>
    private bool TokenValid(HttpProtocol.Request req)
    {
        if (string.IsNullOrEmpty(req.Token)) return false;
        byte[] presented = Encoding.UTF8.GetBytes(req.Token);
        return CryptographicOperations.FixedTimeEquals(presented, _tokenBytes);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Port 0 → the OS assigns a free ephemeral port (availability-based, no TOCTOU race).
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start(backlog: 128);
        _listener = listener;

        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        state.SetPort(port); // hand it back over the pipe via getHttpPort — never a file
        logger.LogInformation("KitveiHakodesh HTTP host listening on http://127.0.0.1:{Port}", port);

        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                Socket socket;
                try { socket = await listener.AcceptSocketAsync(stoppingToken); }
                catch (OperationCanceledException) { break; }
                catch (Exception ex) { logger.LogError(ex, "HTTP accept error"); continue; }

                // Refuse rather than queue when the in-flight cap is reached: the caller sees a
                // closed connection immediately instead of us holding an unbounded backlog.
                if (Interlocked.Increment(ref _activeConnections) > MaxConcurrentConnections)
                {
                    Interlocked.Decrement(ref _activeConnections);
                    logger.LogDebug("HTTP connection refused: {Max} already in flight", MaxConcurrentConnections);
                    try { socket.Dispose(); } catch (Exception swallowed) { HandledErrorLog.Report("HttpHostServer.ExecuteAsync", swallowed); /* already gone */ }
                    continue;
                }

                // Detach: one connection = one request/response, so the accept loop never blocks.
                _ = HandleAsync(socket, stoppingToken);
            }
        }
        finally
        {
            try { listener.Stop(); } catch (Exception swallowed) { HandledErrorLog.Report("HttpHostServer.ExecuteAsync", swallowed); /* stopping */ }
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        try { _listener?.Stop(); } catch (Exception swallowed) { HandledErrorLog.Report("HttpHostServer.StopAsync", swallowed); /* ignore */ }
        await base.StopAsync(cancellationToken);
    }

    private async Task HandleAsync(Socket socket, CancellationToken ct)
    {
        try { await HandleCoreAsync(socket, ct); }
        // Nothing here may throw past this point: the slot must come back even if the peer
        // vanished before we could wrap the socket in a stream, or the count leaks for good.
        catch (Exception ex) { logger.LogDebug(ex, "HTTP connection setup failed"); }
        finally { Interlocked.Decrement(ref _activeConnections); }
    }

    private async Task HandleCoreAsync(Socket socket, CancellationToken ct)
    {
        using (socket)
        await using (var stream = new NetworkStream(socket, ownsSocket: false))
        {
            try
            {
                // The whole request-READ phase runs under a deadline (the response phase does not:
                // /rpc-stream legitimately stays open for a long search). A peer that sends partial
                // headers, or dribbles a body, is cut loose instead of parking a handler forever.
                using var readCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                readCts.CancelAfter(RequestReadTimeoutMs);

                var req = await HttpProtocol.ReadHeadAsync(stream, readCts.Token);
                if (req is null) return;

                if (req.Method == "OPTIONS")
                {
                    await HttpProtocol.WritePreflightAsync(stream, req.Origin, ct);
                    return;
                }

        // GET /file/<handle> is gated by an unguessable CAPABILITY handle (minted only
                // via the token-gated openLocalFile op), not by the bearer token — so pdf.js can
                // range-fetch it with no header. The handle proves prior authentication; an
                // unknown handle is a plain 404. The endpoint NEVER accepts a raw path; the
                // handle rides in the PATH (hex, URL-safe) so it survives the pdf.js viewer's
                // file= param round-trip without query-string re-encoding.
                //
                // Two URL forms:
                //   GET /file/<fileHandle>                    — single-file grant (PDF etc.)
                //   GET /file/<folderHandle>/<relative/path>  — folder grant (HTML + siblings)
                if (req.Method == "GET" && req.Path.StartsWith("/file/", StringComparison.Ordinal))
                {
                    await ServeFileAsync(stream, req, ct);
                    return;
                }

                // GET /fast-doc-view-picture/<documentId>/<pictureId> - one picture of an open FastDocView
                // document, for a plain <img> (loading="lazy": the browser asks only for pictures it shows).
                // Gated like /file: the document id is a 128-bit random id minted only by the token-gated
                // fastDocViewOpen op, so it is the capability; the picture id is resolved by the library
                // against that document's own pictures only (never a path). Unknown = a plain 404.
                if (req.Method == "GET" && req.Path.StartsWith(FastDocViewPicturePrefix, StringComparison.Ordinal))
                {
                    await ServeFastDocViewPictureAsync(stream, req, ct);
                    return;
                }

                // GET /website-icon?url=<icon address> - a Websites-page icon from Core's disk cache, for a
                // plain <img>. Tokenless like the picture route: Core only fetches http(s) image responses
                // (2 MB cap) from PUBLIC internet addresses only (no localhost / LAN), and keeps at most 200.
                // Unknown = a plain 404.
                if (req.Method == "GET" && req.Path.StartsWith(WebsiteIconPath, StringComparison.Ordinal))
                {
                    await ServeWebsiteIconAsync(stream, req, ct);
                    return;
                }

                // GET /khs-diag — plain-text memory report (numbers only; see MemoryDiagnostics).
                // GET /khs-diag/trim — trim first, then report. Deliberately not an RPC op:
                // it must not touch the idle clock it reports on. /trim forces work (GCs, index
                // close) on a tokenless GET any web page could fire, so it only exists when
                // KHS_DIAG_TRIM=1 (dev measurement); otherwise it is a plain report.
                if (req.Method == "GET" && req.Path is "/khs-diag" or "/khs-diag/trim")
                {
                    string report = "";
                    if (req.Path == "/khs-diag/trim" && DiagTrimEnabled)
                    {
                        report = MemoryDiagnostics.Report(fts.IsBusy, catalogToc.IsBusy, DiagComponents()) + "\n== after trim ==\n";
                        trimmer.TrimNow();
                    }
                    report += MemoryDiagnostics.Report(fts.IsBusy, catalogToc.IsBusy, DiagComponents());
                    await HttpProtocol.WriteBufferedAsync(stream, 200, "OK", "text/plain; charset=utf-8",
                        Encoding.UTF8.GetBytes(report), req.Origin, ct);
                    return;
                }

                if (req.Method != "POST")
                {
                    await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
                    return;
                }

                // Bearer-token gate for EVERY data endpoint. Checked before the request body is
                // even READ off the wire, so an unauthenticated caller can neither run an op, nor
                // learn which ops exist, nor make us allocate its declared Content-Length.
                // 401 leaks nothing (the envelope stays opaque).
                if (!TokenValid(req))
                {
                    await HttpProtocol.WriteStatusAsync(stream, 401, "Unauthorized", req.Origin, ct);
                    return;
                }

                // Authorized: now it is safe to take the body.
                await HttpProtocol.ReadBodyAsync(req, stream, readCts.Token);

                if (req.Path == "/rpc-stream")
                {
                    await HandleStreamAsync(stream, req, ct);
                    return;
                }

                if (req.Path == "/rpc")
                {
                    byte[] resp = await dispatcher.DispatchAsync(req.Body, ct);
                    await HttpProtocol.WriteBufferedAsync(stream, 200, "OK", "application/octet-stream", resp, req.Origin, ct);
                    return;
                }

                await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
            }
            catch (OperationCanceledException swallowed) { HandledErrorLog.Report("HttpHostServer.HandleCoreAsync", swallowed); /* service stopping */ }
            catch (Exception ex)
            {
                // A client abort (tab closed, search superseded) surfaces as a broken socket —
                // normal, so log at debug rather than error.
                logger.LogDebug(ex, "HTTP client handler ended");
            }
        }
    }

    /// <summary>Streaming op: the dispatcher pushes many envelope frames; each is wrapped in the
    /// same 4-byte-LE frame the pipe uses, then written as one chunk. The chunked header is sent
    /// lazily on the first frame. A write throwing (client gone) propagates up and cancels the op,
    /// exactly like a broken pipe does on the named-pipe path.</summary>
    private async Task HandleStreamAsync(NetworkStream stream, HttpProtocol.Request req, CancellationToken ct)
    {
        bool headerSent = false;

        async Task WriteFrame(byte[] envelope)
        {
            if (!headerSent)
            {
                await HttpProtocol.WriteChunkedHeaderAsync(stream, "application/octet-stream", req.Origin, ct);
                headerSent = true;
            }
            byte[] framed = new byte[4 + envelope.Length];
            BinaryPrimitives.WriteInt32LittleEndian(framed, envelope.Length);
            envelope.CopyTo(framed, 4);
            await HttpProtocol.WriteChunkAsync(stream, framed, ct);
        }

        bool streamed = await dispatcher.TryDispatchStreamAsync(req.Body, WriteFrame, ct);
        if (streamed)
        {
            if (!headerSent)
                await HttpProtocol.WriteChunkedHeaderAsync(stream, "application/octet-stream", req.Origin, ct);
            await HttpProtocol.WriteFinalChunkAsync(stream, ct);
        }
        else
        {
            // Not a streaming op — answer it as a normal single response (defensive; the client
            // only posts stream ops here).
            byte[] resp = await dispatcher.DispatchAsync(req.Body, ct);
            await HttpProtocol.WriteBufferedAsync(stream, 200, "OK", "application/octet-stream", resp, req.Origin, ct);
        }
    }

    /// <summary>Serve a previously-authorized local file by its capability handle, honoring the
    /// Range header. Two URL forms are handled:
    ///   • /file/&lt;fileHandle&gt;                    — single-file grant (PDF, converted Word)
    ///   • /file/&lt;folderHandle&gt;/relative/path    — folder grant (HTML entry point + any sibling)
    /// The file is opened read/shared and streamed in 64 KB slices. An unknown handle or a
    /// vanished file is a plain 404.</summary>
    private async Task ServeFileAsync(NetworkStream stream, HttpProtocol.Request req, CancellationToken ct)
    {
        // Strip the "/file/" prefix and any query string, then split into handle + optional relative path.
        string tail = req.Path["/file/".Length..];
        int q = tail.IndexOf('?');
        if (q >= 0) tail = tail[..q];

        // The handle is always the first path segment (hex, no slashes).
        int slash = tail.IndexOf('/');
        string handle = slash >= 0 ? tail[..slash] : tail;
        // The relative path arrives percent-encoded (a browser encodes spaces and any non-ASCII
        // in a sibling asset's filename - the common case for the Otzaria addin pages this grant
        // exists for), and the request line was read as ASCII. Decode before touching the disk,
        // or those assets 404 on a name that never existed. Traversal introduced by decoding is
        // still caught downstream: TryResolveFolder re-canonicalizes and enforces the root.
        string relativePath = slash >= 0 ? UnescapePath(tail[(slash + 1)..]) : "";

        string path;
        if (!string.IsNullOrEmpty(relativePath))
        {
            // Folder grant: resolve handle + relative path, rejecting any traversal attempt.
            if (!localFileGrants.TryResolveFolder(handle, relativePath, out path))
            {
                await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
                return;
            }
        }
        else
        {
            // Single-file grant.
            if (!localFileGrants.TryResolve(handle, out path))
            {
                await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
                return;
            }
        }

        FileStream fs;
        long length;
        try
        {
            fs = new FileStream(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete, 64 * 1024, useAsync: true);
            length = fs.Length;
        }
        catch
        {
            await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
            return;
        }

        await using (fs)
        {
            string contentType = await ContentTypeForAsync(path, fs, ct);
            (long start, long end)? range = ParseRange(req.Range, length);
            if (range is (long s, long e))
            {
                long count = e - s + 1;
                await HttpProtocol.WriteFileHeadAsync(stream, 206, "Partial Content", contentType,
                    count, $"bytes {s}-{e}/{length}", req.Origin, ct);
                fs.Seek(s, SeekOrigin.Begin);
                await CopyExactAsync(fs, stream, count, ct);
            }
            else
            {
                await HttpProtocol.WriteFileHeadAsync(stream, 200, "OK", contentType, length, null, req.Origin, ct);
                await CopyExactAsync(fs, stream, length, ct);
            }
        }
    }

    private const string WebsiteIconPath = "/website-icon?url=";

    /// <summary>One website icon (see the route above). The browser keeps it a day too.</summary>
    private async Task ServeWebsiteIconAsync(NetworkStream stream, HttpProtocol.Request req, CancellationToken ct)
    {
        string url = UnescapePath(req.Path[WebsiteIconPath.Length..]);
        global::KitveiHakodesh.Core.WebsiteIcons.WebsiteIcon? icon = null;
        try { icon = await websiteIcons.GetAsync(url, ct); }
        catch (Exception ex) when (ex is not OperationCanceledException) { logger.LogDebug(ex, "Website icon not served"); }
        if (icon is null)
        {
            await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
            return;
        }
        await HttpProtocol.WriteBufferedAsync(stream, 200, "OK", icon.ContentType, icon.Bytes, req.Origin, ct,
            cacheControl: "private, max-age=86400");
    }

    private const string FastDocViewPicturePrefix = "/fast-doc-view-picture/";

    /// <summary>One FastDocView picture (see the route above); 404 for an unknown document or picture, or a changed file.</summary>
    private async Task ServeFastDocViewPictureAsync(NetworkStream stream, HttpProtocol.Request req, CancellationToken ct)
    {
        string tail = req.Path[FastDocViewPicturePrefix.Length..];
        int query = tail.IndexOf('?');
        if (query >= 0) tail = tail[..query];
        int slash = tail.IndexOf('/');
        global::KitveiHakodesh.Core.FastDocView.FastDocViewPicture? picture = null;
        if (slash > 0)
        {
            try { picture = fastDocViewDocuments.Picture(UnescapePath(tail[..slash]), UnescapePath(tail[(slash + 1)..])); }
            catch (Exception ex) { logger.LogDebug(ex, "FastDocView picture not served"); }
        }
        if (picture is null)
        {
            await HttpProtocol.WriteStatusAsync(stream, 404, "Not Found", req.Origin, ct);
            return;
        }
        await HttpProtocol.WriteBufferedAsync(stream, 200, "OK", picture.ContentType, picture.Bytes, req.Origin, ct);
    }

    /// <summary>Percent-decode one URL path (UTF-8 escapes). Malformed input is served as-is so a
    /// weird name is a 404 rather than an exception.</summary>
    private static string UnescapePath(string path)
    {
        if (!path.Contains('%')) return path;
        try { return Uri.UnescapeDataString(path); }
        catch { return path; }
    }

    private static async Task CopyExactAsync(Stream src, Stream dst, long count, CancellationToken ct)
    {
        byte[] buf = new byte[64 * 1024];
        long remaining = count;
        while (remaining > 0)
        {
            int want = (int)Math.Min(buf.Length, remaining);
            int n = await src.ReadAsync(buf.AsMemory(0, want), ct);
            if (n <= 0) break;
            await dst.WriteAsync(buf.AsMemory(0, n), ct);
            remaining -= n;
        }
        await dst.FlushAsync(ct);
    }

    /// <summary>Parse a single-range "bytes=start-end" / "bytes=start-" / "bytes=-suffix"
    /// header against the file length. Returns null (→ serve the whole file) if absent or
    /// unsatisfiable.</summary>
    private static (long start, long end)? ParseRange(string? header, long length)
    {
        if (string.IsNullOrEmpty(header) || length <= 0 ||
            !header.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
            return null;

        string spec = header["bytes=".Length..].Trim();
        int dash = spec.IndexOf('-');
        if (dash < 0) return null;
        string a = spec[..dash].Trim(), b = spec[(dash + 1)..].Trim();

        long start, end;
        if (a.Length == 0)
        {
            if (!long.TryParse(b, out long suffix) || suffix <= 0) return null;
            start = Math.Max(0, length - suffix);
            end = length - 1;
        }
        else
        {
            if (!long.TryParse(a, out start) || start < 0 || start >= length) return null;
            if (b.Length == 0) end = length - 1;
            else if (!long.TryParse(b, out end)) return null;
            if (end >= length) end = length - 1;
            if (end < start) return null;
        }
        return (start, end);
    }

    /// <summary>Content type for a served file (Core's LocalFileContentTypes - the same answer
    /// the WebView2 host gives). Text types need a head of the bytes for the charset; a prefix
    /// is enough and bounds the work for large files. Leaves <paramref name="fs"/> rewound.</summary>
    private static async Task<string> ContentTypeForAsync(string path, FileStream fs, CancellationToken ct)
    {
        if (!LocalFileContentTypes.IsText(path)) return LocalFileContentTypes.For(path, null, false);

        byte[] head = new byte[Math.Min(64 * 1024, fs.Length)];
        int read = 0;
        while (read < head.Length)
        {
            int n = await fs.ReadAsync(head.AsMemory(read, head.Length - read), ct);
            if (n <= 0) break;
            read += n;
        }
        fs.Seek(0, SeekOrigin.Begin);
        if (read < head.Length) Array.Resize(ref head, read);
        return LocalFileContentTypes.For(path, head, truncated: read < fs.Length);
    }
}
