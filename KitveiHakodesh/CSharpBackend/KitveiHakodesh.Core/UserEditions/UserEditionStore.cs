using System;
using System.Collections.Generic;
using System.IO;

namespace KitveiHakodesh.Core.UserEditions
{
    /// <summary>One scanned edition the user attached to a book: a PDF file of their own
    /// (<see cref="Kind"/> "file") or a HebrewBooks id ("hb").</summary>
    public sealed class UserEdition
    {
        public long Id { get; set; }
        public int BookId { get; set; }
        public string Kind { get; set; } = "";
        public string? FilePath { get; set; }
        public string? HbId { get; set; }
        public string Title { get; set; } = "";
        public long AddedAt { get; set; }
    }

    /// <summary>
    /// The user's own scanned editions per book, in the user_editions table of the same
    /// user_settings.db that <see cref="UserAnnotations.UserAnnotationStore"/> owns (beside the
    /// library; path from <see cref="UserAnnotations.UserAnnotationStore.DeriveDatabasePath"/>).
    /// The rules live here; the SQL is the user database's (UserAnnotationSqlStrings / Queries).
    /// </summary>
    public sealed class UserEditionStore
    {
        public const string KindFile = "file";
        public const string KindHebrewBooks = "hb";

        private readonly UserAnnotations.UserAnnotationQueries _queries;
        private readonly string _databasePath;
        private readonly object _initLock = new();
        private volatile bool _created;

        public UserEditionStore(string databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath))
                throw new ArgumentException("databasePath is required", nameof(databasePath));
            _databasePath = databasePath;
            _queries = new UserAnnotations.UserAnnotationQueries(databasePath);
        }

        /// <summary>The book's editions, newest first.</summary>
        public List<UserEdition> List(int bookId)
        {
            EnsureCreated();
            return _queries.ReadEditions(bookId);
        }

        /// <summary>The books a PDF (its path) or HebrewBooks scan (its id) was attached to, latest first.</summary>
        public List<int> BooksOf(string? filePath, string? hbId)
        {
            EnsureCreated();
            return _queries.ReadBooksOfEdition(filePath, hbId);
        }

        /// <summary>Adds an edition, or returns the existing row for the same book + kind + path/id.</summary>
        public UserEdition Add(int bookId, string kind, string? filePath, string? hbId, string? title)
        {
            if (kind != KindFile && kind != KindHebrewBooks)
                throw new ArgumentException("kind must be 'file' or 'hb'", nameof(kind));
            string? key = kind == KindFile ? filePath : hbId;
            if (string.IsNullOrWhiteSpace(key))
                throw new ArgumentException(kind == KindFile ? "filePath is required" : "hbId is required");

            EnsureCreated();
            var existing = _queries.FindEdition(bookId, kind, byFile: kind == KindFile, key!);
            if (existing != null) return existing;

            var row = new UserEdition
            {
                BookId = bookId,
                Kind = kind,
                FilePath = kind == KindFile ? filePath : null,
                HbId = kind == KindHebrewBooks ? hbId : null,
                Title = title ?? "",
                AddedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            };
            row.Id = _queries.InsertEdition(row);
            return row;
        }

        /// <summary>Removes one edition. Returns whether a row was there.</summary>
        public bool Remove(long id)
        {
            EnsureCreated();
            return _queries.DeleteEdition(id);
        }

        /// <summary>Creates the folder and the table on first use (idempotent).</summary>
        private void EnsureCreated()
        {
            if (_created) return;
            lock (_initLock)
            {
                if (_created) return;
                Directory.CreateDirectory(Path.GetDirectoryName(_databasePath)!);
                _queries.CreateEditionsSchema();
                _created = true;
            }
        }
    }
}
