using DocDesignTaskPane.Helpers;
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace DocDesignTaskPane.HebrewNumbering
{
    /// <summary>
    /// Loads native\hebnum.dll into Word's process and passes it the user's Hebrew numbering settings.
    /// The DLL patches Office's number-to-text function (MSO!MsoCchFormatLongNfc) in memory only, so Word's
    /// Hebrew formats (\* hebrew1, \* hebrew2, Hebrew footnote and page numbers) keep working past 392
    /// and follow the chosen style. Nothing on disk or in the documents changes; it runs on Word's own
    /// threads and starts none. Research: MsWordPatch\FINDINGS.md.
    /// 64-bit Office only (the DLL checks the exact Office build and stays inactive on any other).
    /// </summary>
    public static class HebrewNumberingFix
    {
        public const string DllName = "hebnum.dll";

        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport(DllName, CallingConvention = CallingConvention.Winapi)]
        static extern int HebnumConfigure(int enabled, int marks, int footnoteMarksNone, int taboo, int thousands, int alphabetic);

        static bool _loaded;

        /// <summary>True when the patch is installed in this Word (64-bit, recognised Office build).</summary>
        public static bool IsActive { get; private set; }

        /// <summary>Loads the DLL once and applies the saved settings. Never throws.</summary>
        public static void Load()
        {
            try
            {
                if (!_loaded)
                {
                    if (!Environment.Is64BitProcess) return;
                    // CodeBase, not Location: VSTO shadow-copies add-in assemblies to a cache folder without hebnum.dll
                    string dir = Path.GetDirectoryName(new Uri(typeof(HebrewNumberingFix).Assembly.CodeBase).LocalPath);
                    if (LoadLibrary(Path.Combine(dir, DllName)) == IntPtr.Zero) return;
                    _loaded = true;
                }
                Apply();
            }
            catch { IsActive = false; }   // the fix must never break Word's startup
        }

        /// <summary>Sends the saved settings to the loaded DLL.</summary>
        public static void Apply()
        {
            if (!_loaded) return;
            try
            {
                var s = HebrewNumberingSettings.Load();
                IsActive = HebnumConfigure(s.Enabled ? 1 : 0, s.Marks, s.FootnoteMarksNone ? 1 : 0,
                                           s.Taboo, s.Thousands, s.Alphabetic) != 0;
            }
            catch { IsActive = false; }
        }
    }

    /// <summary>The user's Hebrew numbering choices (registry, DocDesign section). Values match hebnum.c's enums.</summary>
    public class HebrewNumberingSettings
    {
        public bool Enabled = true;
        public int Marks;            // 0 none (Word's style), 1 gershayim/geresh ״ ׳, 2 ASCII " '
        public bool FootnoteMarksNone;
        public int Taboo;            // 0 off, 1 common (ער, דש), 2 full list
        public int Thousands;        // 0 letter+geresh, 1 letter+geresh+space, 2 dropped, 3 word (אלף), 4 repeated ת
        public int Alphabetic;       // hebrew2: 0 Word's (ת per round of 22), 1 gematria

        public static HebrewNumberingSettings Load() => new HebrewNumberingSettings
        {
            Enabled = DocDesignSettings.GetInt("HebNumEnabled", 1) != 0,
            Marks = DocDesignSettings.GetInt("HebNumMarks", 0),
            FootnoteMarksNone = DocDesignSettings.GetInt("HebNumFootnoteMarksNone", 0) != 0,
            Taboo = DocDesignSettings.GetInt("HebNumTaboo", 0),
            Thousands = DocDesignSettings.GetInt("HebNumThousands", 0),
            Alphabetic = DocDesignSettings.GetInt("HebNumAlphabetic", 0),
        };

        public void Save()
        {
            DocDesignSettings.Save("HebNumEnabled", Enabled ? 1 : 0);
            DocDesignSettings.Save("HebNumMarks", Marks);
            DocDesignSettings.Save("HebNumFootnoteMarksNone", FootnoteMarksNone ? 1 : 0);
            DocDesignSettings.Save("HebNumTaboo", Taboo);
            DocDesignSettings.Save("HebNumThousands", Thousands);
            DocDesignSettings.Save("HebNumAlphabetic", Alphabetic);
        }
    }
}
