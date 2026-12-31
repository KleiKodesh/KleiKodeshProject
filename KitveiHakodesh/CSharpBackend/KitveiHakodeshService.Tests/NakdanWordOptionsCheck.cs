using KitveiHakodesh.Core.Nakdan;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The vowelings offered for one word take the place of exactly the characters asked about: without their marks they are those
/// characters, whatever stands beside them. An option that held more was put beside what it repeated: an acronym's last letter
/// came again with every choice. Run: --nakdan-word-selftest
/// </summary>
internal static class NakdanWordOptionsCheck
{
    public static int Run()
    {
        int failures = 0;
        void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("  FAIL " + what); } }

        // off Windows the runtime beside the tests has its Windows name (Build/cloud/test.py), which the wrapper does not ask for by itself
        if (!OperatingSystem.IsWindows())
            System.Runtime.InteropServices.NativeLibrary.SetDllImportResolver(typeof(Microsoft.ML.OnnxRuntime.InferenceSession).Assembly,
                (name, _, _) => name.StartsWith("onnxruntime", StringComparison.OrdinalIgnoreCase) ? System.Runtime.InteropServices.NativeLibrary.Load(Path.Combine(AppContext.BaseDirectory, "onnxruntime.dll")) : 0);

        // context, the word in it (the part of an acronym too: what Word's own unit holds)
        foreach ((string context, string word) in new[]
        {
            ("כתב הרי\"ף בהלכה", "הרי\"ף"), ("כתב הרי״ף בהלכה", "הרי״ף"), ("כתב הרי\"ף בהלכה", "הרי"), ("אמר שלום, והלך", "שלום"),
            ("בית־ספר גדול", "בית־ספר"), ("בית-ספר גדול", "ספר"), ("אמר רִי\"ף כאן", "רִי\"ף"), ("(שלום)", "שלום"), ("רש\"י", "רש\"י"),
        })
        {
            List<string> options = NakdimonNakdan.WordOptions(context, context.IndexOf(word, StringComparison.Ordinal), word.Length);
            string plain = Plain(word);
            Check(options.Count > 1, $"{context}: {options.Count} options for {word}");
            Check(options.All(option => Plain(option) == plain), $"{context}: {word}: {string.Join(" | ", options)}");
            Check(options.Any(option => option != plain), $"{context}: {word}: no option has a mark");
        }
        Check(NakdimonNakdan.WordOptions("שלום", 2, 5).Count == 0 && NakdimonNakdan.WordOptions("שלום", -1, 2).Count == 0 && NakdimonNakdan.WordOptions("שלום", 1, 0).Count == 0, "a place outside the text has no options");
        Check(NakdimonNakdan.WordOptions(new string('א', 400), 0, 400).Count == 0, "a word longer than the model reads has none, not a cut one");

        Console.WriteLine(failures == 0 ? "nakdan word selftest: PASS" : $"nakdan word selftest: {failures} FAILED");
        return failures == 0 ? 0 : 1;
    }

    private static string Plain(string text) => string.Concat(text.Where(c => c is < '\u0591' or > '\u05C7' or '\u05BE'));
}
