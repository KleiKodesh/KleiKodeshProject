using System.Collections.Generic;

namespace FtsLib
{
    /// <summary>
    /// Optional companion to <see cref="IFtsOrderedCorpus"/>: each block (for the seforim library,
    /// a book) has scope keys - for example its own id and every category above it. The build
    /// writes them into the index with each of the block's documents, so a search can be confined
    /// to any set of them inside FTS5 itself (<see cref="FtsScope"/>).
    ///
    /// Keys are short ASCII words (letters and digits); the index keeps them apart from the text's
    /// own tokens (<see cref="FtsScopeTokens"/>).
    /// </summary>
    public interface IFtsScopedCorpus : IFtsOrderedCorpus
    {
        /// <summary>EVERY block's scope keys, by block id; a block without keys has an empty list.</summary>
        IReadOnlyDictionary<long, IReadOnlyList<string>> BlockScopeKeys();
    }
}
