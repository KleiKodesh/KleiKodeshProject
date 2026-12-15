#nullable enable
namespace KitveiHakodesh.Core.LocalFiles
{
    /// <summary>
    /// File types typed in the file search: a whole word that is an indexed extension, with or
    /// without its dot ("pdf", ".docx"). The files of that type come first; a file that only holds
    /// the word in its name or a folder is still found, below them (RankKeys.FileTypeMatch). A type
    /// covers the extensions that start with it ("doc": .doc, .docx, .docm). Several types: files
    /// matching any of them.
    /// </summary>
    internal static class LocalFileTypeWords
    {
        /// <summary>The extension a typed word names, lower-cased with its dot; null = an ordinary word.</summary>
        public static string? ExtensionOf(string word)
        {
            string extension = (word.StartsWith('.') ? word : "." + word).ToLowerInvariant();
            // A dot inside the word is a file name ("berachot.pdf"), not a type.
            return extension.LastIndexOf('.') == 0 && LocalFileIndexMftCrawler.IsAllowedExtension(extension) ? extension : null;
        }

        /// <summary>True when the file is of one of the types (none typed: false).</summary>
        public static bool IsOfType(string path, List<string> extensions)
        {
            if (extensions.Count == 0) return false;
            string name = LocalFileNameWords.FileName(path);
            int dot = name.LastIndexOf('.');
            if (dot < 0) return false;
            foreach (string extension in extensions)
                if (name.AsSpan(dot).StartsWith(extension, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        /// <summary>What a file must hold, as groups of alternatives: each ordinary word alone, all the types together.</summary>
        public static List<string[]> Conditions(string[] words)
        {
            var conditions = new List<string[]>();
            foreach (string word in words)
                if (ExtensionOf(word) is null) conditions.Add(new[] { word });
            string[] types = Array.FindAll(words, w => ExtensionOf(w) is not null);
            if (types.Length > 0) conditions.Add(types);
            return conditions;
        }
    }
}
