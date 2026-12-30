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
    /// runs into its footnotes. The DLL redirects calls inside Office's layout engine (MSPTS70.DLL,
    /// WWLIB.DLL in LTSC 2019, LTSC 2021 and the MSI 2016, MSPTLS.DLL in 2013) in memory only and mirrors the column bands for RTL sections; left-to-right sections
    /// are untouched. Nothing on disk or in documents changes. Used by the "align columns" clean mode (setting "VjMode": 0 = hack, the old space-after
    /// method; 1 = clean, the default, Word's own vertical Justified with this patch). Research: MsWordPatch\FINDINGS.md, case 5.
    /// The DLL (one for 64-bit Word, one for 32-bit) finds its code by exact bytes and stays inactive on any other build.
    /// </summary>
    public static class VerticalJustifyFix
    {
        public const string DllName = "vjfix.dll";

        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [UnmanagedFunctionPointer(CallingConvention.Winapi)]
        delegate int SwitchFn(int on);

        static SwitchFn VjFixConfigure, VjFixSuppress;

        /// <summary>While on, vertical "Justified" adds no space (lays out like "Top"), without touching the document's page
        /// setup: the first page-setup change in a Word process can wait ~50s on an offline printer. Returns false when the
        /// patch is not installed (then the caller must change the page setup itself). Never throws.</summary>
        public static bool Suppress(bool on)
        {
            try { return IsActive && (VjFixSuppress(on ? 1 : 0) & 1) != 0; }
            catch { return false; }
        }

        public const int ModeHack = 0, ModeClean = 1;

        /// <summary>0 = hack (space after, any Word), 1 = clean (vertical Justified + this patch). The patch is on only
        /// in clean mode; takes effect on the next layout (reopen or edit the document).</summary>
        public static int Mode
        {
            get => DocDesignSettings.GetInt("VjMode", ModeClean) == ModeHack ? ModeHack : ModeClean;
            set
            {
                DocDesignSettings.Save("VjMode", value);
                try { if (IsActive) VjFixConfigure(value == ModeClean ? 1 : 0); } catch { }
            }
        }

        static bool Enabled => Mode == ModeClean;

        /// <summary>True when the patch is installed in this Word.</summary>
        public static bool IsActive { get; private set; }

        /// <summary>Loads the layout engine and the DLL once. Never throws.</summary>
        public static void Load()
        {
            try
            {
                if (IsActive) return;
                // The hook installs when vjfix.dll loads, so Word's layout engine must be loaded first (same file Word uses).
                Process word = Process.GetCurrentProcess();
                if (word.MainModule.FileVersionInfo.FileMajorPart == 15)   // Word 2013: msptls.dll, beside mso.dll
                {
                    foreach (ProcessModule m in word.Modules)
                        if (m.ModuleName.Equals("mso.dll", StringComparison.OrdinalIgnoreCase))
                            LoadLibrary(Path.Combine(Path.GetDirectoryName(m.FileName), "msptls.dll"));
                }
                else   // not there in LTSC 2019, LTSC 2021 and the MSI 2016: vjfix.dll looks in wwlib.dll
                    LoadLibrary(Path.Combine(Path.GetDirectoryName(word.MainModule.FileName), "mspts70.dll"));
                VjFixConfigure = NativeDll.Load<SwitchFn>(DllName, "VjFixConfigure");
                VjFixSuppress = NativeDll.Load<SwitchFn>(DllName, "VjFixSuppress");
                if (VjFixConfigure == null || VjFixSuppress == null) return;
                IsActive = (VjFixConfigure(Enabled ? 1 : 0) & 1) != 0;
            }
            catch { IsActive = false; }   // must never break Word's startup
        }
    }
}
