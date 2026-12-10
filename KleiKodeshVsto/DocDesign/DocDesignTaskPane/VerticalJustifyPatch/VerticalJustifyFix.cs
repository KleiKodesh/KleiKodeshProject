using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using DocDesignTaskPane.Helpers;

namespace DocDesignTaskPane.VerticalJustifyPatch
{
    /// <summary>
    /// Loads native\vjfix.dll into Word's process. It fixes a Word bug: with vertical alignment "Justified", a right-to-left
    /// section in 2+ columns with footnotes gets each column's extra space applied to the other column, so a full column
    /// runs into its footnotes. The DLL redirects calls inside Office's layout engine (MSPTS70.DLL) in memory only and
    /// mirrors the column bands for RTL sections; left-to-right sections are untouched. Nothing on disk or in documents
    /// changes. On by default; setting "VjFixEnabled". Research: MsWordPatch\FINDINGS.md, case 5.
    /// 64-bit Word only; the DLL finds its code by exact bytes and stays inactive on any other build.
    /// </summary>
    public static class VerticalJustifyFix
    {
        public const string DllName = "vjfix.dll";

        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport(DllName, CallingConvention = CallingConvention.Winapi)]
        static extern int VjFixConfigure(int on);

        /// <summary>User setting; takes effect on the next layout (reopen or edit the document).</summary>
        public static bool Enabled
        {
            get => DocDesignSettings.GetInt("VjFixEnabled", 1) != 0;
            set
            {
                DocDesignSettings.Save("VjFixEnabled", value ? 1 : 0);
                try { if (IsActive) VjFixConfigure(value ? 1 : 0); } catch { }
            }
        }

        /// <summary>True when the patch is installed in this Word.</summary>
        public static bool IsActive { get; private set; }

        /// <summary>Loads the layout engine and the DLL once. Never throws.</summary>
        public static void Load()
        {
            try
            {
                if (IsActive || !Environment.Is64BitProcess) return;
                // The hook installs when vjfix.dll loads, so Word's layout engine must be loaded first (same file Word uses).
                string office = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
                if (LoadLibrary(Path.Combine(office, "mspts70.dll")) == IntPtr.Zero) return;
                // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a folder without the DLL
                string dir = Path.GetDirectoryName(new Uri(typeof(VerticalJustifyFix).Assembly.CodeBase).LocalPath);
                if (LoadLibrary(Path.Combine(dir, DllName)) == IntPtr.Zero) return;
                IsActive = (VjFixConfigure(Enabled ? 1 : 0) & 1) != 0;
            }
            catch { IsActive = false; }   // must never break Word's startup
        }
    }
}
