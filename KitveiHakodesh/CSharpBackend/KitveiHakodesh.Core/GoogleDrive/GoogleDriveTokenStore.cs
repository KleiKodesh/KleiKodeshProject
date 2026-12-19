using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.GoogleDrive;

/// <summary>The Google sign-in kept between runs: the refresh token (long-lived) and the access token (one hour).</summary>
public sealed class GoogleDriveToken
{
    public string RefreshToken { get; set; } = "";
    public string AccessToken { get; set; } = "";
    public DateTimeOffset AccessTokenExpires { get; set; }
}

/// <summary>
/// The sign-in, beside the app (AppRoot\notebook-backup\google-token.bin), encrypted with Windows DPAPI for THIS
/// computer (machine scope: the installed service runs as LocalSystem, the dev service as the user, and both must
/// read it). Copied to another computer it cannot be read: the user signs in there again.
/// </summary>
internal static class GoogleDriveTokenStore
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("KleiKodesh.GoogleDrive.NotebookBackup.v1");

    public static string FilePath => Path.Combine(AppRootFolder.Subfolder("notebook-backup"), "google-token.bin");

    public static GoogleDriveToken? Load()
    {
        if (!File.Exists(FilePath)) return null;
        try
        {
            byte[] json = Unprotect(File.ReadAllBytes(FilePath));
            return JsonSerializer.Deserialize(json, GoogleDriveTokenJsonContext.Default.GoogleDriveToken);
        }
        catch (Exception ex) when (ex is JsonException or IOException or System.ComponentModel.Win32Exception)
        {
            return null;   // another computer's file, or damaged: signed out
        }
    }

    public static void Save(GoogleDriveToken token)
    {
        byte[] json = JsonSerializer.SerializeToUtf8Bytes(token, GoogleDriveTokenJsonContext.Default.GoogleDriveToken);
        string temporary = FilePath + ".writing";
        File.WriteAllBytes(temporary, Protect(json));
        File.Move(temporary, FilePath, overwrite: true);
    }

    public static void Delete()
    {
        if (File.Exists(FilePath)) File.Delete(FilePath);
    }

    // ── DPAPI (crypt32) ──

    private const int CryptProtectUiForbidden = 0x1, CryptProtectLocalMachine = 0x4;

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob { public int Size; public IntPtr Data; }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(ref DataBlob input, string? description, ref DataBlob entropy, IntPtr reserved, IntPtr prompt, int flags, out DataBlob output);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(ref DataBlob input, IntPtr description, ref DataBlob entropy, IntPtr reserved, IntPtr prompt, int flags, out DataBlob output);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    private static byte[] Protect(byte[] data) => Run(data, protect: true);
    private static byte[] Unprotect(byte[] data) => Run(data, protect: false);

    private static byte[] Run(byte[] data, bool protect)
    {
        var input = Blob(data);
        var entropy = Blob(Entropy);
        try
        {
            bool ok = protect
                ? CryptProtectData(ref input, null, ref entropy, IntPtr.Zero, IntPtr.Zero, CryptProtectUiForbidden | CryptProtectLocalMachine, out var output)
                : CryptUnprotectData(ref input, IntPtr.Zero, ref entropy, IntPtr.Zero, IntPtr.Zero, CryptProtectUiForbidden, out output);
            if (!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                byte[] result = new byte[output.Size];
                Marshal.Copy(output.Data, result, 0, output.Size);
                return result;
            }
            finally { LocalFree(output.Data); }
        }
        finally
        {
            Marshal.FreeHGlobal(input.Data);
            Marshal.FreeHGlobal(entropy.Data);
        }
    }

    private static DataBlob Blob(byte[] bytes)
    {
        var blob = new DataBlob { Size = bytes.Length, Data = Marshal.AllocHGlobal(Math.Max(1, bytes.Length)) };
        Marshal.Copy(bytes, 0, blob.Data, bytes.Length);
        return blob;
    }
}

[JsonSerializable(typeof(GoogleDriveToken))]
internal sealed partial class GoogleDriveTokenJsonContext : JsonSerializerContext;
