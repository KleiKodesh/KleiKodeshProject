using MessagePack;
using MessagePack.Resolvers;

namespace KitveiHakodeshService.Ipc;

/// <summary>
/// Source-generated MessagePack resolver for every RPC DTO (AOT-safe — no reflection).
/// The generator emits a formatter for each [MessagePackObject] type; StandardResolver
/// supplies the AOT-safe primitive/collection formatters. This is the compact binary
/// replacement for System.Text.Json on the dev↔service channel — smaller payloads and
/// faster encode/decode than JSON, which matters most for the large FTS result sets.
/// </summary>
[GeneratedMessagePackResolver]
internal partial class KhsMsgPackResolver;

internal static class MsgPack
{
    public static readonly MessagePackSerializerOptions Options =
        MessagePackSerializerOptions.Standard.WithResolver(
            CompositeResolver.Create(KhsMsgPackResolver.Instance, global::KitveiHakodesh.Core.CoreMessagePackResolver.Instance, StandardResolver.Instance));

    /// <summary>Serialize a DTO to MessagePack bytes.</summary>
    public static byte[] Ser<T>(T value) => MessagePackSerializer.Serialize(value, Options);

    /// <summary>Serialize a bare list result (a top-level msgpack array). Native AOT cannot build
    /// StandardResolver's List&lt;T&gt; formatter (it is made by reflection: "No parameterless
    /// constructor ... ListFormatter`1"), so the formatter is created here directly; the element
    /// type's formatter still comes from the generated resolvers. Same bytes as Ser.</summary>
    public static byte[] SerList<T>(List<T> value)
    {
        var buffer = new System.Buffers.ArrayBufferWriter<byte>();
        var writer = new MessagePackWriter(buffer);
        new MessagePack.Formatters.ListFormatter<T>().Serialize(ref writer, value, Options);
        writer.Flush();
        return buffer.WrittenSpan.ToArray();
    }

    /// <summary>Deserialize a DTO from MessagePack bytes (null/empty → default new()).</summary>
    public static T De<T>(byte[]? bytes) where T : new()
        => bytes is null || bytes.Length == 0
            ? new T()
            : MessagePackSerializer.Deserialize<T>(bytes, Options) ?? new T();
}

/// <summary>Response envelope: { ok, result?, error? }. <c>Result</c> is the msgpack bytes
/// of the op's result DTO (nested bin) so the envelope needs no generic type — AOT-friendly.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class RpcEnvelope
{
    public bool Ok { get; set; }
    public byte[]? Result { get; set; }
    public string? Error { get; set; }
    /// <summary>Full C# failure (exception ToString, with op name) — the client prints it to
    /// the webview console. Error stays the short message callers may show.</summary>
    public string? Detail { get; set; }
    /// <summary>A typed error's code (Core ITypedServiceError), null for any other: the page tells the error by it.</summary>
    public string? ErrorCode { get; set; }
    /// <summary>A typed error's fields (e.g. "block"), null for any other.</summary>
    public Dictionary<string, string>? ErrorData { get; set; }
    /// <summary>Errors the service handled since its last reply (HandledErrorLog): the client prints each one.</summary>
    public List<string>? HandledErrors { get; set; }
}

// ── Tiny status-flag result DTOs (preserve the current response shapes) ──────────
[MessagePackObject(keyAsPropertyName: true)] public sealed class PongResult { public bool Pong { get; set; } = true; }
[MessagePackObject(keyAsPropertyName: true)] public sealed class ShuttingDownResult { public bool ShuttingDown { get; set; } = true; }
[MessagePackObject(keyAsPropertyName: true)] public sealed class StartedResult { public bool Started { get; set; } = true; }
[MessagePackObject(keyAsPropertyName: true)] public sealed class ResetResult { public bool Reset { get; set; } = true; }
[MessagePackObject(keyAsPropertyName: true)] public sealed class CancelledResult { public bool Cancelled { get; set; } = true; }
// getHttpPort result: the loopback HTTP endpoint's port AND its per-instance bearer token.
// Both travel ONLY over the ACL'd pipe — the token is what makes the localhost port an
// enforced boundary rather than mere obscurity (any local process/web page can reach
// loopback TCP; only holders of the token pass the host's 401 gate).
[MessagePackObject(keyAsPropertyName: true)] public sealed class HttpPortResult { public int Port { get; set; } public string Token { get; set; } = ""; }
