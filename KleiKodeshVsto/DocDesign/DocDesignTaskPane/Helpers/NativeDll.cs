using System;
using System.IO;
using System.Runtime.InteropServices;

namespace DocDesignTaskPane.Helpers
{
    /// <summary>
    /// The patches of Word: one DLL beside the add-in, WordPatches64.dll for 64-bit Word and WordPatches32.dll for 32-bit Word
    /// (Native\wordpatches.c). Loading it changes nothing in Word: each patch starts when its own function is first called.
    /// </summary>
    static class NativeDll
    {
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport("kernel32", CharSet = CharSet.Ansi, ExactSpelling = true)]
        static extern IntPtr GetProcAddress(IntPtr module, string name);

        /// <summary>The function, or null when the DLL or the function is not there.</summary>
        public static T Load<T>(string function) where T : class
        {
            // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a cache folder without the DLLs
            string dir = Path.GetDirectoryName(new Uri(typeof(NativeDll).Assembly.CodeBase).LocalPath);
            IntPtr module = LoadLibrary(Path.Combine(dir, Environment.Is64BitProcess ? "WordPatches64.dll" : "WordPatches32.dll"));
            IntPtr address = module == IntPtr.Zero ? IntPtr.Zero : GetProcAddress(module, function);
            return address == IntPtr.Zero ? null : (T)(object)Marshal.GetDelegateForFunctionPointer(address, typeof(T));
        }
    }
}
