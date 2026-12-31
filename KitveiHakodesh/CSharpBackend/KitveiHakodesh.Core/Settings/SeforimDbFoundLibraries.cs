using System;
using System.Collections.Generic;
using System.IO;

namespace KitveiHakodesh.Core.Settings
{
    /// <summary>One library found on this computer: whose it is and its seforim.db.</summary>
    public sealed class SeforimDbFoundLibrary
    {
        public SeforimDbFoundLibrary(string app, string path) { App = app; Path = path; }
        /// <summary>"otzaria", "zayit", "pardes" or "own" (the copy this app downloads).</summary>
        public string App { get; }
        public string Path { get; }
    }

    /// <summary>Every library in the places the known apps keep theirs, for the user to choose from.</summary>
    public static class SeforimDbFoundLibraries
    {
        public static List<SeforimDbFoundLibrary> List()
        {
            var candidates = new List<SeforimDbFoundLibrary> { new("otzaria", SeforimDbPathResolver.OtzariaDatabasePath) };
            foreach (string path in SeforimDbPathResolver.OtzariaElsewhere()) candidates.Add(new("otzaria", path));
            candidates.Add(new("zayit", SeforimDbPathResolver.ZayitDatabasePath));
            foreach (string path in PardesDbLocation.Candidates()) candidates.Add(new("pardes", path));
            candidates.Add(new("own", SeforimLibraryDownload.SeforimLibraryDownloadLocations.DatabasePath));
            return Existing(candidates);
        }

        /// <summary>The candidates whose file is there, each file once.</summary>
        public static List<SeforimDbFoundLibrary> Existing(IEnumerable<SeforimDbFoundLibrary> candidates)
        {
            var found = new List<SeforimDbFoundLibrary>();
            foreach (var candidate in candidates)
                if (File.Exists(candidate.Path) && !found.Exists(f => SamePath(f.Path, candidate.Path)))
                    found.Add(candidate);
            return found;
        }

        public static bool SamePath(string a, string b)
        {
            try { return string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase); }
            catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException) { return false; }
        }
    }
}
