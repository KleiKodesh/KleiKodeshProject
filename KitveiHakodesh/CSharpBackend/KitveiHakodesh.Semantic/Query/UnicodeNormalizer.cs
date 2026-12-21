using System.Runtime.InteropServices;
using System.Text;

namespace KitveiHakodesh.Semantic.Query;

/// <summary>
/// Unicode normalization that works in the service: it runs with InvariantGlobalization, where
/// <see cref="string.Normalize(NormalizationForm)"/> returns non-ASCII text unchanged without a word, so a query with
/// pre-composed Hebrew letters (U+FB2A...) reached the models as unknown words. Windows' own NormalizeString does not
/// depend on that setting.
/// </summary>
/// <remarks>Known limit (not matched): the Rust path's HF tokenizers normalize with Unicode 9.0 tables and the Daas cleaner
/// with Unicode 18; Windows has its own version, so a character whose normalization changed between those versions
/// (new since Unicode 9, mostly symbols and historic scripts) can normalize otherwise. The query-parity leg checked
/// the real queries (identical, until it went with the engine's semantic code in part 5).</remarks>
internal static class UnicodeNormalizer
{
    private const int ErrorInsufficientBuffer = 122;

    [DllImport("normaliz.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern int NormalizeString(int form, string source, int sourceLength, [Out] char[]? destination, int destinationLength);

    public static string Normalize(string s, NormalizationForm form)
    {
        if (s.Length == 0 || System.Text.Ascii.IsValid(s)) return s;
        if (!OperatingSystem.IsWindows()) return s.Normalize(form);
        return TryNormalize(s, form) ?? NormalizeAround(s, form);
    }

    /// <summary>Windows' NormalizeString; null when it rejects the text.</summary>
    private static string? TryNormalize(string s, NormalizationForm form)
    {
        // NormalizationForm has the values of Windows' NORM_FORM (C 1, D 2, KC 5, KD 6). The first length is an estimate.
        int size = NormalizeString((int)form, s, s.Length, null, 0);
        while (size > 0)
        {
            var buffer = new char[size];
            int n = NormalizeString((int)form, s, s.Length, buffer, size);
            if (n > 0) return new string(buffer, 0, n);
            if (Marshal.GetLastPInvokeError() != ErrorInsufficientBuffer) return null;
            size = Math.Max(-n, size * 2);
        }
        return null;
    }

    /// <summary>
    /// Windows rejected the text (a code point its tables lack, a noncharacter, a lone surrogate): the Rust
    /// normalizer passes such characters through, so they are kept as they are and the runs between them
    /// normalized. Such a code point is a starter (combining class 0), so splitting at it changes nothing else.
    /// </summary>
    private static string NormalizeAround(string s, NormalizationForm form)
    {
        var output = new StringBuilder(s.Length);
        int runStart = 0;
        for (int i = 0; i < s.Length;)
        {
            int len = char.IsSurrogatePair(s, i) ? 2 : 1;
            string one = s.Substring(i, len);
            if (!System.Text.Ascii.IsValid(one) && TryNormalize(one, form) == null)
            {
                if (i > runStart) output.Append(TryNormalize(s.Substring(runStart, i - runStart), form) ?? s.Substring(runStart, i - runStart));
                output.Append(one);
                runStart = i + len;
            }
            i += len;
        }
        if (runStart < s.Length) output.Append(TryNormalize(s.Substring(runStart), form) ?? s.Substring(runStart));
        return output.ToString();
    }
}
