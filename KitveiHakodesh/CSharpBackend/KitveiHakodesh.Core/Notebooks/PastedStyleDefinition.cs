using System;
using System.Globalization;
using System.Linq;
using System.Security;
using System.Text;
using KitveiHakodesh.Core.FastDocView;

namespace KitveiHakodesh.Core.Notebooks;

/// <summary>
/// The w:style element of a paragraph style a paste brings (<see cref="FastDocViewPastedStyle"/>), for a notebook that has no style of
/// its name: based on the notebook's own text, with only what the source says differently. Elements in CT_Style / CT_PPr / CT_RPr order.
/// </summary>
internal static class PastedStyleDefinition
{
    private const string W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    private const int MaxTwips = 31680;        // 22 inches, Word's largest measure

    public static string Of(string name, FastDocViewPastedStyle look, string? basedOnStyleId)
    {
        var xml = new StringBuilder();
        xml.Append($"<w:style xmlns:w=\"{W}\" w:type=\"paragraph\"{(IsWordsOwn(name) ? "" : " w:customStyle=\"1\"")} w:styleId=\"{IdOf(name)}\"><w:name w:val=\"{Escape(name)}\"/>");
        if (basedOnStyleId is not null) xml.Append($"<w:basedOn w:val=\"{Escape(basedOnStyleId)}\"/>");
        if (look.Gallery) xml.Append("<w:qFormat/>");

        xml.Append("<w:pPr>");
        if (IsHex(look.Shading)) xml.Append($"<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{look.Shading}\"/>");
        if (look.SpaceBefore is not null || look.SpaceAfter is not null || look.Line is > 0)
        {
            xml.Append("<w:spacing");
            Number(xml, "before", look.SpaceBefore, 0);
            Number(xml, "after", look.SpaceAfter, 0);
            if (look.Line is > 0)
            {
                Number(xml, "line", look.Line, 1);
                xml.Append($" w:lineRule=\"{(look.LineRule is "exact" or "atLeast" ? look.LineRule : "auto")}\"");
            }
            xml.Append("/>");
        }
        if (look.IndentStart is not null || look.IndentEnd is not null || look.FirstLine is not null)
        {
            xml.Append("<w:ind");
            Number(xml, "left", look.IndentStart, -MaxTwips);        // w:left is the start side, w:right the end (Word)
            Number(xml, "right", look.IndentEnd, -MaxTwips);
            if (look.FirstLine is < 0) Number(xml, "hanging", -look.FirstLine, 0);
            else Number(xml, "firstLine", look.FirstLine, 0);
            xml.Append("/>");
        }
        if (look.Alignment is "left" or "center" or "right" or "both") xml.Append($"<w:jc w:val=\"{look.Alignment}\"/>");
        if (look.OutlineLevel is >= 0 and <= 8) xml.Append($"<w:outlineLvl w:val=\"{look.OutlineLevel}\"/>");
        xml.Append("</w:pPr><w:rPr>");

        string font = Escape(look.FontName), bidiFont = Escape(look.BidiFontName);
        if (font.Length > 0 || bidiFont.Length > 0)
        {
            xml.Append("<w:rFonts");
            if (font.Length > 0) xml.Append($" w:ascii=\"{font}\" w:hAnsi=\"{font}\"");
            if (bidiFont.Length > 0) xml.Append($" w:cs=\"{bidiFont}\"");
            xml.Append("/>");
        }
        foreach ((string toggle, bool? given) in new[] { ("b", look.Bold), ("bCs", look.BidiBold), ("i", look.Italic), ("iCs", look.BidiItalic) })
            if (given is { } isOn) xml.Append(isOn ? $"<w:{toggle}/>" : $"<w:{toggle} w:val=\"0\"/>");
        if (IsHex(look.Color)) xml.Append($"<w:color w:val=\"{look.Color}\"/>");
        if (look.SizeHalfPoints is >= 2 and <= 3276) xml.Append($"<w:sz w:val=\"{look.SizeHalfPoints}\"/>");
        if (look.BidiSizeHalfPoints is >= 2 and <= 3276) xml.Append($"<w:szCs w:val=\"{look.BidiSizeHalfPoints}\"/>");
        if (look.Underline is { } underline) xml.Append($"<w:u w:val=\"{(underline ? "single" : "none")}\"/>");
        return xml.Append("</w:rPr></w:style>").ToString();
    }

    /// <summary>Word's own paragraph styles by name (the usual ones, from memory): every other is the user's, marked custom, so it can be renamed and deleted.</summary>
    private static bool IsWordsOwn(string name) => System.Text.RegularExpressions.Regex.IsMatch(name,
        "^(Normal.*|(heading|toc|index) [1-9]|Title|Subtitle|Quote|Intense Quote|No Spacing|List.*|Body Text.*|Block Text|Plain Text|header|footer|caption|footnote text|endnote text|annotation .*|Balloon Text|Bibliography|TOC Heading|Closing|Signature|Date|Salutation)$",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    private static void Number(StringBuilder xml, string attribute, int? value, int least)
    {
        if (value is { } number) xml.Append($" w:{attribute}=\"{Math.Min(Math.Max(number, least), MaxTwips).ToString(CultureInfo.InvariantCulture)}\"");
    }

    /// <summary>An id no Word style has, the same for the same name (FNV-1a of it, case ignored as style names are).</summary>
    private static string IdOf(string name)
    {
        ulong hash = 14695981039346656037;
        foreach (char c in name.ToUpperInvariant()) hash = unchecked((hash ^ c) * 1099511628211);
        return "Pasted" + hash.ToString("X16", CultureInfo.InvariantCulture);
    }

    private static bool IsHex(string? color) => color is { Length: 6 } && color.All(Uri.IsHexDigit);

    /// <summary>As attribute text; what XML cannot hold is dropped (the page sends names without it).</summary>
    private static string Escape(string? text) => SecurityElement.Escape(string.Concat((text ?? "").Trim().Where(c => !char.IsControl(c) && c is not ('\uFFFE' or '\uFFFF')))) ?? "";
}
