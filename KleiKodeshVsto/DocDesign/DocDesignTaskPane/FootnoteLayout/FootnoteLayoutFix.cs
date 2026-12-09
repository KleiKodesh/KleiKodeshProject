using DocDesignTaskPane.Helpers;
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace DocDesignTaskPane.FootnoteLayout
{
    /// <summary>
    /// Loads native\ftnlay.dll into Word's process and passes it the user's footnote column gap.
    /// Word fixes the gap between footnote columns at 0.5"; the DLL hooks Word's footnote column callback
    /// (WWLIB!FserrGetFootnoteColumnInfo) in memory only and sets the chosen gap, keeping the total width.
    /// Nothing on disk or in the documents changes; it starts no thread. Research: MsWordPatch\FINDINGS.md, case 2.
    /// 64-bit Word only (the DLL finds the function by its exact bytes and stays inactive on any other build).
    /// </summary>
    public static class FootnoteLayoutFix
    {
        public const string DllName = "ftnlay.dll";

        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport(DllName, CallingConvention = CallingConvention.Winapi)]
        static extern int FtnLayConfigure(int gapTwips, int runIn);

        static bool _loaded;

        /// <summary>True when the hook is installed in this Word (64-bit, recognised Word build).</summary>
        public static bool IsActive { get; private set; }

        /// <summary>Loads the DLL once and applies the saved settings. Never throws.</summary>
        public static void Load()
        {
            try
            {
                if (!_loaded)
                {
                    if (!Environment.Is64BitProcess) return;
                    // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a cache folder without ftnlay.dll
                    string dir = Path.GetDirectoryName(new Uri(typeof(FootnoteLayoutFix).Assembly.CodeBase).LocalPath);
                    if (LoadLibrary(Path.Combine(dir, DllName)) == IntPtr.Zero) return;
                    _loaded = true;
                }
                Apply();
            }
            catch { IsActive = false; }   // must never break Word's startup
        }

        /// <summary>Sends the saved settings to the loaded DLL.</summary>
        public static void Apply()
        {
            if (!_loaded) return;
            try
            {
                var s = FootnoteLayoutSettings.Load();
                IsActive = (FtnLayConfigure(s.GapEnabled ? s.GapTwips : -1, 0) & 1) != 0;
            }
            catch { IsActive = false; }
        }
    }

    /// <summary>The user's footnote layout choices (registry, DocDesign section).</summary>
    public class FootnoteLayoutSettings
    {
        public const int WordGapTwips = 720;   // Word's own gap (0.5")
        public const int MaxGapTwips = 2880;   // 2"

        public bool GapEnabled;               // off = Word's gap
        public int GapTwips = WordGapTwips;

        public static FootnoteLayoutSettings Load() => new FootnoteLayoutSettings
        {
            GapEnabled = DocDesignSettings.GetInt("FtnGapEnabled", 0) != 0,
            GapTwips = Math.Max(0, Math.Min(MaxGapTwips, DocDesignSettings.GetInt("FtnGapTwips", WordGapTwips))),
        };

        public void Save()
        {
            DocDesignSettings.Save("FtnGapEnabled", GapEnabled ? 1 : 0);
            DocDesignSettings.Save("FtnGapTwips", GapTwips);
        }
    }
}
