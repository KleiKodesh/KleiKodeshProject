using System;
using System.Collections.Generic;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Semantic.ChunkKeys;

namespace KitveiHakodesh.Core.SemanticSearch
{
    /// <summary>
    /// seforim.db as the C# semantic port's library (<see cref="IChunkKeyLibrary"/>): the books the full-text index
    /// lays out (catalog order, notes books left out), and a book's rows read from the database only as asked - a
    /// window of rows (<see cref="RowsOfBook(long, int, int)"/>) reads only those rows and their notes. Nothing is
    /// kept between calls but the book ids. One connection, calls serialized (the corpus is single-threaded).
    /// </summary>
    public sealed class SeforimDbChunkKeyLibrary : IChunkKeyLibrary, IDisposable
    {
        private readonly SeforimDbFtsCorpus _corpus;
        private readonly object _lock = new();
        private IReadOnlyList<long>? _books;

        public SeforimDbChunkKeyLibrary(string databasePath)
        {
            _corpus = new SeforimDbFtsCorpus(databasePath, scanTuning: false);
        }

        /// <inheritdoc/>
        public IReadOnlyList<long> BookIds()
        {
            lock (_lock)
            {
                if (_books != null) return _books;
                var books = new List<long>();
                foreach (var (block, _) in _corpus.BlocksInResultOrder())
                    if (!SeforimDbNoteIds.TryDecodeBook(block, out _)) books.Add(block);
                return _books = books;
            }
        }

        /// <inheritdoc/>
        public IReadOnlyList<ChunkKeyRow> RowsOfBook(long bookId)
        {
            lock (_lock) return _corpus.ChunkKeyRowsOfBook(bookId, 0, -1);
        }

        /// <inheritdoc/>
        public IReadOnlyList<ChunkKeyRow> RowsOfBook(long bookId, int firstRow, int count)
        {
            if (firstRow < 0 || count < 0) throw new ArgumentOutOfRangeException(firstRow < 0 ? nameof(firstRow) : nameof(count));
            lock (_lock) return _corpus.ChunkKeyRowsOfBook(bookId, firstRow, count);
        }

        public void Dispose()
        {
            lock (_lock) _corpus.Dispose();
        }
    }
}
