using System.Text;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The text cleaning of Otzaria's Daas model (normalization version 4, daas_clean.rs; the engine cleans the library's
/// lines the same way), step for step: tags become spaces, NFKC, U+0591..U+05C7 removed (the maqaf too), runs of white
/// space one space, gershayim / geresh ASCII quotes. Entities stay as they are.
/// </summary>
public static partial class DaasQueryCleaner
{
    [GeneratedRegex("<[^>]+>", RegexOptions.CultureInvariant)]
    private static partial Regex Tag();

    public static string Clean(string text)
    {
        string s = UnicodeNormalizer.Normalize(Tag().Replace(text, " "), NormalizationForm.FormKC);
        var output = new StringBuilder(s.Length);
        bool space = false;
        foreach (char ch in s)
        {
            if (ch is >= '\u0591' and <= '\u05C7') continue;
            if (IsSpace(ch)) { space = output.Length > 0; continue; }
            if (space) { output.Append(' '); space = false; }
            output.Append(ch switch { '\u05F4' => '"', '\u05F3' => '\'', _ => ch });
        }
        return output.ToString();
    }

    /// <summary>Rust's White_Space plus U+001C..U+001F (Python's str.isspace).</summary>
    private static bool IsSpace(char c) =>
        c is (>= '\t' and <= '\r') or (>= '\u001C' and <= ' ') or '\u0085' or '\u00A0' or '\u1680'
            or (>= '\u2000' and <= '\u200A') or '\u2028' or '\u2029' or '\u202F' or '\u205F' or '\u3000';
}
