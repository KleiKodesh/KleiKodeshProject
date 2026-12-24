using KitveiHakodesh.Core.Common;
using global::FastDocView;
using global::FastDocView.Docx;
using KitveiHakodesh.Core.LocalFiles.ToratEmet;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// The FastDocView documents open in this process, mapped to the service's MessagePack types. The
/// library's <see cref="WordWindowedDocumentSet"/> does the hosting: per-document lock, idle close after
/// 10 minutes, the shared sidecar cache in <see cref="IndexCacheDirectory"/>. A call on a closed or changed
/// document throws <see cref="FastDocViewSourceChangedException"/> and the page reopens.
/// Data is windowed: only rendered windows of blocks leave here, never the whole document.
/// Blocks and notes are rendered through the library's display path (RenderBlocksForDisplay: colours theme-aware).
/// </summary>
public sealed partial class FastDocViewOpenDocuments : IDisposable
{
    public const int MaxBlocksPerRequest = 100;
    public const int MaxBlocksPerScan = 100_000;
    /// <summary>One scan call holds the document's lock for about this long at most; the page sends no
    /// scan while a block fetch waits, so the screen never queues behind more than one call. Measured on
    /// the 87 MB .docx sample (123,007 blocks): 5000 blocks per call took median 83-116 ms, max 221-237 ms;
    /// this budget: calls median 23-27 ms, p95 33-43 ms, full build 2.5-4.2 s live (library alone ~3 s).</summary>
    public static readonly TimeSpan ScanTimeBudget = TimeSpan.FromMilliseconds(20);

    /// <summary>Sidecar index cache in the app's own data folder (beside the exe, like FtsIndex and
    /// convert-cache), so the portable app keeps it beside itself and never writes to a fixed path.</summary>
    public static string IndexCacheDirectory => Path.Combine(AppFileLocator.DataRoot, "FastDocViewIndexCache");

    private readonly WordWindowedDocumentSet _documents = new(IndexCacheDirectory);
    private readonly Action<string, Exception>? _logError;

    /// <param name="logError">The host's error log (the service's ILogger): a block that could not be rendered
    /// (shown on the page as a placeholder) is written there once per document and block.</param>
    public FastDocViewOpenDocuments(Action<string, Exception>? logError = null)
    {
        _logError = logError;
        if (logError is not null) WordDocumentBlockRenderGuard.BlockRenderFailed += OnBlockRenderFailed;
    }

    private void OnBlockRenderFailed(string filePath, int blockIndex, Exception cause) =>
        _logError?.Invoke($"FastDocView: block {blockIndex} of {filePath} could not be rendered; shown as a placeholder", cause);

    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, CancellationTokenSource> _pendingOpens = new(StringComparer.Ordinal);

    /// <summary>Opens <paramref name="validatedPath"/> (the caller validated access). A first open of
    /// a big file returns after its first blocks; the page then calls <see cref="Scan"/> until complete.
    /// <see cref="CancelOpen"/> with <paramref name="openId"/> (or <paramref name="cancellation"/>) stops the open's
    /// work - the page closed the tab or opened another file before this returned. Nothing stays open: a
    /// <see cref="CancelOpen"/> answers a summary with <see cref="FastDocViewSummary.Cancelled"/>, a cancelled
    /// <paramref name="cancellation"/> throws <see cref="OperationCanceledException"/>.</summary>
    public FastDocViewSummary Open(string validatedPath, string? openId = null, CancellationToken cancellation = default)
    {
        using var source = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        bool isRegistered = !string.IsNullOrEmpty(openId) && _pendingOpens.TryAdd(openId!, source);
        if (isRegistered && WasCancelledEarly(openId!)) source.Cancel();   // the cancel arrived before this open registered
        string id;
        try { id = _documents.Open(validatedPath, cancellation: source.Token); }
        // CancelOpen stopped it (the page left; not the caller's own token): an answer, not a failure - the page asked for it
        catch (OperationCanceledException) when (source.IsCancellationRequested && !cancellation.IsCancellationRequested)
        {
            return new FastDocViewSummary { Cancelled = true };
        }
        catch (Exception exception) when (exception is not OperationCanceledException && FastDocViewOpenFailedException.CodeOf(exception) is { } code)
        {
            throw new FastDocViewOpenFailedException(code, exception.Message, exception);
        }
        finally
        {
            if (isRegistered) _pendingOpens.TryRemove(openId!, out _);
        }
        return Use(id, document =>
        {
            (int footnotes, int endnotes) = document.NoteCounts;
            List<FastDocViewSection> sections = SectionsOf(document);
            _sections[id] = (sections, 1);
            return new FastDocViewSummary
            {
                DocumentId = id,
                BlockCount = document.BlockCount,
                KnownBlockCount = document.KnownBlockCount,
                IsIndexComplete = document.IsIndexComplete,
                SettledBlockCount = SettledBlockCountOf(document),
                IsRightToLeft = document.IsRightToLeft,
                Stylesheet = document.Stylesheet,
                HeadingCount = document.Headings.Count,
                FootnoteCount = footnotes,
                EndnoteCount = endnotes,
                Title = (document as global::FastDocView.IWordDocumentWithTitle)?.DocumentTitle,
                Sections = sections,
                SectionsVersion = 1,
            };
        });
    }

    /// <summary>Per open document: its sections as last computed and their version (1 at the open, +1 at each change). A scan
    /// sends the sections only to a caller holding another version, so every view of a shared copy gets every change.</summary>
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, (List<FastDocViewSection> Sections, int Version)> _sections = new(StringComparer.Ordinal);

    /// <summary>Per open document: the query language compiled for its last few searches, so a search's steps (and the
    /// provisional recount) reuse one compiled query instead of compiling it per call. Small and bounded; dropped on close.</summary>
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, List<KeyValuePair<string, UserSpace.UserSpaceFolderSearchQuery?>>> _compiledQueries = new(StringComparer.Ordinal);
    private const int CompiledQueriesPerDocument = 4;

    /// <summary>The compiled query for this search (null = a plain word), from the document's cache. Called inside the
    /// document's lock (Use), so one document's calls never share it at once; the scope keeps the text and notes
    /// searches' collected words apart.</summary>
    private UserSpace.UserSpaceFolderSearchQuery? CompiledQuery(string documentId, string scope, string query, int maxWordDistance, bool requireOrdered)
    {
        string key = $"{scope}\u0001{maxWordDistance}\u0001{requireOrdered}\u0001{query}";
        List<KeyValuePair<string, UserSpace.UserSpaceFolderSearchQuery?>> cached = _compiledQueries.GetOrAdd(documentId, _ => new());
        lock (cached)
        {
            int found = cached.FindIndex(entry => entry.Key == key);
            if (found >= 0)
            {
                var hit = cached[found];
                cached.RemoveAt(found);
                cached.Add(hit);
                return hit.Value;
            }
            UserSpace.UserSpaceFolderSearchQuery? compiled = UserSpace.UserSpaceFolderSearchQuery.TryCompile(query, maxWordDistance, requireOrdered, collectWords: true);
            cached.Add(new(key, compiled));
            if (cached.Count > CompiledQueriesPerDocument) cached.RemoveAt(0);
            return compiled;
        }
    }

    private static bool SameSections(List<FastDocViewSection> first, List<FastDocViewSection> second)
    {
        if (first.Count != second.Count) return false;
        for (int i = 0; i < first.Count; i++)
        {
            FastDocViewSection a = first[i], b = second[i];
            if (a.FirstBlockIndex != b.FirstBlockIndex || a.TextWidthTwips != b.TextWidthTwips
                || a.TopMarginTwips != b.TopMarginTwips || a.BottomMarginTwips != b.BottomMarginTwips) return false;
        }
        return true;
    }

    public List<FastDocViewBlock> Blocks(string documentId, int first, int count) =>
        Use(documentId, document => BlocksOf(document, first, count));

    private static List<FastDocViewBlock> BlocksOf(IWordWindowedDocument document, int first, int count)
    {
        int start = Math.Max(0, first);
        int clampedCount = Math.Clamp(count, 0, MaxBlocksPerRequest);
        var blocks = new List<FastDocViewBlock>(clampedCount);
        foreach (WordDocumentBlockHtml block in document.RenderBlocksForDisplay(start, clampedCount, withNoteBodies: false))
        {
            // The notes' KEYS only (kind, number, label): the page reads note HTML through its notes cache (Notes), shared
            // by the notes pane, the reference tooltip and the Pages view - never sent twice.
            var notes = new List<FastDocViewNote>(block.Notes.Count);
            foreach (WordDocumentNoteHtml note in block.Notes)
                notes.Add(new FastDocViewNote { Kind = NoteKindName(note.Kind), Number = note.Number, Label = note.Label, Provisional = note.IsProvisional });
            blocks.Add(new FastDocViewBlock { Index = block.BlockIndex, Kind = BlockKindName(block.Kind), Html = block.Html, Notes = notes, Provisional = block.IsProvisional });
        }
        return blocks;
    }

    /// <summary>Notes [first, first + count) of the document's note references (body order) - the notes pane's own
    /// windows over every note, each note read on its own (never the notes part); clamped to the notes known so far.</summary>
    public List<FastDocViewNote> Notes(string documentId, int first, int count) =>
        Use(documentId, document =>
        {
            IReadOnlyList<WordDocumentNoteHtml> rendered = document.RenderNotesForDisplay(Math.Max(0, first), Math.Clamp(count, 0, MaxBlocksPerRequest));
            var notes = new List<FastDocViewNote>(rendered.Count);
            foreach (WordDocumentNoteHtml note in rendered)
                notes.Add(new FastDocViewNote { Kind = NoteKindName(note.Kind), Number = note.Number, Label = note.Label, Html = note.Html, Provisional = note.IsProvisional });
            return notes;
        });

    /// <summary>Int32 little-endian per known note from note <paramref name="first"/> on (body order): the block holding its reference.
    /// Index-time data; the page asks from the count it knows, so a growing list is never sent again whole.</summary>
    public byte[] NoteBlocks(string documentId, int first = 0) =>
        Use(documentId, document =>
        {
            IReadOnlyList<WordDocumentNoteReference> references = document.NoteReferences;
            int start = Math.Clamp(first, 0, references.Count);
            var bytes = new byte[(references.Count - start) * 4];
            for (int i = start; i < references.Count; i++)
            {
                int block = references[i].BlockIndex, at = (i - start) * 4;
                bytes[at] = (byte)block; bytes[at + 1] = (byte)(block >> 8); bytes[at + 2] = (byte)(block >> 16); bytes[at + 3] = (byte)(block >> 24);
            }
            return bytes;
        });

    /// <summary>Headings known so far (all of them once the index is complete).</summary>
    public List<FastDocViewHeading> Headings(string documentId) =>
        Use(documentId, document => HeadingsOf(document.Headings));

    /// <summary>Blocks searched per call at most - each call holds the document's lock, so a block fetch for
    /// the screen waits at most one step.</summary>
    public const int MaxBlocksPerSearch = 2000;

    /// <summary>One bounded step of an in-document search (the library's windowed Search, the app's book-view
    /// normalisation): scans up to <paramref name="maxBlocks"/> blocks from <paramref name="fromBlock"/>. The blocks'
    /// own text only - the notes are searched separately (<see cref="SearchNotes"/>).</summary>
    public FastDocViewSearchResult Search(string documentId, string query, bool matchCase, int fromBlock, int maxBlocks,
        bool language = false, int maxWordDistance = int.MaxValue, bool requireOrdered = false, bool phrase = false) =>
        Use(documentId, document =>
        {
            // The library search's query language, as the folder search read it (UserSpaceFolderSearchQuery); null for a single plain word.
            UserSpace.UserSpaceFolderSearchQuery? words = language ? CompiledQuery(documentId, "blocks", query ?? "", maxWordDistance, requireOrdered) : null;
            (string text, IWordSearchQuery? plain) = phrase && words is null ? WordPhraseSearchQuery.Read(query ?? "", matchCase) : (query ?? "", null);
            WordDocumentSearchBatch batch = document.Search(text, new WordDocumentSearchOptions(MatchCase: matchCase, Query: words ?? plain),
                                                            Math.Max(0, fromBlock), Math.Clamp(maxBlocks, 1, MaxBlocksPerSearch));
            return new FastDocViewSearchResult { HitBlocks = batch.HitBlocks, HitCounts = batch.HitCounts, NextBlock = batch.NextBlock, ReachedEnd = batch.ReachedEnd,
                                                 ProvisionalBlocks = batch.ProvisionalBlocks, Words = words?.TakeWords() ?? [], Language = words is not null };
        });

    /// <summary>Blocks one <see cref="SearchBlocks"/> call takes at most (the page sends a longer list in parts).</summary>
    public const int MaxBlocksPerBlockListSearch = 20000;

    /// <summary>A plain search over the listed blocks only (ascending, at most <see cref="MaxBlocksPerBlockListSearch"/>): the
    /// previous query's hit blocks, for a query typed on from it - however widely they are spread, one call.</summary>
    public FastDocViewSearchResult SearchBlocks(string documentId, string query, bool matchCase, int[] blocks, bool phrase = false) =>
        Use(documentId, document =>
        {
            int[] listed = blocks.Length > MaxBlocksPerBlockListSearch ? blocks[..MaxBlocksPerBlockListSearch] : blocks;
            (string text, IWordSearchQuery? plain) = phrase ? WordPhraseSearchQuery.Read(query ?? "", matchCase) : (query ?? "", null);
            WordDocumentSearchBatch batch = document.SearchBlocks(text, new WordDocumentSearchOptions(MatchCase: matchCase, Query: plain), listed);
            return new FastDocViewSearchResult { HitBlocks = batch.HitBlocks, HitCounts = batch.HitCounts, NextBlock = batch.NextBlock, ReachedEnd = batch.ReachedEnd,
                                                 ProvisionalBlocks = batch.ProvisionalBlocks, Words = [], Language = false };
        });

    /// <summary>
    /// One bounded step of the NOTES search - footnotes and endnotes, separately from the text, as the book view
    /// searches its commentary panel apart from its lines: up to <paramref name="maxNotes"/> notes from
    /// <paramref name="fromNote"/>, in the notes pane's order. The result's blocks are note indexes.
    /// </summary>
    public FastDocViewSearchResult SearchNotes(string documentId, string query, bool matchCase, int fromNote, int maxNotes,
        bool language = false, int maxWordDistance = int.MaxValue, bool requireOrdered = false, bool phrase = false) =>
        Use(documentId, document =>
        {
            UserSpace.UserSpaceFolderSearchQuery? words = language ? CompiledQuery(documentId, "notes", query ?? "", maxWordDistance, requireOrdered) : null;
            (string text, IWordSearchQuery? plain) = phrase && words is null ? WordPhraseSearchQuery.Read(query ?? "", matchCase) : (query ?? "", null);
            WordDocumentSearchBatch batch = document.SearchNotes(text, new WordDocumentSearchOptions(MatchCase: matchCase, Query: words ?? plain),
                                                                 Math.Max(0, fromNote), Math.Clamp(maxNotes, 1, MaxBlocksPerSearch));
            return new FastDocViewSearchResult { HitBlocks = batch.HitBlocks, HitCounts = batch.HitCounts, NextBlock = batch.NextBlock, ReachedEnd = batch.ReachedEnd,
                                                 ProvisionalBlocks = batch.ProvisionalBlocks, Words = words?.TakeWords() ?? [], Language = words is not null };
        });

    /// <summary>The block holding bookmark <paramref name="name"/> (an internal link's target); an index
    /// still building scans on only until it is found. Null when the document has no such bookmark.</summary>
    public FastDocViewBookmarkResult Bookmark(string documentId, string name) =>
        Use(documentId, document => new FastDocViewBookmarkResult { BlockIndex = string.IsNullOrEmpty(name) ? null : document.FindBookmark(name) });

    /// <summary>One picture of a rendered block, by the id its &lt;img data-word-picture&gt; carries: only that picture
    /// is read (the library's windowed ReadPicture), never the block or the document. Null for an unknown id or a
    /// format a browser cannot show.</summary>
    public FastDocViewPicture? Picture(string documentId, string pictureId) =>
        Use(documentId, document => pictureId?.StartsWith(ToratEmetPicturePrefix, StringComparison.Ordinal) == true
            ? ToratEmetPicture(document.FilePath, pictureId.Substring(ToratEmetPicturePrefix.Length))
            : document.ReadPicture(pictureId ?? "") is { } picture
            ? new FastDocViewPicture { ContentType = picture.ContentType, Bytes = picture.Bytes }
            : null);

    /// <summary>The id the page gives a Torat Emet book's picture (its relative source, from the install's Pics folder).</summary>
    public const string ToratEmetPicturePrefix = "te:";

    private static FastDocViewPicture? ToratEmetPicture(string bookFile, string source) =>
        ToratEmetInstallResources.PicturePath(bookFile, source) is { } found
            ? new FastDocViewPicture { ContentType = found.ContentType, Bytes = File.ReadAllBytes(found.Path) }
            : null;

    /// <summary>Page text width and top / bottom margins per section (index-time data); the known ones while the index builds.</summary>
    public List<FastDocViewSection> Sections(string documentId) => Use(documentId, SectionsOf);

    /// <summary>Blocks whose section is final (<see cref="global::FastDocView.IWordDocumentWithSectionReach"/>): the paged view lays out
    /// none past it while the index builds. Formats that know a section where it begins: every known block.</summary>
    private static int SettledBlockCountOf(IWordWindowedDocument document) =>
        document is global::FastDocView.IWordDocumentWithSectionReach reach && !document.IsIndexComplete ? reach.SettledBlockCount : document.KnownBlockCount;

    private static List<FastDocViewSection> SectionsOf(IWordWindowedDocument document)
    {
        var sections = new List<FastDocViewSection>(document.Sections.Count);
        foreach (WordDocumentSection section in document.Sections)
            sections.Add(new FastDocViewSection
            {
                FirstBlockIndex = section.FirstBlockIndex, TextWidthTwips = section.TextWidthTwips,
                TopMarginTwips = section.TopMarginTwips, BottomMarginTwips = section.BottomMarginTwips,
            });
        return sections;
    }

    /// <summary>The paged view's page setup per section (index-time data; the known sections while the index builds).</summary>
    public List<FastDocViewPageSection> PageSections(string documentId) =>
        Use(documentId, document =>
        {
            bool evenAndOdd = (document as IWordDocumentWithHeadersFooters)?.HasEvenAndOddHeaders ?? false;
            bool mirrorMargins = (document as IWordDocumentWithPageSides)?.HasMirrorMargins ?? false;
            bool largerParagraphSpacing = (document as IWordDocumentWithParagraphSpacing)?.UsesLargerParagraphSpacing ?? false;
            var sections = new List<FastDocViewPageSection>(document.Sections.Count);
            foreach (WordDocumentSection s in document.Sections)
                sections.Add(new FastDocViewPageSection
                {
                    FirstBlockIndex = s.FirstBlockIndex, TextWidthTwips = s.TextWidthTwips, ColumnLeftTwips = s.ColumnLeftTwips,
                    TopMarginTwips = s.TopMarginTwips, BottomMarginTwips = s.BottomMarginTwips, PageWidthTwips = s.PageWidthTwips,
                    PageHeightTwips = s.PageHeightTwips, ColumnCount = s.ColumnCount, ColumnSpacingTwips = s.ColumnSpacingTwips,
                    HasColumnSeparator = s.HasColumnSeparator, Start = s.Start.ToString(), IsRightToLeft = s.IsRightToLeft,
                    HasTitlePage = s.HasTitlePage, IsColumnBalanceOff = s.IsColumnBalanceOff, HeaderDistanceTwips = s.HeaderDistanceTwips,
                    FooterDistanceTwips = s.FooterDistanceTwips, PageNumberStart = s.PageNumberStart, PageNumberFormat = s.PageNumberFormat,
                    Headers = new FastDocViewHeaderFooterIds
                    {
                        HeaderDefault = s.Headers.HeaderDefault, HeaderFirst = s.Headers.HeaderFirst, HeaderEven = s.Headers.HeaderEven,
                        FooterDefault = s.Headers.FooterDefault, FooterFirst = s.Headers.FooterFirst, FooterEven = s.Headers.FooterEven,
                    },
                    HasEvenAndOddHeaders = evenAndOdd,
                    HasMirrorMargins = mirrorMargins,
                    UsesLargerParagraphSpacing = largerParagraphSpacing,
                    VerticalAlignment = s.VerticalAlignment.ToString(),
                    PageBorders = PageBordersOf(s.PageBorders),
                    PageFootnotes = document is IWordDocumentWithNoteNumbering notes
                                    && notes.FootnoteRuleAt(s.FirstBlockIndex) is { Restart: WordDocumentNoteRestart.EachPage } rule
                        ? new FastDocViewPageFootnotes { Format = rule.Format, Start = rule.Start } : null,
                });
            return sections;
        });

    private static FastDocViewPageBorders? PageBordersOf(WordDocumentPageBorders borders)
    {
        static FastDocViewPageBorderSide? Side(WordDocumentPageBorderSide side)
            => side.IsShown ? new FastDocViewPageBorderSide { Style = side.Style!, WidthEighths = side.WidthEighths, Color = side.Color, SpacePoints = side.SpacePoints } : null;
        return borders.IsShown
            ? new FastDocViewPageBorders { Top = Side(borders.Top), Left = Side(borders.Left), Bottom = Side(borders.Bottom), Right = Side(borders.Right),
                                           IsFromPageEdge = borders.IsFromPageEdge, Display = borders.Display.ToString() }
            : null;
    }

    /// <summary>The page breaks the producer saved (.docx / .odt; empty for the others): index-time data.</summary>
    public List<FastDocViewPageAnchor> PageAnchors(string documentId) =>
        Use(documentId, document => PageAnchorsOf(document is IWordDocumentWithPageAnchors anchored ? anchored.PageAnchors : []));

    /// <summary>The saved page index of the Pages view for this file as it is now (same path, size and write time) and this
    /// paginator version; empty when there is none. Kept in the lines index's cache folder, beside the app.</summary>
    public FastDocViewPagedLayoutResult PagedLayoutLoad(string documentId, string key) =>
        Use(documentId, document =>
        {
            string? path = PagedLayoutPath(document, key);
            return new FastDocViewPagedLayoutResult { Data = path is not null && File.Exists(path) ? File.ReadAllBytes(path) : [] };
        });

    /// <summary>Saves the finished page index (written under a unique name first, so a half-written file is never read and two
    /// tabs saving the same file never collide); an older index of the same file (it was edited since) is deleted.</summary>
    public void PagedLayoutSave(string documentId, string key, byte[] data) =>
        Use(documentId, document =>
        {
            string? path = PagedLayoutPath(document, key);
            if (path is null) return 0;
            Directory.CreateDirectory(IndexCacheDirectory);
            string temporary = $"{path}.{Guid.NewGuid():N}.tmp";
            File.WriteAllBytes(temporary, data);
            File.Move(temporary, path, overwrite: true);
            string pathHash = Path.GetFileName(path).Split('.')[0];
            // older versions of this file's index (it was edited since) and temporary files a crash left; another tab may be
            // reading one of them right now: that one stays and goes with the next save
            foreach (string old in Directory.EnumerateFiles(IndexCacheDirectory, $"{pathHash}.*"))
            {
                if (string.Equals(old, path, StringComparison.OrdinalIgnoreCase) || string.Equals(old, temporary, StringComparison.OrdinalIgnoreCase)) continue;
                if (!old.EndsWith(".pages", StringComparison.Ordinal) && !old.EndsWith(".tmp", StringComparison.Ordinal)) continue;
                try { File.Delete(old); } catch (IOException) { }
            }
            return 0;
        });

    /// <summary>{hash of the file's path}.{hash of path + size + write time + index version}.{key}.pages: the first part groups every version of one
    /// file. The page starts are block numbers, and an index of another version may count the blocks differently.</summary>
    private static string? PagedLayoutPath(IWordWindowedDocument document, string key)
    {
        var file = new FileInfo(document.FilePath);
        if (!file.Exists) return null;
        static string Hash(string text) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text)))[..24];
        string pathHash = Hash(file.FullName);
        string versionHash = Hash($"{file.FullName}|{file.Length}|{file.LastWriteTimeUtc.Ticks}|{document.IndexFormatVersion()}");
        string safeKey = new string(key.Where(character => char.IsAsciiLetterOrDigit(character) || character is '-' or '_').Take(32).ToArray());
        return Path.Combine(IndexCacheDirectory, $"{pathHash}.{versionHash}.{safeKey}.pages");
    }

    /// <summary>Story id -1: the document's own footnote separator (<see cref="IWordDocumentWithNoteSeparator"/>; "" when none).</summary>
    public const int FootnoteSeparatorStory = -1;

    /// <summary>One header / footer story rendered on its own (a small part of the file, never the body); <see cref="FootnoteSeparatorStory"/> the footnote separator.</summary>
    public FastDocViewHeaderFooterResult HeaderFooter(string documentId, int story) =>
        Use(documentId, document => new FastDocViewHeaderFooterResult
        {
            Html = story == FootnoteSeparatorStory ? (document as IWordDocumentWithNoteSeparator)?.RenderFootnoteSeparator() ?? ""
                 : document is IWordDocumentWithHeadersFooters headers && story > 0 && headers.RenderHeaderFooter(story) is { } rendered ? rendered.Html : "",
        });

    /// <summary>One byte per known note (body order): 0 footnote, 1 endnote. Index-time data - the paged view places endnotes.</summary>
    public byte[] NoteKinds(string documentId) =>
        Use(documentId, NoteKindsOf);

    /// <summary>Int32 little-endian per known block: the estimated text length (index-time data, no file access).</summary>
    public byte[] Weights(string documentId) =>
        Use(documentId, WeightsOf);

    /// <summary>
    /// Every list the page holds of the whole document, read together under one version (a .docx: <see cref="DocxWindowedDocument.ListsVersion"/>;
    /// any other format is not edited: 0). Edits, undo and redo then tell what of them changed, so this is asked at the open, when the index gets
    /// complete, and when a page finds it holds another version. <see cref="FastDocViewLists.IsComplete"/> false: the index is still being built, what is
    /// known so far.
    /// </summary>
    public FastDocViewLists Lists(string documentId) =>
        Use(documentId, document =>
        {
            var docx = document as DocxWindowedDocument;
            IReadOnlyList<WordDocumentNoteReference> references = document.NoteReferences;
            var noteBlocks = new int[references.Count];
            for (int i = 0; i < noteBlocks.Length; i++) noteBlocks[i] = references[i].BlockIndex;
            return new FastDocViewLists
            {
                Version = docx?.ListsVersion ?? 0, IsComplete = docx?.HasWholeLists ?? document.IsIndexComplete,
                Lengths = WeightsOf(document), Headings = HeadingsOf(document.Headings), NoteBlocks = BytesOf(noteBlocks), NoteKinds = NoteKindsOf(document),
                PageAnchors = PageAnchorsOf(document is IWordDocumentWithPageAnchors anchored ? anchored.PageAnchors : []),
            };
        });

    /// <summary>An edit's lists of the blocks it changed, as the reply has them.</summary>
    private static FastDocViewBlockLists ListsOf(DocxBlockLists lists) => new()
    {
        First = lists.First, Lengths = lists.Lengths, Headings = HeadingsOf(lists.Headings), PageAnchors = PageAnchorsOf(lists.PageBreaks),
        NoteBlocks = Array.ConvertAll(lists.Notes, note => note.BlockIndex), NoteKinds = Array.ConvertAll(lists.Notes, KindByteOf),
    };

    private static byte[] WeightsOf(IWordWindowedDocument document) => BytesOf(document.EstimatedTextLengths());

    private static byte[] BytesOf(int[] numbers)
    {
        var bytes = new byte[numbers.Length * 4];
        Buffer.BlockCopy(numbers, 0, bytes, 0, bytes.Length);
        return bytes;
    }

    private static List<FastDocViewHeading> HeadingsOf(IReadOnlyList<WordDocumentHeading> of)
    {
        var headings = new List<FastDocViewHeading>(of.Count);
        foreach (WordDocumentHeading heading in of) headings.Add(new FastDocViewHeading { BlockIndex = heading.BlockIndex, Level = heading.Level, Text = heading.Text });
        return headings;
    }

    private static List<FastDocViewPageAnchor> PageAnchorsOf(IReadOnlyList<WordDocumentPageAnchor> of)
    {
        var anchors = new List<FastDocViewPageAnchor>(of.Count);
        foreach (WordDocumentPageAnchor anchor in of) anchors.Add(new FastDocViewPageAnchor { BlockIndex = anchor.BlockIndex, IsAtBlockStart = anchor.IsAtBlockStart, PageIndex = anchor.PageIndex });
        return anchors;
    }

    private static byte KindByteOf(WordDocumentNoteReference note) => note.Kind == WordDocumentNoteKind.Footnote ? (byte)0 : (byte)1;

    private static byte[] NoteKindsOf(IWordWindowedDocument document)
    {
        IReadOnlyList<WordDocumentNoteReference> references = document.NoteReferences;
        var kinds = new byte[references.Count];
        for (int i = 0; i < kinds.Length; i++) kinds[i] = KindByteOf(references[i]);
        return kinds;
    }

    /// <summary>Builds up to <paramref name="blocks"/> more of the index, stopping once
    /// <see cref="ScanTimeBudget"/> is spent; renders nothing, returns only counts. The page calls
    /// again until complete, and block fetches get the lock between calls. <paramref name="sectionsVersion"/> is the
    /// sections version the caller holds (0 = none): the reply carries the sections only when it is not the current one.</summary>
    public FastDocViewScanResult Scan(string documentId, int blocks, int sectionsVersion = 0) =>
        Use(documentId, document =>
        {
            document.ScanFor(Math.Clamp(blocks, 1, MaxBlocksPerScan), ScanTimeBudget);
            (int footnotes, int endnotes) = document.NoteCounts;
            // the sections only when the caller holds another version (else empty: the page keeps what it has), so a
            // scan step that found no new section redraws nothing on the page; inside the document's lock (Use)
            List<FastDocViewSection> sections = SectionsOf(document);
            _sections.TryGetValue(documentId, out var known);
            int version = known.Sections is null ? 1 : SameSections(known.Sections, sections) ? known.Version : known.Version + 1;
            // only over the entry the open made: a scan racing a close (which removed it) adds nothing back
            if (known.Sections is not null && version != known.Version) _sections.TryUpdate(documentId, (sections, version), known);
            return new FastDocViewScanResult
            {
                KnownBlockCount = document.KnownBlockCount,
                IsIndexComplete = document.IsIndexComplete,
                SettledBlockCount = SettledBlockCountOf(document),
                FootnoteCount = footnotes,
                EndnoteCount = endnotes,
                Sections = sectionsVersion == version ? [] : sections,
                SectionsVersion = version,
            };
        });

    /// <summary>The document's own properties (title, author, dates, saved statistics - read from its small property part only,
    /// when the details dialog asks) plus the file's size and file-system dates.</summary>
    public FastDocViewProperties Properties(string documentId) =>
        Use(documentId, document =>
        {
            WordDocumentProperties p = document.ReadProperties();
            var result = new FastDocViewProperties
            {
                Title = p.Title, Subject = p.Subject, Keywords = p.Keywords, Category = p.Category, Comments = p.Comments,
                ContentStatus = p.ContentStatus, Author = p.Author, LastModifiedBy = p.LastModifiedBy, Company = p.Company,
                Manager = p.Manager, Revision = p.Revision, Application = p.Application, Template = p.Template,
                Created = DateText(p.Created), Modified = DateText(p.Modified), LastPrinted = DateText(p.LastPrinted),
                Pages = p.Pages, Words = p.Words, Characters = p.Characters, CharactersWithSpaces = p.CharactersWithSpaces,
                Lines = p.Lines, Paragraphs = p.Paragraphs, TotalEditingMinutes = p.TotalEditingMinutes,
            };
            try
            {
                var file = new FileInfo(document.FilePath);
                if (file.Exists)
                {
                    result.FileSize = file.Length;
                    result.FileCreated = DateText(file.CreationTimeUtc);
                    result.FileModified = DateText(file.LastWriteTimeUtc);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return result;
        });

    private static string? DateText(DateTime? date) => date switch
    {
        null => null,
        { Kind: DateTimeKind.Utc } utc => utc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", System.Globalization.CultureInfo.InvariantCulture),
        { } wallTime => wallTime.ToString("yyyy-MM-dd'T'HH:mm:ss", System.Globalization.CultureInfo.InvariantCulture),
    };

    public void Close(string documentId)
    {
        _sections.TryRemove(documentId, out _);
        _compiledQueries.TryRemove(documentId, out _);
        _documents.Close(documentId);
    }

    /// <summary>Stops the open the page started with <paramref name="openId"/>, if it is still running. False when none is.</summary>
    public bool CancelOpen(string openId)
    {
        if (string.IsNullOrEmpty(openId)) return false;
        if (!_pendingOpens.TryGetValue(openId, out CancellationTokenSource? source))
        {
            RememberEarlyCancel(openId);     // the open may not have registered yet (requests race): stop it when it does
            return false;
        }
        try { source.Cancel(); }
        catch (ObjectDisposedException) { return false; }     // the open finished meanwhile
        return true;
    }

    // cancels that found no running open, kept briefly by id (bounded): an open that registers later is stopped at once
    private const int MaxEarlyCancels = 64;
    private static readonly TimeSpan EarlyCancelLifetime = TimeSpan.FromSeconds(30);
    private readonly Dictionary<string, DateTime> _earlyCancels = new(StringComparer.Ordinal);

    private void RememberEarlyCancel(string openId)
    {
        lock (_earlyCancels)
        {
            DateTime now = DateTime.UtcNow;
            foreach (string stale in _earlyCancels.Where(pair => now - pair.Value > EarlyCancelLifetime).Select(pair => pair.Key).ToList()) _earlyCancels.Remove(stale);
            if (_earlyCancels.Count >= MaxEarlyCancels) _earlyCancels.Remove(_earlyCancels.OrderBy(pair => pair.Value).First().Key);
            _earlyCancels[openId] = now;
        }
        // the open may have registered between the lookup and here
        if (_pendingOpens.TryGetValue(openId, out CancellationTokenSource? late))
        {
            try { late.Cancel(); } catch (ObjectDisposedException) { }
        }
    }

    private bool WasCancelledEarly(string openId)
    {
        lock (_earlyCancels)
            return _earlyCancels.Remove(openId, out DateTime at) && DateTime.UtcNow - at <= EarlyCancelLifetime;
    }

    private T Use<T>(string documentId, Func<IWordWindowedDocument, T> action, [System.Runtime.CompilerServices.CallerMemberName] string asked = "")
    {
        try { return LogsEditTimings ? _documents.Use(documentId, Timed(action, asked)) : _documents.Use(documentId, action); }
        catch (WordDocumentClosedException exception) { throw new FastDocViewSourceChangedException(exception.Message); }
        catch (WordDocumentChangedOutsideException exception) { throw new FastDocViewChangedOutsideException(exception.Message); }
    }

    /// <summary>With the timing log on: a request that waited long for the document, or held it long, is told with its name, so a wait has its cause beside it.</summary>
    private static Func<IWordWindowedDocument, T> Timed<T>(Func<IWordWindowedDocument, T> action, string asked)
    {
        const double LongMs = 100;
        long from = System.Diagnostics.Stopwatch.GetTimestamp();
        return document =>
        {
            double waited = System.Diagnostics.Stopwatch.GetElapsedTime(from).TotalMilliseconds;
            long began = System.Diagnostics.Stopwatch.GetTimestamp();
            try { return action(document); }
            finally
            {
                double held = System.Diagnostics.Stopwatch.GetElapsedTime(began).TotalMilliseconds;
                if (waited >= LongMs || held >= LongMs) Console.Error.WriteLine(FormattableString.Invariant($"[edit-timing] service {asked}: waited {waited:0.0}ms for the document, held it {held:0.0}ms"));
            }
        };
    }

    private static string NoteKindName(WordDocumentNoteKind kind) => kind == WordDocumentNoteKind.Endnote ? "endnote" : "footnote";

    private static string BlockKindName(WordDocumentBlockKind kind) => kind switch
    {
        WordDocumentBlockKind.Paragraph => "paragraph",
        WordDocumentBlockKind.Table => "table",
        WordDocumentBlockKind.TableRow => "tableRow",
        WordDocumentBlockKind.ContentControl => "contentControl",
        _ => "other",
    };

    public void Dispose()
    {
        WordDocumentBlockRenderGuard.BlockRenderFailed -= OnBlockRenderFailed;
        WaitForOriginals();
        _documents.Dispose();
    }
}
