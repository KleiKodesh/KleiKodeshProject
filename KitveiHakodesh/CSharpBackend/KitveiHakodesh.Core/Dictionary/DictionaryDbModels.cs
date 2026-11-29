using System.Collections.Generic;
using MessagePack;

namespace KitveiHakodesh.Core.Dictionary
{
    /// <summary>
    /// One sense of one headword. <see cref="Nikud"/> is the pointed spelling, stored per
    /// SENSE rather than per word so homographs that differ only in pointing stay distinct.
    /// <see cref="Source"/> names the lexicon it came from.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionarySense
    {
        public string Headword { get; set; } = "";
        public string? Nikud { get; set; }
        public string Text { get; set; } = "";
        public string? Source { get; set; }
        public int? SourceId { get; set; }
        /// <summary>Dicta's rank of this meaning for the headword (1 = likeliest); null when unranked.</summary>
        public int? Rank { get; set; }
    }

    /// <summary>A related word and the relation that connects it.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionaryLink
    {
        public string Kind { get; set; } = "";
        public string Word { get; set; } = "";
    }

    /// <summary>
    /// The result of an exact lookup. <see cref="WordExists"/> separates "no such word" from
    /// "the word is known but has no senses" — the caller shows different things for those,
    /// and an empty row list alone cannot tell them apart.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionaryExactResult
    {
        public List<DictionarySense> Senses { get; set; } = new List<DictionarySense>();
        public bool WordExists { get; set; }
    }

    /// <summary>
    /// Which expansion of an abbreviation resolved, and its senses.
    /// <see cref="MatchedCandidate"/> is null when none did.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionaryAbbreviationMatch
    {
        public string? MatchedCandidate { get; set; }
        public List<DictionarySense> Senses { get; set; } = new List<DictionarySense>();

        [IgnoreMember]
        public bool Found => MatchedCandidate != null;
    }
    /// <summary>
    /// Where a headword of a seforim.db reference work (metzudat, malbim, menachem, aruch,
    /// micropedia) sits: the book by TITLE (ids change between library builds) and the
    /// line by lineIndex. The caller fetches the line itself from seforim.db.
    /// </summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class SeforimHeadwordPointer
    {
        public string Source { get; set; } = "";
        public string BookTitle { get; set; } = "";
        public int LineIndex { get; set; }
        public string Word { get; set; } = "";
    }

    /// <summary>A מצודת ציון / מלבי"ם entry: the bold headword and its definition.</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionaryBoldEntry
    {
        public string Word { get; set; } = "";
        public string Definition { get; set; } = "";
        public string BookTitle { get; set; } = "";
        public int BookId { get; set; }
        public int LineId { get; set; }
        public int LineIndex { get; set; }
    }

    /// <summary>An entry of מחברת מנחם, ספר הערוך or מיקרופדיה (Text is plain, HTML removed).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionaryReferenceEntry
    {
        public string Word { get; set; } = "";
        public string Text { get; set; } = "";
        public int BookId { get; set; }
        public int LineId { get; set; }
        public int LineIndex { get; set; }
    }

    /// <summary>Everything the dictionary page shows for one word (<see cref="DictionaryWordLookup"/>).</summary>
    [MessagePackObject(keyAsPropertyName: true)]
    public sealed class DictionaryWordPage
    {
        public string Headword { get; set; } = "";
        /// <summary>The word itself was found (not only by prefix / contains).</summary>
        public bool IsExact { get; set; }
        public List<DictionarySense> Senses { get; set; } = new List<DictionarySense>();
        public List<DictionarySense> Radak { get; set; } = new List<DictionarySense>();
        public List<DictionaryBoldEntry> Metzudat { get; set; } = new List<DictionaryBoldEntry>();
        public List<DictionaryBoldEntry> Malbim { get; set; } = new List<DictionaryBoldEntry>();
        public List<DictionaryReferenceEntry> MenachemRows { get; set; } = new List<DictionaryReferenceEntry>();
        public List<DictionaryReferenceEntry> MicropediaRows { get; set; } = new List<DictionaryReferenceEntry>();
        public List<DictionaryReferenceEntry> AruchRows { get; set; } = new List<DictionaryReferenceEntry>();
        public List<DictionaryLink> Links { get; set; } = new List<DictionaryLink>();
        public List<string> Synonyms { get; set; } = new List<string>();
        public List<string> Variants { get; set; } = new List<string>();
        public List<string> KetivSuggestions { get; set; } = new List<string>();
        public List<string> LevenshteinSuggestions { get; set; } = new List<string>();
        /// <summary>For the no-results bar (only when not exact): the כתיב forms, else the nearest headwords.</summary>
        public List<string> Suggestions { get; set; } = new List<string>();
    }
}
