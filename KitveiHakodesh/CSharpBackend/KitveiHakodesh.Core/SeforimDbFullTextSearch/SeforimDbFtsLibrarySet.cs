using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// The extra libraries the full-text index covers beside the main seforim.db, and how that set
    /// reaches the corpus and the index's provenance stamp. An EMPTY set (no extra library
    /// configured) means exactly the behaviour from before extra libraries existed: the plain
    /// one-file corpus and an unchanged stamp.
    /// </summary>
    public static class SeforimDbFtsLibrarySet
    {
        /// <summary>The configured extra libraries whose file is on disk, ascending by slot.</summary>
        public static IReadOnlyList<SeforimDbAdditionalLibrary> Current()
        {
            var all = SeforimDbAdditionalLibraries.GetAllIncludingDisabled();
            if (all.Count == 0) return Array.Empty<SeforimDbAdditionalLibrary>();
            var present = new List<SeforimDbAdditionalLibrary>(all.Count);
            foreach (var library in all) if (File.Exists(library.Path)) present.Add(library);
            present.Sort((a, b) => a.Slot.CompareTo(b.Slot));
            return present;
        }

        /// <summary>The corpus over the main library and <paramref name="libraries"/>: the plain
        /// one-file corpus when there are none, else the composite.</summary>
        internal static ISeforimDbFtsSearchCorpus OpenCorpus(string mainPath, string? bookOrder, IReadOnlyList<SeforimDbAdditionalLibrary> libraries) =>
            libraries.Count == 0
                ? new SeforimDbFtsCorpus(mainPath, bookOrder)
                : new SeforimDbFtsCompositeCorpus(mainPath, bookOrder, libraries);

        /// <summary>
        /// What the index stamp adds for the extra libraries: empty for none (so an index built
        /// without extra libraries keeps its stamp), else each library's slot, path, file size and
        /// modification time - any change to the set or to a library's file rebuilds the index. A library
        /// with Otzaria's personal-books folder adds ":lifted" (its folders join the main ones, see
        /// <see cref="SeforimDbCategoryGraph"/>), so only an index holding such a library rebuilds for it.
        /// </summary>
        public static string StampSuffix(IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
        {
            if (libraries.Count == 0) return "";
            var sb = new StringBuilder("|merged|libs=");   // "merged": the books sit in the merged catalog order (an older combined index was main first, then the libraries)
            for (int i = 0; i < libraries.Count; i++)
            {
                var library = libraries[i];
                var file = new FileInfo(library.Path);
                if (i > 0) sb.Append(',');
                sb.Append(library.Slot.ToString(CultureInfo.InvariantCulture)).Append(':')
                  .Append(library.Path.ToLowerInvariant()).Append(':');
                if (file.Exists)
                    sb.Append(file.Length.ToString(CultureInfo.InvariantCulture)).Append(':')
                      .Append(file.LastWriteTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture))
                      .Append(SeforimDbQueries.HasPersonalBooksRoot(library.Path) ? ":lifted" : "");
                else sb.Append("missing");
            }
            return sb.ToString();
        }

        /// <summary>Whether two sets name the same libraries (slot and path).</summary>
        public static bool SameLibraries(IReadOnlyList<SeforimDbAdditionalLibrary> a, IReadOnlyList<SeforimDbAdditionalLibrary> b)
        {
            if (a.Count != b.Count) return false;
            for (int i = 0; i < a.Count; i++)
                if (a[i].Slot != b[i].Slot || !string.Equals(a[i].Path, b[i].Path, StringComparison.OrdinalIgnoreCase)) return false;
            return true;
        }
    }
}
