using System.Reflection;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.PdfCompress;

/// <summary>Resolves kk_qpdf / kk_jbig2 from one folder (the download folder beside the app,
/// or a CLI argument). Only those two names are resolved here; everything else falls through.</summary>
public static class PdfCompressNativeLoader
{
    public static readonly string[] FileNames = ["kk_qpdf.dll", "kk_jbig2.dll"];
    static string? _dir;
    static int _registered;

    public static bool IsPresent(string dir) => FileNames.All(f => File.Exists(Path.Combine(dir, f)));

    public static void Use(string dir)
    {
        if (!IsPresent(dir))
            throw new FileNotFoundException($"PDF compression libraries missing in '{dir}' ({string.Join(", ", FileNames)})");
        _dir = dir;
        if (Interlocked.Exchange(ref _registered, 1) == 0)
            NativeLibrary.SetDllImportResolver(typeof(PdfCompressNativeLoader).Assembly, Resolve);
    }

    static IntPtr Resolve(string name, Assembly asm, DllImportSearchPath? path)
    {
        if (_dir == null || (name != QpdfNative.Lib && name != Jbig2Native.Lib)) return IntPtr.Zero;
        return NativeLibrary.Load(Path.Combine(_dir, name + ".dll"));
    }
}
