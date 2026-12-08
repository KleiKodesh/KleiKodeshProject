using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Pardes's "pardes-clean-1" text cleaning (OpenModelCleaner.kt), step for step: tags become spaces, a closed
/// list of entities is decoded, gershayim / geresh become ASCII quotes, runs of white space become one space.
/// The model manifest names this id; another id needs another cleaner.
/// </summary>
public static partial class SemanticQueryCleaner
{
    public const string Id = "pardes-clean-1";

    [GeneratedRegex("<[^>]*>", RegexOptions.CultureInvariant)]
    private static partial Regex Tag();

    [GeneratedRegex("&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos|nbsp);", RegexOptions.CultureInvariant)]
    private static partial Regex Entity();

    [GeneratedRegex("[\\t\\n\\u000B\\f\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+", RegexOptions.CultureInvariant)]
    private static partial Regex Spaces();

    public static string Clean(string text)
    {
        var s = Tag().Replace(text, " ");
        if (s.Contains('&', StringComparison.Ordinal))
            s = Entity().Replace(s, m => Decode(m.Groups[1].Value) ?? m.Value);
        s = s.Replace('״', '"').Replace('׳', '\'');
        return Spaces().Replace(s, " ").Trim(' ');
    }

    private static string? Decode(string name)
    {
        switch (name)
        {
            case "amp": return "&";
            case "lt": return "<";
            case "gt": return ">";
            case "quot": return "\"";
            case "apos": return "'";
            case "nbsp": return " ";
        }
        bool hex = name.Length > 1 && (name[1] == 'x' || name[1] == 'X');
        if (!int.TryParse(hex ? name.AsSpan(2) : name.AsSpan(1), hex ? NumberStyles.AllowHexSpecifier : NumberStyles.None,
                CultureInfo.InvariantCulture, out int code))
            return null;
        if (code == 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return null;
        return char.ConvertFromUtf32(code);
    }
}
