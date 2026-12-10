namespace KitveiHakodesh.Core.Common
{
    /// <summary>
    /// RULE (user, 2026-12-10), for the local file search and HebrewBooks: a typed word of 1-2
    /// letters matches only the START of a word; 3+ letters match anywhere inside a word. Results
    /// are NEVER capped, for any length: a short word is made fast by matching less (word starts),
    /// not by dropping results.
    /// </summary>
    internal static class ShortSearchWordRule
    {
        public const int WordStartOnlyMaxLength = 2;

        public static bool IsWordStartOnly(string word) => word.Length <= WordStartOnlyMaxLength;
    }
}
