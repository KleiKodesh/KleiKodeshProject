using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The book view's TOC, read by window (THINKING only - rows from GetAllTocEntries and
    /// GetAltTocForBook). The view no longer holds a book's whole TOC: it asks for the visible
    /// rows of an expand state, a search, the entry at a line. The built view of the last few
    /// books is kept (small: a TOC is thousands of rows), dropped with the catalog cache.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private const int BookTocViewCacheSize = 8;
        private readonly object _bookTocLock = new();
        private readonly LinkedList<(string Key, BookTocView View)> _bookTocViews = new();

        private void ForgetBookTocViews()
        {
            lock (_bookTocLock) _bookTocViews.Clear();
        }

        /// <summary>The book's TOC view. <paramref name="structureTitles"/>: the pane title of each
        /// alt structure by id (the client's names); a structure missing from it shows its Hebrew title.</summary>
        public BookTocView GetBookTocView(int bookId, IReadOnlyDictionary<int, string>? structureTitles)
        {
            var title = GetBookById(bookId)?.Title;
            var key = bookId.ToString(System.Globalization.CultureInfo.InvariantCulture) + "\u0001" + title;
            if (structureTitles != null)
                foreach (var kv in System.Linq.Enumerable.OrderBy(structureTitles, kv => kv.Key)) key += "\u0001" + kv.Key.ToString(System.Globalization.CultureInfo.InvariantCulture) + "=" + kv.Value;
            lock (_bookTocLock)
            {
                for (var n = _bookTocViews.First; n != null; n = n.Next)
                {
                    if (!string.Equals(n.Value.Key, key, StringComparison.Ordinal)) continue;
                    _bookTocViews.Remove(n);
                    _bookTocViews.AddFirst(n);
                    return n.Value.View;
                }
            }
            var view = BookTocView.Build(bookId, title, GetAllTocEntries(bookId), GetAltTocForBook(bookId),
                s => structureTitles != null && structureTitles.TryGetValue(s.Id, out var t) ? t
                    : !string.IsNullOrWhiteSpace(s.HeTitle) && s.HeTitle!.Trim() != title?.Trim() ? s.HeTitle!.Trim() : s.Key);
            lock (_bookTocLock)
            {
                // Another call may have built the same book meanwhile: keep one entry.
                for (var n = _bookTocViews.First; n != null; n = n.Next)
                    if (string.Equals(n.Value.Key, key, StringComparison.Ordinal)) return n.Value.View;
                _bookTocViews.AddFirst((key, view));
                while (_bookTocViews.Count > BookTocViewCacheSize) _bookTocViews.RemoveLast();
            }
            return view;
        }

        /// <summary>The inline alt-TOC labels of the lines in [fromLine, toLine] (BookTocLookups.Labels),
        /// the printed-numbering check reading its sampled lines through GetLineContentsAcrossLibraries.</summary>
        public List<BookTocLineLabels> GetBookTocLabels(BookTocView view, int fromLine, int toLine) =>
            BookTocLookups.Labels(view, fromLine, toLine, ids =>
            {
                var map = new Dictionary<long, string>();
                foreach (var row in GetLineContentsAcrossLibraries(ids)) map[row.Id] = row.Content;
                return map;
            });
    }
}
