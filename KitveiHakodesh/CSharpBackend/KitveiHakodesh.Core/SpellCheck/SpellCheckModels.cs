using MessagePack;

namespace KitveiHakodesh.Core.SpellCheck;

/// <summary>spellCheck: the misspelled words of each paragraph text, in the language given (BCP-47, "he").</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SpellCheckArgs
{
    public string Language { get; set; } = "he";
    public string[] Texts { get; set; } = [];
}

/// <summary>One misspelled word: UTF-16 offsets into its paragraph's text.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SpellCheckError
{
    public int Start { get; set; }
    public int Length { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class SpellCheckParagraph
{
    public SpellCheckError[] Errors { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class SpellCheckResult
{
    /// <summary>One per text, in order.</summary>
    public SpellCheckParagraph[] Paragraphs { get; set; } = [];
}

/// <summary>spellSuggest: the checker's suggestions for one word.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SpellSuggestArgs
{
    public string Language { get; set; } = "he";
    public string Word { get; set; } = "";
    public int Max { get; set; } = 5;
}
