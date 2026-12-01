using System.Collections.Generic;
using FtsLib;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// What the searcher and the engine need from a seforim corpus beyond the FtsLib seams:
    /// placements, snippet texts, index positions. Implemented by the corpus over ONE file
    /// (<see cref="SeforimDbFtsCorpus"/>, the only one used when no extra library is configured)
    /// and by the corpus over the main library plus the extra libraries
    /// (<see cref="SeforimDbFtsCompositeCorpus"/>), so both serve the same callers.
    /// Ids are global (<see cref="SeforimDb.SeforimDbLibraryId"/>).
    /// </summary>
    internal interface ISeforimDbFtsSearchCorpus : IFtsScopedCorpus, IFtsPlacedCorpus
    {
        /// <summary>Each book's block of index positions (first position, line count).</summary>
        Dictionary<long, (long First, long Count)> BookPositionRanges();

        /// <summary>The placement (book id, lineIndex) of each line; an id with no line is absent.</summary>
        Dictionary<long, FtsDocumentPlacement> FetchPlacements(IReadOnlyList<long> ids);

        /// <summary>The line's index position, given <see cref="BookPositionRanges"/>; null when it cannot be placed.</summary>
        long? PositionOfLine(long lineId, Dictionary<long, (long First, long Count)> books);

        /// <summary>The snippet texts of the lines, with neighbour context for the short ones.</summary>
        List<FtsSnippetText> FetchSnippetTexts(IReadOnlyList<long> lineIds, IReadOnlyCollection<long> shortLineIds);
    }
}
