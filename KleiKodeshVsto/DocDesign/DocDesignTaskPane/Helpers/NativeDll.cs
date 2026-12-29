using System;
using System.IO;

namespace DocDesignTaskPane.Helpers
{
    /// <summary>
    /// Where a Word patch DLL lies: beside the add-in for 64-bit Word, in its "x86" folder for 32-bit Word. Both have the
    /// same file name, so once one is loaded by its path, DllImport by name finds that one.
    /// </summary>
    static class NativeDll
    {
        public static string PathOf(string name)
        {
            // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a cache folder without the DLLs
            string dir = Path.GetDirectoryName(new Uri(typeof(NativeDll).Assembly.CodeBase).LocalPath);
            return Environment.Is64BitProcess ? Path.Combine(dir, name) : Path.Combine(dir, "x86", name);
        }
    }
}
