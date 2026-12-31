using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Extensions.Hosting.WindowsServices;

namespace KitveiHakodeshService.Hosting;

/// <summary>
/// The two shapes this exe runs in, and what differs between them.
///
///   console  - spawned by the Vite dev plugin or by a hosted app that found no installed
///              service: inherits the spawner's user, serves one owner process, may show
///              dialogs and drive Word.
///   service  - registered with the SCM as <see cref="ServiceName"/> under LocalSystem: has
///              the MFT/USN access the file index needs, no desktop, no user of its own.
///              The user it serves is the first one to connect to the pipe
///              (<see cref="UserSessionBinding"/>).
/// </summary>
public static class WindowsServiceMode
{
    public const string ServiceName = "KitveiHakodeshSvc";
    // Both languages: the Services list shows it, and the install may be Hebrew or English.
    public const string DisplayName = "Kitvei Hakodesh – כתבי הקודש";

    /// <summary>True when the SCM started this process.</summary>
    public static bool IsWindowsService { get; } = OperatingSystem.IsWindows() && WindowsServiceHelpers.IsWindowsService();

    /// <summary>
    /// True for the installed exe, as the Windows service OR as the console copy the app
    /// starts from the install folder when the service is not registered (a silent install
    /// never registers it). Not for a dev build or an unzipped copy: those must never start
    /// the installer. Only detects where the installer put the exe; nothing is stored there.
    /// </summary>
    public static bool IsInstalledCopy { get; } = IsWindowsService || RunsFromInstallFolder();

    private static bool RunsFromInstallFolder() => IsInstallFolder(
        Path.GetDirectoryName(Environment.ProcessPath),
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));

    /// <summary>True when <paramref name="exeDir"/> is the per-user install folder the installer
    /// writes (installer-rs layout.rs, KitveiHakodeshServiceLauncher.InstalledExecutable) under
    /// <paramref name="localAppData"/>: case-insensitive, trailing separators and "." / ".."
    /// segments ignored. Internal for the selftest (KitveiHakodeshService.Tests --installed-copy-selftest).</summary>
    internal static bool IsInstallFolder(string? exeDir, string? localAppData)
    {
        if (string.IsNullOrEmpty(exeDir) || string.IsNullOrEmpty(localAppData)) return false;
        string installed = Path.Combine(localAppData, "KleiKodesh", "KitveiHakodeshService");
        return string.Equals(Path.GetFullPath(exeDir).TrimEnd('\\', '/'), Path.GetFullPath(installed).TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>Ops that need the user's desktop or the user's Word. The hosts do these
    /// themselves; the service refuses them plainly instead of hanging in session 0.</summary>
    private static readonly HashSet<string> DesktopOnlyOps = new(StringComparer.Ordinal)
    {
        "pickLocalFile", "pickLocalPdf", "pickDatabaseFile", "pickFolder", "pickSeforimDbPath",
        "exportToWord", "pasteIntoWord", "openInDefaultApp", "revealInFolder", "deleteNotebookFile", "convertFileToDocx",
        "explorerList", "explorerPlaces", "explorerNearest", "explorerIcon", "explorerDo",
    };

    public static bool IsDesktopOnlyOp(string op) => DesktopOnlyOps.Contains(op);

    /// <summary>The file explorer's ops change the user's files. In the app the host answers them, to its own page only; the service does for the dev
    /// server alone, never for another caller of a copy that runs as the user.</summary>
    public static bool IsRefusedOutsideDev(string op) => op.StartsWith("explorer", StringComparison.Ordinal) && Environment.GetEnvironmentVariable("KHS_DEV_SERVER") != "1";

    public static string DesktopOnlyOpError(string op) =>
        "'" + op + "' needs the user's desktop and is not available from the Windows service; the host application does it.";

    /// <summary>
    /// Who may talk to the pipe. The default DACL of a pipe created by SYSTEM admits nobody
    /// else; every logged-on user must be able to connect, and only SYSTEM may create more
    /// instances. Never from another computer: the pipe is this one's own. Harmless on a console instance (its own user already had full access).
    /// </summary>
    public static PipeSecurity PipeSecurity()
    {
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(
            new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
            PipeAccessRights.FullControl, AccessControlType.Deny));
        security.AddAccessRule(new PipeAccessRule(
            new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
            PipeAccessRights.ReadWrite, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(
            new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(
            ProcessUserSid, PipeAccessRights.FullControl, AccessControlType.Allow));
        return security;
    }

    // Computed once: a pipe instance is created on every accept, and WindowsIdentity.GetCurrent
    // opens a token handle each time. Only Windows has one (the pipe's access list, its one reader, is Windows' too): the dev host on Linux
    // (KitveiHakodeshService.LinuxDevHost) asks this class only whether it is a service.
    private static readonly SecurityIdentifier ProcessUserSid = OperatingSystem.IsWindows() ? ReadProcessUserSid() : null!;

    private static SecurityIdentifier ReadProcessUserSid()
    {
        using var identity = WindowsIdentity.GetCurrent();
        return identity.User!;
    }

    public static NamedPipeServerStream CreatePipe(string pipeName) =>
        NamedPipeServerStreamAcl.Create(
            pipeName,
            PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous,
            inBufferSize: 4096,
            outBufferSize: 4096,
            PipeSecurity());
}
