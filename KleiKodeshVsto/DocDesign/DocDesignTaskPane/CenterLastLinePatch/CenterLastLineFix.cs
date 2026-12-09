using DocDesignTaskPane.Helpers;
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace DocDesignTaskPane.CenterLastLinePatch
{
    /// <summary>
    /// Clean "center last line": loads native\centerlast.dll, which hooks Word's last-line layout callback
    /// (WWLIB!LserrFGetLastLineJustification) in memory so a Distribute paragraph's last line is centered
    /// instead of stretched. No text or tabs are added to the document. Research: MsWordPatch\FINDINGS.md (case 3).
    /// Only shows on a Word where this add-in runs; elsewhere such paragraphs look plain Distribute.
    /// 64-bit Office only; the DLL checks the exact Word build and stays inactive on any other.
    /// </summary>
    public static class CenterLastLineFix
    {
        public const string DllName = "centerlast.dll";
        public const int ModeHack = 0, ModeClean = 1;

        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport(DllName, CallingConvention = CallingConvention.Winapi)]
        static extern int CenterLastConfigure(int enabled);

        static bool _loaded;

        /// <summary>0 = tab hack (works in any Word), 1 = clean (needs this add-in).</summary>
        public static int Mode
        {
            get => DocDesignSettings.GetInt("CenterLastLineMode", ModeHack) == ModeClean ? ModeClean : ModeHack;
            set { DocDesignSettings.Save("CenterLastLineMode", value); Load(); }
        }

        /// <summary>True when the hook is installed and on in this Word.</summary>
        public static bool IsActive { get; private set; }

        /// <summary>True when the DLL loaded and recognised this Word build (whatever the mode).</summary>
        public static bool IsSupported { get; private set; }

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
                    string dir = Path.GetDirectoryName(new Uri(typeof(CenterLastLineFix).Assembly.CodeBase).LocalPath);
                    if (LoadLibrary(Path.Combine(dir, DllName)) == IntPtr.Zero) return;
                    _loaded = true;
                }
                IsSupported = CenterLastConfigure(on ? 1 : 0) != 0;
                IsActive = on && IsSupported;
            }
            catch { IsActive = false; }   // must never break Word's startup
        }
    }
}

