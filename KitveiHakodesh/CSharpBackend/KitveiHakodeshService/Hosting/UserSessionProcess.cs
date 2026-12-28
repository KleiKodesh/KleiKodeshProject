using System.ComponentModel;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace KitveiHakodeshService.Hosting;

/// <summary>
/// Starts a program as the user this service serves, on that user's desktop - exactly as if
/// they had double-clicked it: their token (unelevated, as Windows gives it to a logged-on
/// user), their environment, their session.
///
/// Needed because the installed service is SYSTEM in session 0: a plain Process.Start would
/// run the program invisibly and as SYSTEM, which for the per-user installer means installing
/// into SYSTEM's profile. A console instance (dev) already is the user, so it just starts it.
/// </summary>
internal static class UserSessionProcess
{
    /// <summary>The Windows session of the user the service was bound to (the first pipe
    /// client's), or -1 before binding / outside service mode.</summary>
    public static int ServedSessionId { get; set; } = -1;

    /// <summary>That user (null before binding / outside service mode).</summary>
    public static SecurityIdentifier? ServedUser { get; set; }

    /// <summary>Whether the client of a connected pipe is that user. Its request must have been read already (Windows' rule for impersonation).</summary>
    public static bool IsServedUser(NamedPipeServerStream pipe)
    {
        SecurityIdentifier? client = null;
        pipe.RunAsClient(() =>
        {
            using var identity = WindowsIdentity.GetCurrent(TokenAccessLevels.Query);
            client = identity.User;
        });
        return client != null && client == ServedUser;
    }

    public static void Launch(string executable)
    {
        if (!WindowsServiceMode.IsWindowsService)
        {
            Process.Start(new ProcessStartInfo(executable) { UseShellExecute = true })?.Dispose();
            return;
        }

        IntPtr userToken = ServedUserToken();
        IntPtr environment = IntPtr.Zero;
        try
        {
            if (!CreateEnvironmentBlock(out environment, userToken, false)) environment = IntPtr.Zero;

            var startup = new STARTUPINFO
            {
                cb = Marshal.SizeOf<STARTUPINFO>(),
                lpDesktop = @"winsta0\default",
            };
            string commandLine = "\"" + executable + "\"";
            if (!CreateProcessAsUser(
                    userToken, executable, commandLine, IntPtr.Zero, IntPtr.Zero, false,
                    CREATE_UNICODE_ENVIRONMENT, environment,
                    Path.GetDirectoryName(executable), ref startup, out PROCESS_INFORMATION process))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser failed");

            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
        finally
        {
            if (environment != IntPtr.Zero) DestroyEnvironmentBlock(environment);
            CloseHandle(userToken);
        }
    }

    /// <summary>The token of the user the service serves (the caller closes it).</summary>
    private static IntPtr ServedUserToken()
    {
        uint sessionId = ServedSessionId >= 0 ? (uint)ServedSessionId : WTSGetActiveConsoleSessionId();
        if (sessionId == 0xFFFFFFFF) throw new InvalidOperationException("no interactive session to launch into");
        if (!WTSQueryUserToken(sessionId, out IntPtr userToken))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "WTSQueryUserToken failed for session " + sessionId);
        return userToken;
    }

    /// <summary>Starts a program without a window as the user the service serves, and gives what it prints. Service mode only.</summary>
    public static (Process Process, StreamReader Output, StreamReader Errors) Start(string executable, IReadOnlyList<string> arguments)
    {
        IntPtr userToken = ServedUserToken();
        try { return Start(userToken, executable, arguments); }
        finally { CloseHandle(userToken); }
    }

    /// <summary>The same with a given token (internal for the selftest).</summary>
    internal static (Process Process, StreamReader Output, StreamReader Errors) Start(IntPtr userToken, string executable, IReadOnlyList<string> arguments)
    {
        IntPtr environment = IntPtr.Zero, attributes = IntPtr.Zero, handleList = IntPtr.Zero;
        bool attributesReady = false;
        var output = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
        var errors = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
        try
        {
            if (!CreateEnvironmentBlock(out environment, userToken, false))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateEnvironmentBlock failed");   // never SYSTEM's environment

            // the program inherits these two handles and none of the service's others
            handleList = Marshal.AllocHGlobal(2 * IntPtr.Size);
            Marshal.WriteIntPtr(handleList, 0, output.ClientSafePipeHandle.DangerousGetHandle());
            Marshal.WriteIntPtr(handleList, IntPtr.Size, errors.ClientSafePipeHandle.DangerousGetHandle());
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            attributes = Marshal.AllocHGlobal(size);
            attributesReady = InitializeProcThreadAttributeList(attributes, 1, 0, ref size);
            if (!attributesReady || !UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handleList, 2 * IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "preparing the handles failed");

            var startup = new STARTUPINFOEX { lpAttributeList = attributes };
            startup.StartupInfo.cb = Marshal.SizeOf<STARTUPINFOEX>();
            startup.StartupInfo.lpDesktop = @"winsta0\default";
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdOutput = output.ClientSafePipeHandle.DangerousGetHandle();
            startup.StartupInfo.hStdError = errors.ClientSafePipeHandle.DangerousGetHandle();
            // CreateProcess may write into the command line: a buffer of its own
            char[] commandLine = (CommandLine(executable, arguments) + '\0').ToCharArray();
            if (!CreateProcessAsUserW(
                    userToken, executable, commandLine, IntPtr.Zero, IntPtr.Zero, true,
                    CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, environment,
                    Path.GetDirectoryName(executable), ref startup, out PROCESS_INFORMATION started))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUser failed");
            try
            {
                var process = Process.GetProcessById(started.dwProcessId);
                _ = process.SafeHandle;   // its exit code can be read later; it is still suspended, so it cannot have ended yet
                if (ResumeThread(started.hThread) == uint.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error(), "ResumeThread failed");
                output.DisposeLocalCopyOfClientHandle();
                errors.DisposeLocalCopyOfClientHandle();
                return (process, new StreamReader(output, Encoding.UTF8), new StreamReader(errors, Encoding.UTF8));
            }
            catch
            {
                TerminateProcess(started.hProcess, 1);   // never left behind suspended
                throw;
            }
            finally
            {
                CloseHandle(started.hThread);
                CloseHandle(started.hProcess);
            }
        }
        catch
        {
            output.DisposeLocalCopyOfClientHandle();
            errors.DisposeLocalCopyOfClientHandle();
            output.Dispose();
            errors.Dispose();
            throw;
        }
        finally
        {
            if (attributesReady) DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(attributes);
            Marshal.FreeHGlobal(handleList);
            if (environment != IntPtr.Zero) DestroyEnvironmentBlock(environment);
        }
    }

    /// <summary>A command line that a program splits back into just these arguments (the rules of CommandLineToArgvW).</summary>
    internal static string CommandLine(string executable, IReadOnlyList<string> arguments)
    {
        var line = new StringBuilder().Append('"').Append(executable).Append('"');
        foreach (string argument in arguments)
        {
            line.Append(" \"");
            int backslashes = 0;
            foreach (char c in argument)
            {
                if (c == '\\') { backslashes++; continue; }
                // backslashes count double before a quote, and the quote itself takes one more
                line.Append('\\', c == '"' ? backslashes * 2 + 1 : backslashes).Append(c);
                backslashes = 0;
            }
            line.Append('\\', backslashes * 2).Append('"');
        }
        return line.ToString();
    }

    /// <summary>The session of a connected pipe client (used at binding time).</summary>
    public static int SessionOfPipeClient(System.IO.Pipes.NamedPipeServerStream pipe) =>
        GetNamedPipeClientSessionId(pipe.SafePipeHandle.DangerousGetHandle(), out uint session) ? (int)session : -1;

    // ── Win32 ─────────────────────────────────────────────────────────────────────

    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    private const int STARTF_USESTDHANDLES = 0x00000100;
    private const nint PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, nint attribute, IntPtr value, nint size, IntPtr previous, IntPtr returnSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool CreateProcessAsUserW(
        IntPtr token, string applicationName, [In, Out] char[] commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment,
        string? currentDirectory, ref STARTUPINFOEX startupInfo, out PROCESS_INFORMATION processInformation);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("kernel32.dll")]
    private static extern uint WTSGetActiveConsoleSessionId();

    [DllImport("wtsapi32.dll", SetLastError = true)]
    private static extern bool WTSQueryUserToken(uint sessionId, out IntPtr token);

    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool CreateEnvironmentBlock(out IntPtr environment, IntPtr token, bool inherit);

    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool DestroyEnvironmentBlock(IntPtr environment);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUser(
        IntPtr token, string applicationName, string commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment,
        string? currentDirectory, ref STARTUPINFO startupInfo, out PROCESS_INFORMATION processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientSessionId(IntPtr pipe, out uint sessionId);
}
