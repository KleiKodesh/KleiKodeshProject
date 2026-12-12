using System.Collections.Concurrent;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.SpellCheck;

/// <summary>
/// Spell checking through Windows' own spell checker (spellcheck.h: ISpellCheckerFactory / ISpellChecker), with the
/// dictionaries of the languages the user installed (Hebrew included). COM is called through its vtables with function
/// pointers: no runtime marshalling or reflection, so it works under native AOT. One checker per language, made on first
/// use; the API's objects are free-threaded.
/// </summary>
public static unsafe class WindowsSpellChecker
{
    static readonly Guid FactoryClsid = new("7AB36653-1796-484B-BDFA-E74F1DB7C1DC");
    static readonly Guid FactoryIid = new("8E018A9D-2415-4677-BF08-794EA61F94BB");
    const int ClsctxInprocServer = 1;
    const int SOk = 0;
    // CORRECTIVE_ACTION
    const int ActionGetSuggestions = 1;
    const int ActionReplace = 2;

    static readonly ConcurrentDictionary<string, nint> Checkers = new(StringComparer.OrdinalIgnoreCase);
    static readonly object CreateLock = new();

    [DllImport("ole32.dll")]
    static extern int CoCreateInstance(Guid* clsid, nint outer, int context, Guid* iid, nint* instance);
    [DllImport("ole32.dll")]
    static extern void CoTaskMemFree(nint pointer);

    static void* Slot(nint instance, int index) => (*(void***)instance)[index];
    static void Release(nint instance) { if (instance != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(instance, 2))(instance); }
    static void Check(int hr, string what) { if (hr < 0) throw new InvalidOperationException($"Windows spell checker: {what} failed (0x{hr:X8})."); }

    /// <summary>The checker for `language`; throws when Windows has no dictionary for it.</summary>
    static nint CheckerFor(string language)
    {
        if (Checkers.TryGetValue(language, out nint found)) return found;
        lock (CreateLock)
        {
            if (Checkers.TryGetValue(language, out found)) return found;
            nint factory = 0;
            Guid clsid = FactoryClsid, iid = FactoryIid;
            Check(CoCreateInstance(&clsid, 0, ClsctxInprocServer, &iid, &factory), "creating the spell checker factory");
            try
            {
                int supported = 0;
                nint checker = 0;
                fixed (char* tag = language)
                {
                    Check(((delegate* unmanaged[Stdcall]<nint, char*, int*, int>)Slot(factory, 4))(factory, tag, &supported), "IsSupported");
                    if (supported == 0) throw new InvalidOperationException($"Windows has no spell checking dictionary for \"{language}\" (add the language in Windows settings).");
                    Check(((delegate* unmanaged[Stdcall]<nint, char*, nint*, int>)Slot(factory, 5))(factory, tag, &checker), "CreateSpellChecker");
                }
                Checkers[language] = checker;
                return checker;
            }
            finally { Release(factory); }
        }
    }

    /// <summary>The misspelled words of each text. With Hebrew only words holding a Hebrew letter count (English is the page's own checker's).</summary>
    public static SpellCheckResult CheckTexts(SpellCheckArgs args)
    {
        string language = string.IsNullOrWhiteSpace(args.Language) ? "he" : args.Language;
        nint checker = CheckerFor(language);
        bool hebrewOnly = language.StartsWith("he", StringComparison.OrdinalIgnoreCase);
        var texts = args.Texts ?? [];
        var paragraphs = new SpellCheckParagraph[texts.Length];
        for (int i = 0; i < texts.Length; i++)
            paragraphs[i] = new SpellCheckParagraph { Errors = CheckText(checker, texts[i] ?? "", hebrewOnly) };
        return new SpellCheckResult { Paragraphs = paragraphs };
    }

    static SpellCheckError[] CheckText(nint checker, string text, bool hebrewOnly)
    {
        if (text.Length == 0) return [];
        nint errors = 0;
        fixed (char* chars = text)
            Check(((delegate* unmanaged[Stdcall]<nint, char*, nint*, int>)Slot(checker, 4))(checker, chars, &errors), "Check");
        var found = new List<SpellCheckError>();
        try
        {
            while (true)
            {
                nint error = 0;
                int hr = ((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(errors, 3))(errors, &error);
                Check(hr, "IEnumSpellingError.Next");
                if (hr != SOk || error == 0) break;
                try
                {
                    uint start = 0, length = 0;
                    int action = 0;
                    Check(((delegate* unmanaged[Stdcall]<nint, uint*, int>)Slot(error, 3))(error, &start), "StartIndex");
                    Check(((delegate* unmanaged[Stdcall]<nint, uint*, int>)Slot(error, 4))(error, &length), "Length");
                    Check(((delegate* unmanaged[Stdcall]<nint, int*, int>)Slot(error, 5))(error, &action), "CorrectiveAction");
                    // a repeated word (delete) is not a misspelling
                    if (action != ActionGetSuggestions && action != ActionReplace) continue;
                    if (start + length > (uint)text.Length || length == 0) continue;
                    if (hebrewOnly && !HasHebrewLetter(text.AsSpan((int)start, (int)length))) continue;
                    found.Add(new SpellCheckError { Start = (int)start, Length = (int)length });
                }
                finally { Release(error); }
            }
        }
        finally { Release(errors); }
        return [.. found];
    }

    /// <summary>Up to `Max` suggestions for the word, best first.</summary>
    public static string[] Suggest(SpellSuggestArgs args)
    {
        string word = args.Word ?? "";
        if (word.Length == 0) return [];
        nint checker = CheckerFor(string.IsNullOrWhiteSpace(args.Language) ? "he" : args.Language);
        int max = args.Max <= 0 ? 5 : args.Max;
        nint strings = 0;
        fixed (char* chars = word)
            Check(((delegate* unmanaged[Stdcall]<nint, char*, nint*, int>)Slot(checker, 5))(checker, chars, &strings), "Suggest");
        var suggestions = new List<string>();
        try
        {
            while (suggestions.Count < max)
            {
                nint text = 0;
                uint fetched = 0;
                int hr = ((delegate* unmanaged[Stdcall]<nint, uint, nint*, uint*, int>)Slot(strings, 3))(strings, 1, &text, &fetched);
                Check(hr, "IEnumString.Next");
                if (hr != SOk || fetched == 0) break;
                string? suggestion = Marshal.PtrToStringUni(text);
                CoTaskMemFree(text);
                if (!string.IsNullOrEmpty(suggestion) && suggestion != word) suggestions.Add(suggestion);
            }
        }
        finally { Release(strings); }
        return [.. suggestions];
    }

    static bool HasHebrewLetter(ReadOnlySpan<char> word)
    {
        foreach (char c in word) if (c >= 'א' && c <= 'ת') return true;
        return false;
    }
}
