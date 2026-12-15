using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Unicode normalization that works in the service: it runs with InvariantGlobalization, where
/// <see cref="string.Normalize(NormalizationForm)"/> returns non-ASCII text unchanged without a word, so a query with
/// pre-composed Hebrew letters (U+FB2A...) reached the models as unknown words. Windows' own NormalizeString does not
/// depend on that setting.
/// </summary>
internal static class UnicodeNormalizer
{
    private const int ErrorInsufficientBuffer = 122;

    [DllImport("normaliz.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern int NormalizeString(int form, string source, int sourceLength, [Out] char[]? destination, int destinationLength);

    public static string Normalize(string s, NormalizationForm form)
    {
        if (s.Length == 0 || System.Text.Ascii.IsValid(s)) return s;
        if (!OperatingSystem.IsWindows()) return s.Normalize(form);
        // NormalizationForm has the values of Windows' NORM_FORM (C 1, D 2, KC 5, KD 6). The first length is an estimate.
        int size = NormalizeString((int)form, s, s.Length, null, 0);
        while (size > 0)
        {
            var buffer = new char[size];
            int n = NormalizeString((int)form, s, s.Length, buffer, size);
            if (n > 0) return new string(buffer, 0, n);
            if (Marshal.GetLastPInvokeError() != ErrorInsufficientBuffer) break;
            size = Math.Max(-n, size * 2);
        }
        throw new ArgumentException("The text is not valid Unicode", nameof(s), new Win32Exception(Marshal.GetLastPInvokeError()));
    }
}
