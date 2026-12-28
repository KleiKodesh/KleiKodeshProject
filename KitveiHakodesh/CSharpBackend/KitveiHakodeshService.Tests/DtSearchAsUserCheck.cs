using System.Diagnostics;
using System.Security.Principal;
using System.Text;
using KitveiHakodesh.Core.HebrewBooks.DtSearch;
using KitveiHakodeshService.Hosting;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The user's hbsearch.exe never gets the installed service's SYSTEM rights (Hosting/DtSearchAsUser, UserSessionProcess.Start).
///   --dt-search-as-user-selftest [--expect-system] [--out FILE]
/// As SYSTEM (branch-check.yml runs it by a scheduled task) the program is started as the user of the session; otherwise with this
/// process's own token, which checks the same start: rights, arguments, output, exit code.
/// </summary>
internal static class DtSearchAsUserCheck
{
    public const string EchoArgument = "--dt-search-as-user-echo";

    /// <summary>The started program: who it is, what it was given.</summary>
    public static int Echo(string[] arguments)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        using var me = WindowsIdentity.GetCurrent();
        Console.WriteLine(me.User!.Value);
        Console.WriteLine(new WindowsPrincipal(me).IsInRole(WindowsBuiltInRole.Administrator));
        Console.WriteLine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData));
        foreach (string argument in arguments) Console.WriteLine("[" + argument + "]");
        Console.Error.WriteLine("to the errors");
        return 4;
    }

    public static int Run(string[] args)
    {
        int at = Array.IndexOf(args, "--out");
        using var file = at >= 0 ? new StreamWriter(args[at + 1]) { AutoFlush = true } : null;
        void Say(string line) { Console.WriteLine(line); file?.WriteLine(line); }
        int failures = 0;
        void Check(bool ok, string what) { Say((ok ? "ok   " : "FAIL ") + what); if (!ok) failures++; }
        try
        {
            using var me = WindowsIdentity.GetCurrent(TokenAccessLevels.MaximumAllowed);
            if (args.Contains("--expect-system")) Check(me.IsSystem, "this process is SYSTEM");
            string exe = Environment.ProcessPath!;
            string[] given = ["plain", "", @"C:\two words\", "a \"quoted\" word", @"back\\""slash", "ספר"];
            var (process, output, errors) = me.IsSystem
                ? UserSessionProcess.Start(exe, [EchoArgument, .. given])
                : UserSessionProcess.Start(me.Token, exe, [EchoArgument, .. given]);
            string[] said = output.ReadToEnd().ReplaceLineEndings("\n").TrimEnd('\n').Split('\n');
            string error = errors.ReadToEnd().Trim();
            process.WaitForExit();
            Say("started as " + string.Join(" | ", said));
            Check(said[0] != "S-1-5-18" && (me.IsSystem || said[0] == me.User!.Value), "the program runs as the user, not as SYSTEM");
            Check(!said[2].Contains("systemprofile", StringComparison.OrdinalIgnoreCase), "with the user's own folders");
            Check(said.Skip(3).SequenceEqual(given.Select(a => "[" + a + "]")), "its arguments arrive as given");
            Check(error == "to the errors", "its error output is read apart");
            Check(process.ExitCode == 4, "its exit code is read");
            // who may ask for it: the served user only, over the service's own pipe
            string? Refused(string op, SecurityIdentifier served)
            {
                UserSessionProcess.ServedUser = served;
                string name = "dt-as-user-" + Guid.NewGuid().ToString("N");
                using var server = WindowsServiceMode.CreatePipe(name);
                using var client = new System.IO.Pipes.NamedPipeClientStream(".", name, System.IO.Pipes.PipeDirection.InOut);
                var connected = server.WaitForConnectionAsync();
                client.Connect(5000);
                connected.Wait(5000);
                byte[] request = MessagePack.MessagePackSerializer.Serialize(new Ipc.RpcRequest { Op = op }, Ipc.MsgPack.Options);
                client.Write(request);
                server.ReadExactly(new byte[request.Length]);
                return DtSearchAsUser.Refusal(request, server);
            }
            var other = new SecurityIdentifier("S-1-5-21-1-2-3-1001");
            Check(Refused("hebrewBooksDtSearchStatus", me.User!) == null, "the served user may ask for the DT search");
            Check(Refused("hebrewBooksDtSearchStatus", other) != null && Refused("hebrewBooksDtSearchStream", other) != null, "another user may not");
            Check(Refused("ping", other) == null, "another user's other requests are answered as before");
            if (me.IsSystem)
            {
                // Information: what SYSTEM is told of a port reserved for the user (the code does not rely on it)
                const string prefix = "http://+:18981/";
                Process.Start(new ProcessStartInfo("netsh.exe", $"http add urlacl url={prefix} sddl=D:(A;;GX;;;{said[0]})") { UseShellExecute = false })!.WaitForExit();
                using (var probe = new System.Net.HttpListener())
                {
                    probe.Prefixes.Add(prefix);
                    try { probe.Start(); Say("a port reserved for the user: SYSTEM may listen"); }
                    catch (System.Net.HttpListenerException e) { Say("a port reserved for the user: SYSTEM is refused, error " + e.ErrorCode); }
                }
                Process.Start(new ProcessStartInfo("netsh.exe", $"http delete urlacl url={prefix}") { UseShellExecute = false })!.WaitForExit();

                // without the user's start the search refuses rather than run the program as SYSTEM
                HebrewBooksDtSearchHost.StartAsUser = null;
                string library = Path.Combine(AppContext.BaseDirectory, "dt-as-user-library");   // without one nothing would be started at all
                Directory.CreateDirectory(Path.Combine(library, "App"));
                File.WriteAllBytes(Path.Combine(library, "App", "Katalog.db"), []);
                var status = HebrewBooksDtSearchHost.StatusAsync(new HebrewBooksDtSearchConfig { ExePath = exe, DataRoot = library }, true, CancellationToken.None).GetAwaiter().GetResult();
                Check(!status.Running && status.Error.Contains("system account", StringComparison.Ordinal), "never started with SYSTEM's rights: " + status.Error);
            }
        }
        catch (Exception e) { Check(false, e.ToString()); }
        Say(failures == 0 ? "dt-search-as-user selftest: PASS" : $"dt-search-as-user selftest: {failures} FAILED");
        return failures;
    }
}
