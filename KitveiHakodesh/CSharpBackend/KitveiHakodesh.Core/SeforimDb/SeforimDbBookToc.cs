using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The book view's TOC (THINKING only). Two views per book: BookTocLazyView reads by index only
    /// what the tree, a line or the breadcrumb asks (SeforimDbBookTocByIndex.cs) - what the book
    /// view uses on open and while reading; BookTocView reads the whole TOC (GetAllTocEntries,
    /// GetAltTocForBook) for what needs every row: the TOC search, the inline labels, the scanned
    /// PDF match and the section steps. The last few of each are kept, dropped with the catalog cache.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private const int BookTocViewCacheSize = 8;
        private readonly object _bookTocLock = new();
        private readonly LinkedList<(string Key, BookTocView View)> _bookTocViews = new();

        private readonly LinkedList<(string Key, BookTocLazyView View)> _bookTocLazyViews = new();

        private void ForgetBookTocViews()
        {
            lock (_bookTocLock)
            {
                _bookTocViews.Clear();
                _bookTocLazyViews.Clear();
            }
        }

        private static string BookTocKey(int bookId, string? title, IReadOnlyDictionary<int, string>? structureTitles)
        {
            var key = bookId.ToString(System.Globalization.CultureInfo.InvariantCulture) + "\u0001" + title;
            if (structureTitles != null)
                foreach (var kv in System.Linq.Enumerable.OrderBy(structureTitles, kv => kv.Key)) key += "\u0001" + kv.Key.ToString(System.Globalization.CultureInfo.InvariantCulture) + "=" + kv.Value;
            return key;
        }

        private static Func<AltTocStructureRow, string> BookTocStructureTitle(string? title, IReadOnlyDictionary<int, string>? structureTitles) =>
            s => structureTitles != null && structureTitles.TryGetValue(s.Id, out var t) ? t
                : !string.IsNullOrWhiteSpace(s.HeTitle) && s.HeTitle!.Trim() != title?.Trim() ? s.HeTitle!.Trim() : s.Key;

        /// <summary>The book's TOC read by index (see the class summary); an additional library's
        /// book over its whole view. <paramref name="structureTitles"/>: as GetBookTocView.</summary>
        public BookTocLazyView GetBookTocLazyView(int bookId, IReadOnlyDictionary<int, string>? structureTitles)
        {
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return new BookTocLazyView(GetBookTocView(bookId, structureTitles));
            var title = GetBookById(bookId)?.Title;
            var key = BookTocKey(bookId, title, structureTitles);
            lock (_bookTocLock)
            {
                for (var n = _bookTocLazyViews.First; n != null; n = n.Next)
                {
                    if (!string.Equals(n.Value.Key, key, StringComparison.Ordinal)) continue;
                    _bookTocLazyViews.Remove(n);
                    _bookTocLazyViews.AddFirst(n);
                    return n.Value.View;
                }
            }
            var view = new BookTocLazyView(this, bookId, title, BookTocStructureTitle(title, structureTitles));
            lock (_bookTocLock)
            {
                for (var n = _bookTocLazyViews.First; n != null; n = n.Next)
                    if (string.Equals(n.Value.Key, key, StringComparison.Ordinal)) return n.Value.View;
                _bookTocLazyViews.AddFirst((key, view));
                while (_bookTocLazyViews.Count > BookTocViewCacheSize) _bookTocLazyViews.RemoveLast();
            }
            return view;
        }

        /// <summary>The book's TOC view. <paramref name="structureTitles"/>: the pane title of each
        /// alt structure by id (the client's names); a structure missing from it shows its Hebrew title.</summary>
        public BookTocView GetBookTocView(int bookId, IReadOnlyDictionary<int, string>? structureTitles)
        {
            var title = GetBookById(bookId)?.Title;
            var key = BookTocKey(bookId, title, structureTitles);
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
                BookTocStructureTitle(title, structureTitles));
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
            BookTocLookups.Labels(view, fromLine, toLine, LineContentsById);

        /// <summary>GetBookTocLabels over the by-index view (no main TOC read).</summary>
        public List<BookTocLineLabels> GetBookTocLabels(BookTocLazyView view, int fromLine, int toLine) =>
            view.Labels(fromLine, toLine, LineContentsById);

        private IReadOnlyDictionary<long, string> LineContentsById(List<long> ids)
        {
            var map = new Dictionary<long, string>();
            foreach (var row in GetLineContentsAcrossLibraries(ids)) map[row.Id] = row.Content;
            return map;
        }
    }
}
