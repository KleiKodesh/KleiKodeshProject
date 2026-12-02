using Microsoft.Office.Interop.Word;
using System.Collections.Generic;

namespace RegexFindTaskPane.Search
{
    /// <summary>
    /// Abstracts all Word Interop access so the model (RegexSearch) and ViewModel
    /// never reference Vsto, Globals, or any infrastructure directly.
    /// Implemented once in RegexFindTaskPane.Helpers.WordService and injected at construction.
    /// </summary>
    public interface IWordService
    {
        Application Application { get; }
        Document ActiveDocument { get; }
        Selection Selection { get; }

        /// <summary>
        /// Reads the in-use style names of the active document in short UI-thread slices (Word
        /// stays responsive) and hands the finished list to <paramref name="done"/>; null when the
        /// read failed, so the caller keeps its previous list.
        /// </summary>
        void LoadStyleNames(System.Action<List<string>> done);

        /// <summary>
        /// The active document's total style count, or -1 with no document. One
        /// COM read, used as a cheap has-anything-changed check before paying for
        /// a full GetStyleNames enumeration.
        /// </summary>
        int GetStylesCount();
    }
}
