using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>Which optional book-metadata lists <see cref="SeforimDbQueries.ReadBookMetadata"/> reads.</summary>
    [Flags]
    internal enum BookMetadataLists
    {
        None = 0,
        Authors = 1,
        PublicationPlaces = 2,
        PublicationDates = 4,
        Topics = 8,
        LicensesFromVersions = 16,
        LicensesFromEditions = 32,
    }

    /// <summary>
    /// The reads that exist only on some library schemas: the shape facts (<see cref="SeforimDbSchema"/>,
    /// probed once per file) decide whether a reader in SeforimDbQueries.cs runs at all. Thinking only:
    /// no SQL, no connection.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>The shape of the library, remembered until the file changes (ForgetShapeIfFileChanged).</summary>
        private SeforimDbSchema? _schemaFacts;

        /// <summary>The library's shape facts; probed on first use and after the file changed.</summary>
        private SeforimDbSchema CurrentSchema()
        {
            ForgetIfLibraryFileChanged();
            return _schemaFacts ??= ReadSchema();
        }

        /// <summary>
        /// Every line's character count for one book, indexed by lineIndex, or null when
        /// this library predates the <c>line.charCount</c> column. Feeds the reader's
        /// scrollbar with a static per-line height estimate; no text is read.
        /// </summary>
        public int[]? GetLineCharCounts(int bookId)
            => CurrentSchema().LineHasCharCount ? ReadLineCharCounts(bookId) : null;

        /// <summary>Word-level link anchors for a batch of source lines. Returns Supported=false
        /// (and no rows) on DBs whose schema predates link_anchor, so callers can stop asking.</summary>
        public WordLinkAnchorsResult GetWordLinkAnchorsForLines(List<int> lineIds)
        {
            if (lineIds is null || lineIds.Count == 0)
                return new WordLinkAnchorsResult { Supported = _schemaFacts?.HasLinkAnchorTable ?? true }; // unknown yet: don't tell callers to stop
            if (!CurrentSchema().HasLinkAnchorTable) return new WordLinkAnchorsResult { Supported = false };
            return ReadWordLinkAnchors(lineIds);
        }

        /// <summary>Inline notes (footnotes) for a batch of lines. Returns Supported=false (and no
        /// rows) on DBs without line_note (Otzaria schema 7+ has it; Zayit and older Otzaria lack it).</summary>
        public LineNotesResult GetLineNotesForLines(List<int> lineIds)
        {
            if (lineIds is null || lineIds.Count == 0)
                return new LineNotesResult { Supported = _schemaFacts?.HasLineNoteTable ?? true };
            if (!CurrentSchema().HasLineNoteTable) return new LineNotesResult { Supported = false };
            return ReadLineNotes(lineIds);
        }

        /// <summary>Distinct word-link targets (commentary book id + anchor label) for one source
        /// book. Returns Supported=false (and no rows) on DBs whose schema predates link_anchor.</summary>
        public WordLinkTargetsResult GetWordLinkAnchorTargetsForBook(int bookId)
            => CurrentSchema().HasLinkAnchorTable ? ReadWordLinkAnchorTargets(bookId) : new WordLinkTargetsResult { Supported = false };

        /// <summary>
        /// The alternate text versions of a book, best first. Empty on a library whose schema
        /// predates the version tables: that is a shape, not a failure, so the caller simply
        /// shows no version picker.
        /// </summary>
        public List<BookVersionRow> GetBookVersions(int bookId)
            => CurrentSchema().HasBookVersionTables ? ReadBookVersions(bookId) : new List<BookVersionRow>();

        /// <summary>
        /// Everything the library records about a book, for the book view's info popover.
        /// Null when the book does not exist. Lists whose tables this schema lacks stay empty.
        /// </summary>
        public BookMetadataRow? GetBookMetadata(int bookId)
        {
            var schema = CurrentSchema();
            var lists = BookMetadataLists.None;
            if (schema.HasBookAuthors) lists |= BookMetadataLists.Authors;
            if (schema.HasBookPublicationPlaces) lists |= BookMetadataLists.PublicationPlaces;
            if (schema.HasBookPublicationDates) lists |= BookMetadataLists.PublicationDates;
            if (schema.HasBookTopics) lists |= BookMetadataLists.Topics;
            if (schema.LicenseSource == SeforimDbLicenseSource.Versions) lists |= BookMetadataLists.LicensesFromVersions;
            else if (schema.LicenseSource == SeforimDbLicenseSource.Editions) lists |= BookMetadataLists.LicensesFromEditions;
            return ReadBookMetadata(bookId, lists);
        }

        /// <summary>
        /// The library build number, for stamping a report. Empty on a library with no
        /// schema_meta table: nothing depends on the number, so there is nothing to fail.
        /// </summary>
        public List<SchemaMetaValueRow> GetLibraryDbVersion()
            => CurrentSchema().HasSchemaMeta ? ReadLibraryDbVersion() : new List<SchemaMetaValueRow>();
    }
}
