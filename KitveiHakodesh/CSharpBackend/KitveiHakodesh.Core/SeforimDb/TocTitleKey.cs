using System.Text;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// A TOC title as a scanned edition's bookmark and the book's TOC can agree on it: the Hebrew letters and
    /// the amud marks ('.' and ':') only - spaces, quotes and numbering dropped. Two keys are the same title
    /// when equal or when one ends with the other (one may carry more words, such as the tractate's name or
    /// "daf", before the same daf and amud). THINKING only.
    /// </summary>
    public static class TocTitleKey
    {
        public static string Of(string text)
        {
            var key = new StringBuilder(text.Length);
            foreach (var c in text)
                if ((c >= 'א' && c <= 'ת') || c == '.' || c == ':') key.Append(c);
            return key.ToString();
        }

        public static bool Same(string a, string b)
        {
            if (a.Length == 0 || b.Length == 0) return false;
            return a == b || (b.Length >= 2 && a.EndsWith(b, System.StringComparison.Ordinal))
                || (a.Length >= 2 && b.EndsWith(a, System.StringComparison.Ordinal));
        }
    }
}
