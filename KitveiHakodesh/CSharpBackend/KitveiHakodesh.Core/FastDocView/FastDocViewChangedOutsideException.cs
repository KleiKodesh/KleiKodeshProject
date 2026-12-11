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
