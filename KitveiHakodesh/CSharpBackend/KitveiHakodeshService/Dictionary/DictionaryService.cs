using KitveiHakodeshService.Ipc;
using KitveiHakodeshService.SeforimDb;
using CoreDictionary = KitveiHakodesh.Core.Dictionary;

namespace KitveiHakodeshService.Dictionary;

/// <summary>
/// Transport wrapper over Core's dictionary: finds the database once and keeps a Core failure
/// from taking the RPC down. Every lookup is Core's (<see cref="CoreDictionary.DictionaryWordLookup"/>,
/// <see cref="CoreDictionary.DictionaryDbQueries"/>).
/// </summary>
public sealed class DictionaryService
{
    private readonly ILogger<DictionaryService> _logger;
    private readonly CoreDictionary.DictionaryDbQueries? _dictionary;
    private readonly CoreDictionary.DictionaryWordLookup? _wordLookup;

    public DictionaryService(ILogger<DictionaryService> logger, SeforimDbService seforim)
    {
        _logger = logger;

        // Locate() returns null when the dictionary is not installed. That is a STATE, not a
        // failure: every lookup below answers empty and the frontend shows "no entry".
        string? path = CoreDictionary.DictionaryDbQueries.Locate();
        if (path is null)
        {
            logger.LogWarning("Dictionary database not found - dictionary lookups will return empty.");
            return;
        }
        _dictionary = new CoreDictionary.DictionaryDbQueries(path);
        _wordLookup = new CoreDictionary.DictionaryWordLookup(_dictionary, seforim.Queries);
    }

    /// <summary>The dictionary page: everything shown for one word, in one call.</summary>
    public async Task<CoreDictionary.DictionaryWordPage> WordPageAsync(string word, CancellationToken ct)
    {
        if (_wordLookup is null) return new CoreDictionary.DictionaryWordPage { Headword = word.Trim() };
        try { return await _wordLookup.LookupAsync(word, ct).ConfigureAwait(false); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _logger.LogError(ex, "dictLookup failed");
            return new CoreDictionary.DictionaryWordPage { Headword = word.Trim() };
        }
    }

    /// <summary>The book-view abbreviation tooltip.</summary>
    public DictAbbrevResult AbbrevSenses(List<string>? candidates)
    {
        if (_dictionary is null) return new DictAbbrevResult();
        try
        {
            var match = _dictionary.AbbreviationSenses(candidates);
            return match.Found ? new DictAbbrevResult { Matched = match.MatchedCandidate, Rows = match.Senses } : new DictAbbrevResult();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "dictAbbrevSenses failed");
            return new DictAbbrevResult();
        }
    }
}
