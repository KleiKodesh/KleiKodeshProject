using KitveiHakodesh.Core.HebrewBooks.DtSearch;
using KitveiHakodeshService.Ipc;

namespace KitveiHakodeshService.Hosting;

/// <summary>
/// The user's hbsearch.exe under the installed service, which is SYSTEM: the program is one the user chose, so it is started
/// with that user's rights only (<see cref="UserSessionProcess"/>), and so is the one-time question for its port.
/// </summary>
internal static class DtSearchAsUser
{
    /// <summary>This exe, started as the user, asks Windows for the port (UAC on the user's desktop) and answers by its exit code.</summary>
    public const string AllowPortArgument = "--allow-dt-search-port";
    private const int Allowed = 0, Declined = 1, Failed = 2;

    public static void Wire() => HebrewBooksDtSearchHost.StartAsUser = (exe, arguments) =>
    {
        var (process, output, errors) = UserSessionProcess.Start(exe, arguments);
        return new HebrewBooksDtSearchProcess(process, output, errors);
    };

    /// <summary>
    /// Null, or why this request is refused. Every logged-on user may talk to the installed service, but the program a DT search
    /// request names runs with the rights of the one user it serves: only that user may ask for it.
    /// </summary>
    public static string? Refusal(byte[] request, System.IO.Pipes.NamedPipeServerStream pipe)
    {
        RpcRequest? asked;
        try { asked = MessagePack.MessagePackSerializer.Deserialize<RpcRequest>(request, MsgPack.Options); }
        catch (MessagePack.MessagePackSerializationException) { return null; }   // the dispatcher answers it
        if (asked?.Op?.StartsWith("hebrewBooksDtSearch", StringComparison.Ordinal) != true) return null;
        return UserSessionProcess.IsServedUser(pipe) ? null
            : "The DT search is not available: another Windows user of this computer is using the app's service now.";
    }

    public static int RunAllowPort()
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);   // the service reads it so
        try { return HebrewBooksDtSearchHost.AllowPortAsync(CancellationToken.None).GetAwaiter().GetResult() ? Allowed : Declined; }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return Failed; }
    }

    public static async Task<bool> AllowPortAsync(CancellationToken ct)
    {
        if (!WindowsServiceMode.IsWindowsService) return await HebrewBooksDtSearchHost.AllowPortAsync(ct);
        var (process, output, errors) = UserSessionProcess.Start(Environment.ProcessPath!, [AllowPortArgument]);
        using (process)
        using (output)
        using (errors)
        {
            string error;
            try
            {
                error = await errors.ReadToEndAsync(ct);
                await process.WaitForExitAsync(ct);
            }
            catch (OperationCanceledException)
            {
                try { process.Kill(); } catch (InvalidOperationException) { }   // it has just ended
                throw;
            }
            return process.ExitCode switch
            {
                Allowed => true,
                Declined => false,
                _ => throw new InvalidOperationException(error.Trim().Length > 0 ? error.Trim() : $"asking for the port failed (exit code {process.ExitCode})"),
            };
        }
    }
}
