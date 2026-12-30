using System;
using System.IO;
using System.Runtime.InteropServices;

namespace DocDesignTaskPane.Helpers
{
    /// <summary>
    /// Loads a Word patch DLL: the one beside the add-in in 64-bit Word, the one in its "x86" folder in 32-bit Word.
    /// Functions are taken from the loaded DLL itself, not with DllImport by name: both have the same file name, and by
    /// name .NET would look beside the add-in first, where the 64-bit one lies.
    /// </summary>
    static class NativeDll
    {
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport("kernel32", CharSet = CharSet.Ansi, ExactSpelling = true)]
        static extern IntPtr GetProcAddress(IntPtr module, string name);

        /// <summary>The function of the DLL, or null when the DLL or the function is not there.</summary>
        public static T Load<T>(string dll, string function) where T : class
        {
            // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a cache folder without the DLLs
            string dir = Path.GetDirectoryName(new Uri(typeof(NativeDll).Assembly.CodeBase).LocalPath);
            IntPtr module = LoadLibrary(Environment.Is64BitProcess ? Path.Combine(dir, dll) : Path.Combine(dir, "x86", dll));
            IntPtr address = module == IntPtr.Zero ? IntPtr.Zero : GetProcAddress(module, function);
            return address == IntPtr.Zero ? null : (T)(object)Marshal.GetDelegateForFunctionPointer(address, typeof(T));
        }
    }
}
