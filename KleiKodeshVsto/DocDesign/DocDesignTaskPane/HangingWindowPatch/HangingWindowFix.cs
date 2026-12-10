using DocDesignTaskPane.Helpers;
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace DocDesignTaskPane.HangingWindowPatch
{
    /// <summary>
    /// Clean "window" (עיצוב חלון): loads native\hangwin.dll, which hooks Word's per-line "first line?" decision
    /// (WWLIB!ApplyPapToLine / ApplyPapToLineLegacy) in memory. A window paragraph is stored as a plain hanging
    /// indent (first -W, left W + 2k twips; k = window lines); the hook makes every line after the window full width.
    /// No text is added. Research: MsWordPatch\FINDINGS.md (case 4).
    /// Only shows on a Word where this add-in runs; elsewhere such paragraphs look like a plain hanging indent.
    /// 64-bit Office only; the DLL checks the exact Word build and stays inactive on any other.
    /// </summary>
    public static class HangingWindowFix
    {
        public const string DllName = "hangwin.dll";
        public const int ModeHack = 0, ModeClean = 1;

        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport(DllName, CallingConvention = CallingConvention.Winapi)]
        static extern int HangWinConfigure(int enabled);

        static bool _loaded;

        /// <summary>0 = line-break hack (works in any Word), 1 = clean (needs this add-in).</summary>
        public static int Mode
        {
            get => DocDesignSettings.GetInt("HangingWindowMode", ModeHack) == ModeClean ? ModeClean : ModeHack;
            set { DocDesignSettings.Save("HangingWindowMode", value); Load(); }
        }

        /// <summary>True when the hook is installed and on in this Word.</summary>
        public static bool IsActive { get; private set; }

        /// <summary>Loads the DLL once (only when clean mode is chosen) and switches the hook. Never throws.</summary>
        public static void Load()
        {
            try
            {
                bool on = Mode == ModeClean;
                if (!_loaded)
                {
                    if (!on || !Environment.Is64BitProcess) { IsActive = false; return; }
                    // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a folder without the DLL
                    string dir = Path.GetDirectoryName(new Uri(typeof(HangingWindowFix).Assembly.CodeBase).LocalPath);
                    if (LoadLibrary(Path.Combine(dir, DllName)) == IntPtr.Zero) return;
                    _loaded = true;
                }
                IsActive = on && HangWinConfigure(on ? 1 : 0) != 0;
            }
            catch { IsActive = false; }   // must never break Word's startup
        }
    }
}
