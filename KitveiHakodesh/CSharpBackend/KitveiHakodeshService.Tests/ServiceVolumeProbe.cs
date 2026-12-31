using System.IO.Pipes;
using KitveiHakodesh.Core.LocalFiles;
using MessagePack;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Talks to the RUNNING service (the real Windows service as LocalSystem in CI, removable-drives job) over its pipe:
///
///   --volume-identity --letter R
///       prints "id=... serial=... label=..." of the volume now at R: (this process, no service)
///   --volumes-service-probe --out FILE --id ID --serial N --label L --rel PATH [--seconds S]
///       follows userSpaceVolumesStream (one "version N" line per frame) and asks resolveUserSpaceVolumeFolders for that
///       folder every 500 ms ("resolve PATH" on each change; "" = not connected). The workflow attaches, re-letters and
///       detaches VHDs meanwhile and reads FILE.
/// </summary>
internal static class ServiceVolumeProbe
{
    private const string Pipe = "KitveiHakodesh";

    public static int Identity(char letter)
    {
        LocalVolume? v = LocalVolumes.Current().FirstOrDefault(x => x.Letter == char.ToUpperInvariant(letter));
        if (v is null) { Console.WriteLine($"no volume at {letter}:"); return 1; }
        Console.WriteLine($"id={v.Id} serial={v.Serial} label={v.Label} format={v.Format} type={v.Type} hotplug={v.IsHotPluggable}");
        return 0;
    }

    public static int Probe(string outFile, string id, long serial, string label, string rel, int seconds)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(seconds));
        void Log(string line)
        {
            string text = $"{DateTime.UtcNow:HH:mm:ss.fff} {line}";
            Console.WriteLine(text);
            lock (outFile) File.AppendAllText(outFile, text + Environment.NewLine);
        }

        var stream = Task.Run(async () =>
        {
            try
            {
                using var pipe = new NamedPipeClientStream(".", Pipe, PipeDirection.InOut, PipeOptions.Asynchronous);
                await pipe.ConnectAsync(30_000, cts.Token);
                await WriteFrame(pipe, Envelope("userSpaceVolumesStream", null), cts.Token);
                while (!cts.IsCancellationRequested)
                {
                    byte[]? frame = await ReadFrame(pipe, cts.Token);
                    if (frame is null) { Log("stream closed by the service"); return; }
                    var result = Result(frame, out string? error);
                    Log(error is not null ? "stream error " + error : "version " + result?.GetValueOrDefault("Version"));
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { Log("stream failed " + ex.GetType().Name + ": " + ex.Message); }
        });

        string? last = null;
        var folder = new Dictionary<string, object> { ["VolumeId"] = id, ["VolumeSerial"] = serial, ["VolumeLabel"] = label, ["RelativePath"] = rel };
        byte[] args = MessagePackSerializer.Serialize(new Dictionary<string, object> { ["Folders"] = new object[] { folder } });
        while (!cts.IsCancellationRequested)
        {
            try
            {
                using var pipe = new NamedPipeClientStream(".", Pipe, PipeDirection.InOut, PipeOptions.Asynchronous);
                pipe.ConnectAsync(10_000, cts.Token).GetAwaiter().GetResult();
                WriteFrame(pipe, Envelope("resolveUserSpaceVolumeFolders", args), cts.Token).GetAwaiter().GetResult();
                byte[]? reply = ReadFrame(pipe, cts.Token).GetAwaiter().GetResult();
                var result = reply is null ? null : Result(reply, out string? error);
                string now = result?.GetValueOrDefault("Paths") is object[] paths && paths.Length > 0 ? paths[0] as string ?? "?" : "(no answer)";
                if (now != last) { Log("resolve '" + now + "'"); last = now; }
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex) { Log("resolve failed " + ex.GetType().Name + ": " + ex.Message); }
            try { Task.Delay(500, cts.Token).Wait(); } catch { break; }
        }
        try { stream.Wait(5000); } catch { }
        return 0;
    }

    internal static byte[] Envelope(string op, byte[]? args)
    {
        var map = new Dictionary<string, object> { ["Op"] = op };
        if (args is not null) map["Args"] = args;
        return MessagePackSerializer.Serialize(map);
    }

    internal static Dictionary<string, object?>? Result(byte[] frame, out string? error)
    {
        var envelope = MessagePackSerializer.Deserialize<Dictionary<string, object?>>(frame);
        bool ok = envelope.TryGetValue("Ok", out object? o) && o is true;
        error = ok ? null : (envelope.GetValueOrDefault("Error") as string ?? "not ok");
        return envelope.GetValueOrDefault("Result") is byte[] { Length: > 0 } r ? MessagePackSerializer.Deserialize<Dictionary<string, object?>>(r) : null;
    }

    internal static async Task WriteFrame(Stream s, byte[] payload, CancellationToken ct)
    {
        await s.WriteAsync(BitConverter.GetBytes(payload.Length), ct);
        await s.WriteAsync(payload, ct);
        await s.FlushAsync(ct);
    }

    internal static async Task<byte[]?> ReadFrame(Stream s, CancellationToken ct)
    {
        byte[] head = new byte[4];
        if (!await ReadExact(s, head, ct)) return null;
        byte[] body = new byte[BitConverter.ToInt32(head, 0)];
        return await ReadExact(s, body, ct) ? body : null;
    }

    private static async Task<bool> ReadExact(Stream s, byte[] buffer, CancellationToken ct)
    {
        int at = 0;
        while (at < buffer.Length)
        {
            int n = await s.ReadAsync(buffer.AsMemory(at), ct);
            if (n == 0) return false;
            at += n;
        }
        return true;
    }
}
