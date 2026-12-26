namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// The file changed on disk (Word saved it) while the open copy holds unsaved edits. The copy stays open, so nothing is
/// lost; the message carries <see cref="Marker"/>: the page asks the user to keep this version (fastDocViewSaveEdits with
/// overwrite) or take the file's (fastDocViewEdit "revert").
/// </summary>
public sealed class FastDocViewChangedOutsideException(string detail)
    : Exception($"{Marker}: {detail}")
{
    public const string Marker = "FastDocViewChangedOutside";
}

/// <summary>
/// An edit, or a cut's check, was refused (nothing changed). The message is "<see cref="Marker"/>:&lt;reason&gt;: detail", the reason
/// one of <see cref="global::FastDocView.Docx.DocxEditRefusal"/> (all but Inconsistent, which is no refusal), so the page can say why;
/// data "block": the one that refused an edit of many (a Replace All), -1 when not told; "keptAt": where the unsaved edits are kept (ChangedOutside), when they are.
/// </summary>
public sealed class FastDocViewEditRefusedException(global::FastDocView.Docx.DocxEditRefusedException inner)
    : Exception($"{Marker}:{inner.Reason}: {inner.Message}", inner), ITypedServiceError
{
    public const string Marker = "FastDocViewEditRefused";

    public string ErrorCode => Marker;
    public IReadOnlyDictionary<string, string> ErrorData { get; } = DataOf(inner);

    private static Dictionary<string, string> DataOf(global::FastDocView.Docx.DocxEditRefusedException refused)
    {
        var data = new Dictionary<string, string>
        {
            ["reason"] = refused.Reason.ToString(), ["block"] = refused.Block.ToString(System.Globalization.CultureInfo.InvariantCulture),
        };
        if (refused.KeptAt is { } path) data["keptAt"] = path;
        return data;
    }
}

/// <summary>
/// An edit's place was past a paragraph's text or runs (the page and the file disagree; nothing changed). Typed to the
/// page (<see cref="ITypedServiceError"/>): code <see cref="Marker"/>, data "block" (-1 when not known) and "detail".
/// </summary>
public sealed class FastDocViewPlaceOutsideParagraphException(global::FastDocView.Docx.DocxPlaceOutsideParagraphException inner)
    : Exception(inner.Message, inner), ITypedServiceError
{
    public const string Marker = global::FastDocView.Docx.DocxPlaceOutsideParagraphException.Marker;

    public string ErrorCode => Marker;
    public IReadOnlyDictionary<string, string> ErrorData { get; } = new Dictionary<string, string>
    {
        ["block"] = inner.Block.ToString(System.Globalization.CultureInfo.InvariantCulture),
        ["detail"] = inner.Detail,
    };
}

/// <summary>
/// The save could not write the file: another program (Word) holds it open without sharing. Nothing was written and the
/// edits are kept; the message carries <see cref="Marker"/>, so the page tries again a little later.
/// </summary>
public sealed class FastDocViewFileBusyException(string detail, Exception inner)
    : Exception($"{Marker}: {detail}", inner)
{
    public const string Marker = "FastDocViewFileBusy";

    /// <summary>ERROR_SHARING_VIOLATION (32) or ERROR_LOCK_VIOLATION (33).</summary>
    public static bool IsBusy(System.IO.IOException exception) => (exception.HResult & 0xFFFF) is 32 or 33;
}
