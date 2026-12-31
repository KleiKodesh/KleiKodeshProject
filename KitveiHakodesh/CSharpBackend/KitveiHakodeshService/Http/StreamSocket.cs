using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Net.WebSockets;
using KitveiHakodeshService.Ipc;

namespace KitveiHakodeshService.Http;

/// <summary>
/// All of a dev page's streaming ops over ONE WebSocket. A browser opens at most six HTTP/1.1
/// connections to a host, and a stream that waits for changes never gives its own back: with one
/// connection per stream, six open streams left every ordinary call waiting forever.
///
/// Every message is binary: [1 byte kind][4-byte LE stream id][payload]. The page picks the ids.
///   page → service: Open (payload: the MessagePack {op,args} request), Cancel, Ack (payload: 4-byte LE count).
///   service → page: Frame (payload: one {ok,result} envelope), End.
///
/// Browsers put no backpressure on a WebSocket, so each stream may have only <see cref="FrameWindow"/>
/// frames the page has not consumed yet (as the hosted app's ServiceRpcRelay); Ack returns credits.
/// </summary>
internal sealed class StreamSocket(WebSocket socket, Dispatcher dispatcher, ILogger logger)
{
    private const byte Open = 1, Cancel = 2, Ack = 3;
    private const byte Frame = 1, End = 2;
    private const int HeaderBytes = 5;
    private const int FrameWindow = 32;
    private const int MaxMessageBytes = 64 * 1024 * 1024;

    private sealed class OpenStream(CancellationTokenSource cancel)
    {
        public CancellationTokenSource Cancel { get; } = cancel;
        public SemaphoreSlim Credits { get; } = new(FrameWindow);
        public Task Work { get; set; } = Task.CompletedTask;
    }

    private readonly ConcurrentDictionary<int, OpenStream> _streams = new();
    private readonly SemaphoreSlim _sending = new(1, 1);

    /// <summary>Serves the socket until the page closes it or the service stops; every stream still open then is cancelled.</summary>
    public async Task RunAsync(CancellationToken stopping)
    {
        using var connection = CancellationTokenSource.CreateLinkedTokenSource(stopping);
        try
        {
            while (await ReceiveAsync(connection.Token) is { } message)
                Handle(message, connection.Token);
        }
        catch (Exception ex) when (ex is WebSocketException or IOException or OperationCanceledException)
        {
            // The page went away, or the service is stopping.
        }
        finally
        {
            connection.Cancel();
            await Task.WhenAll(_streams.Values.Select(s => s.Work));
        }
    }

    /// <summary>One whole message, or null when the page closed the socket.</summary>
    private async Task<byte[]?> ReceiveAsync(CancellationToken ct)
    {
        byte[] part = new byte[8192];
        using var message = new MemoryStream();
        while (true)
        {
            var got = await socket.ReceiveAsync(part.AsMemory(), ct);
            if (got.MessageType == WebSocketMessageType.Close) return null;
            message.Write(part, 0, got.Count);
            if (message.Length > MaxMessageBytes) throw new IOException("WebSocket message too large");
            if (got.EndOfMessage) return message.ToArray();
        }
    }

    private void Handle(byte[] message, CancellationToken connection)
    {
        if (message.Length < HeaderBytes) throw new IOException("Malformed stream message");
        int id = BinaryPrimitives.ReadInt32LittleEndian(message.AsSpan(1));
        switch (message[0])
        {
            case Open:
                var opened = new OpenStream(CancellationTokenSource.CreateLinkedTokenSource(connection));
                if (!_streams.TryAdd(id, opened)) throw new IOException($"Stream id {id} is already open");
                // Off this loop: the ops run synchronously up to their first wait.
                opened.Work = Task.Run(() => RunStreamAsync(id, opened, message[HeaderBytes..], connection), CancellationToken.None);
                break;
            // A stream that ended meanwhile is no longer listed: nothing to do.
            case Cancel:
                if (_streams.TryGetValue(id, out var cancelled))
                    try { cancelled.Cancel.Cancel(); } catch (ObjectDisposedException) { /* ended just now */ }
                break;
            case Ack:
                if (message.Length < HeaderBytes + 4) throw new IOException("Malformed stream ack");
                int count = BinaryPrimitives.ReadInt32LittleEndian(message.AsSpan(HeaderBytes));
                if (count > 0 && _streams.TryGetValue(id, out var acked)) acked.Credits.Release(count);
                break;
            default:
                throw new IOException($"Unknown stream message kind {message[0]}");
        }
    }

    private async Task RunStreamAsync(int id, OpenStream stream, byte[] request, CancellationToken connection)
    {
        CancellationToken ct = stream.Cancel.Token;
        try
        {
            async Task WriteFrame(byte[] envelope)
            {
                await stream.Credits.WaitAsync(ct);
                await SendAsync(Frame, id, envelope, connection);
            }

            // Not a streaming op: its one answer is the stream's one frame.
            if (!await dispatcher.TryDispatchStreamAsync(request, WriteFrame, ct))
                await WriteFrame(await dispatcher.DispatchAsync(request, ct));
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { /* cancelled, or the page went away */ }
        catch (IOException) { /* the page went away */ }
        catch (Exception ex)
        {
            // Told to the page: a failed stream must not look like one that ended.
            logger.LogError(ex, "stream {Id} failed", id);
            await SendLastAsync(Frame, RpcResponse.Err("stream", ex));
        }

        // Listed until End is out, so that the teardown waits for it; the page never uses an id twice.
        await SendLastAsync(End, []);
        _streams.TryRemove(id, out _);
        stream.Cancel.Dispose();

        async Task SendLastAsync(byte kind, byte[] payload)
        {
            try { await SendAsync(kind, id, payload, connection); }
            catch (Exception ex) when (ex is OperationCanceledException or IOException) { /* the page went away */ }
        }
    }

    /// <summary>Sends one message; a WebSocket takes one send at a time. The token is the CONNECTION's, never a
    /// stream's: cancelling a send under way aborts the whole socket, and every other stream with it.</summary>
    private async Task SendAsync(byte kind, int id, byte[] payload, CancellationToken connection)
    {
        byte[] message = new byte[HeaderBytes + payload.Length];
        message[0] = kind;
        BinaryPrimitives.WriteInt32LittleEndian(message.AsSpan(1), id);
        payload.CopyTo(message, HeaderBytes);

        await _sending.WaitAsync(connection);
        try { await socket.SendAsync(message.AsMemory(), WebSocketMessageType.Binary, true, connection); }
        // As a broken pipe, which the dispatcher knows as "the client has gone".
        catch (WebSocketException ex) { throw new IOException("The page closed the stream socket", ex); }
        finally { _sending.Release(); }
    }
}
