using System.Collections.Generic;
using SeforimSearch.Engine;

namespace FtsLib
{
    /// <summary>
    /// Optional companion to <see cref="IFtsOrderedCorpus"/>: the raw rows Otzaria's semantic search
    /// reads (content as stored, a leading BOM kept, with the lines' notes). The build gives each book's
    /// rows to the engine (its chunk keys, which map Otzaria's vectors to lines); a semantic search
    /// asks for the rows of the lines it resolves.
    /// </summary>
    public interface IFtsSemanticRowsCorpus
    {
        /// <summary>A real book's rows in reading order (lineIndex, id), each with its notes;
        /// null for a block that is not a real book (a notes book).</summary>
        IList<VectorRow>? SemanticRowsOfBook(long blockId);

        /// <summary>The rows of these line ids (a missing line reads as empty), in the given order.</summary>
        IList<VectorRow> SemanticRows(IReadOnlyList<long> lineIds);
    }
}
