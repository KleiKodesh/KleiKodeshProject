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
    /// <summary>Languages Windows had no dictionary for, and when: each call fails at once for a while, then Windows is asked again (the user may add the language).</summary>
    static readonly ConcurrentDictionary<string, (string Message, DateTime At)> Unsupported = new(StringComparer.OrdinalIgnoreCase);
    static readonly TimeSpan UnsupportedRetry = TimeSpan.FromMinutes(5);
    /// <summary>This thread entered COM as MTA.</summary>
    [ThreadStatic] static bool threadInCom;
    /// <summary>This thread is already single-threaded (RPC_E_CHANGED_MODE): its calls go to a pool (MTA) thread.</summary>
    [ThreadStatic] static bool threadIsSta;
    const int CoinitMultithreaded = 0;
    const int RpcEChangedMode = unchecked((int)0x80010106);

    [DllImport("ole32.dll")]
    static extern int CoCreateInstance(Guid* clsid, nint outer, int context, Guid* iid, nint* instance);
    [DllImport("ole32.dll")]
    static extern int CoInitializeEx(nint reserved, int coInit);
    [DllImport("ole32.dll")]
    static extern void CoTaskMemFree(nint pointer);

    static void* Slot(nint instance, int index) => (*(void***)instance)[index];
    static void Release(nint instance) { if (instance != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(instance, 2))(instance); }
    static void Check(int hr, string what) { if (hr < 0) throw new InvalidOperationException($"Windows spell checker: {what} failed (0x{hr:X8})."); }

    static void ThrowIfKnownUnsupported(string language)
    {
        if (!Unsupported.TryGetValue(language, out var known)) return;
        if (DateTime.UtcNow - known.At < UnsupportedRetry) throw new SpellCheckLanguageNotSupportedException(known.Message);
        Unsupported.TryRemove(language, out _);
    }

    /// <summary>
    /// Every thread that calls the checker enters the MTA first (a native-AOT thread is not made MTA for us); S_FALSE: fine.
    /// False on a thread already in a single-threaded apartment: the cached checkers were made in the MTA and are not
    /// to be called from there (no marshalling here), so the caller moves the call to an MTA thread (OnMtaThread).
    /// </summary>
    static bool EnsureThreadInMta()
    {
        if (threadInCom) return true;
        if (threadIsSta) return false;
        int init = CoInitializeEx(0, CoinitMultithreaded);
        if (init == RpcEChangedMode) { threadIsSta = true; return false; }
        Check(init, "CoInitializeEx");
        threadInCom = true;
        return true;
    }

    /// <summary>Runs `work` here when this thread is in the MTA, else on a thread-pool thread (never an STA) and waits.</summary>
    static T OnMtaThread<T>(Func<T> work) =>
        !OperatingSystem.IsWindows() ? throw new SpellCheckLanguageNotSupportedException("There is no spell checking dictionary here: it is Windows' own, and this is not Windows.") :
        EnsureThreadInMta() ? work() : Task.Run(() => { if (!EnsureThreadInMta()) throw new InvalidOperationException("Windows spell checker: no MTA thread."); return work(); }).GetAwaiter().GetResult();

    /// <summary>The checker for `language`; throws when Windows has no dictionary for it.</summary>
    static nint CheckerFor(string language)
    {
        if (!EnsureThreadInMta()) throw new InvalidOperationException("Windows spell checker: called on an STA thread.");
        if (Checkers.TryGetValue(language, out nint found)) return found;
        ThrowIfKnownUnsupported(language);
        lock (CreateLock)
        {
            if (Checkers.TryGetValue(language, out found)) return found;
            ThrowIfKnownUnsupported(language);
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
                    if (supported == 0)
                    {
                        string noDictionary = $"Windows has no spell checking dictionary for \"{language}\" (add the language in Windows settings).";
                        Unsupported[language] = (noDictionary, DateTime.UtcNow);
                        throw new SpellCheckLanguageNotSupportedException(noDictionary);
                    }
                    Check(((delegate* unmanaged[Stdcall]<nint, char*, nint*, int>)Slot(factory, 5))(factory, tag, &checker), "CreateSpellChecker");
                }
                Checkers[language] = checker;
                return checker;
            }
            finally { Release(factory); }
        }
    }

    /// <summary>The misspelled words of each text. With Hebrew only words holding a Hebrew letter count (English is the page's own checker's).</summary>
    public static SpellCheckResult CheckTexts(SpellCheckArgs args) => OnMtaThread(() => CheckTextsInMta(args));

    static SpellCheckResult CheckTextsInMta(SpellCheckArgs args)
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
    public static string[] Suggest(SpellSuggestArgs args) => OnMtaThread(() => SuggestInMta(args));

    static string[] SuggestInMta(SpellSuggestArgs args)
    {
        string word = args.Word ?? "";
        if (word.Length == 0) return [];
        string language = string.IsNullOrWhiteSpace(args.Language) ? "he" : args.Language;
        if (language.StartsWith("he", StringComparison.OrdinalIgnoreCase) && !HasHebrewLetter(word)) return [];
        nint checker = CheckerFor(language);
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
                string? suggestion = null;
                if (text != 0)
                {
                    if (hr == SOk && fetched > 0) suggestion = Marshal.PtrToStringUni(text);
                    CoTaskMemFree(text);
                }
                Check(hr, "IEnumString.Next");
                if (hr != SOk || fetched == 0) break;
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

/// <summary>Windows has no spell checking dictionary for the language (the message says which); the page stops asking.</summary>
public sealed class SpellCheckLanguageNotSupportedException(string message) : InvalidOperationException(message);
