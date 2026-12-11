using global::FastDocView;
using global::FastDocView.Docx;
using KitveiHakodesh.Core.Common;
using MessagePack;

namespace KitveiHakodesh.Core.FastDocView;

/// <summary>
/// fastDocViewEdit: one edit of an open .docx (FastDocView docs/EDITING-PLAN.md). <see cref="Action"/>:
/// "start" (attach the crash journal; unsaved edits from a crash are replayed), "text" (replace <see cref="Length"/>
/// characters from <see cref="Offset"/> of paragraph <see cref="Block"/> with <see cref="Text"/>), "split" (Enter at
/// <see cref="Offset"/>), "join" (the paragraph and the next become one), "replace" (paste / typing over a selection: from
/// <see cref="Offset"/> of <see cref="Block"/> to <see cref="EndOffset"/> of <see cref="EndBlock"/> becomes <see cref="Lines"/>,
/// one paragraph per line, as one undo step), "revert" (the unsaved edits are dropped and the document closed: the user
/// took the file's version after it changed outside; the page opens it again), "undo", "redo", "flush" (the crash journal
/// forced to the disk: the page asks a moment after the last edit, as VS Code writes its backups 1 s after a change).
/// </summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditArgs
{
    public string DocumentId { get; set; } = "";
    public string Action { get; set; } = "";
    public int Block { get; set; }
    public int Offset { get; set; }
    public int Length { get; set; }
    public string? Text { get; set; }
    /// <summary>"text": the typing goes on (same kind of edit as the last, same paragraph): one undo step takes both back.</summary>
    public bool ContinuesUndoStep { get; set; }
    /// <summary>"replace": where the range ends.</summary>
    public int EndBlock { get; set; }
    public int EndOffset { get; set; }
    /// <summary>"replace": the new text, one paragraph per line (at least one; '' for a delete).</summary>
    public string[]? Lines { get; set; }
}

/// <summary>The document after an edit: the page lays it out again from <see cref="BlockCount"/> and puts the caret in <see cref="CaretBlock"/>.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewEditResult
{
    public int BlockCount { get; set; }
    /// <summary>The block the change is in (undo / redo: where it was undone), -1 when nothing changed.</summary>
    public int CaretBlock { get; set; } = -1;
    public bool HasEdits { get; set; }
    public bool CanUndo { get; set; }
    public bool CanRedo { get; set; }
    /// <summary>"start": unsaved edits of an earlier session were recovered (draw the whole document again).</summary>
    public bool Recovered { get; set; }
    /// <summary>"start": unsaved edits of an earlier session could not be applied (the file was changed outside since) and were dropped.</summary>
    public bool DroppedEdits { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSaveEditsArgs
{
    public string DocumentId { get; set; } = "";
    /// <summary>Keep this version over a file changed outside since it was opened (the user chose so).</summary>
    public bool Overwrite { get; set; }
}

/// <summary>A save: the saved file opened again, or <see cref="ChangedOutside"/> (nothing written; the edits are kept).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewSaveResult
{
    public FastDocViewSummary? Summary { get; set; }
    /// <summary>The file changed outside since it was opened: the page asks whether to overwrite it or take it.</summary>
    public bool ChangedOutside { get; set; }
    /// <summary>Keeping this version was refused: the file's other parts (images, lists, styles) changed too. Nothing written.</summary>
    public bool CannotOverwrite { get; set; }
    /// <summary>The undo history went on to the saved file's copy (false: the reopened file differed; undo starts anew).</summary>
    public bool HistoryKept { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class FastDocViewParagraphTextArgs
{
    public string DocumentId { get; set; } = "";
    public int Block { get; set; }
}

public sealed partial class FastDocViewOpenDocuments
{
    /// <summary>Crash journals of unsaved edits, beside the app (AppFileLocator), one per edited document.</summary>
    public static string EditJournalDirectory => Path.Combine(AppFileLocator.DataRoot, "FastDocViewEditJournals");

    public FastDocViewEditResult Edit(FastDocViewEditArgs args)
    {
        // A page that reloaded (or a window that went away) left its copy open with the journal attached: the newest
        // copy takes the document over, and the journal brings back what the old one had not saved.
        if (args.Action == "start") _documents.CloseOtherCopiesOf(args.DocumentId);
        FastDocViewEditResult edited = Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            int caret = -1;
            bool recovered = false, dropped = false;
            switch (args.Action)
            {
                case "start":
                    DocxEditJournalState state = docx.AttachJournal(EditJournalDirectory);
                    // Edits of another version of the file (it was changed outside, in Word, after a crash): the file wins.
                    // Told to the page: the user learns their old unsaved edits are gone (they cannot apply to another file).
                    if (state == DocxEditJournalState.ChangedOutside) docx.DiscardJournal();
                    recovered = state == DocxEditJournalState.Recoverable;
                    dropped = state == DocxEditJournalState.ChangedOutside;
                    break;
                case "revert":
                    docx.DiscardJournal();
                    break;
                case "text":
                    docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceText(args.Offset, args.Length, args.Text ?? "", args.ContinuesUndoStep));
                    caret = args.Block;
                    break;
                case "replace":
                    string[] lines = args.Lines is { Length: > 0 } given ? given : [""];
                    docx.ApplyParagraphEdit(args.Block, new DocxParagraphReplaceRange(args.Offset, args.EndBlock, args.EndOffset, lines));
                    caret = args.Block + lines.Length - 1;
                    break;
                case "split":
                    (int run, int offset) = DocxParagraphEditor.RunAt(docx.BlockXml(args.Block), args.Offset);
                    docx.ApplyParagraphEdit(args.Block, new DocxParagraphSplit(run, offset));
                    caret = args.Block + 1;
                    break;
                case "join":
                    docx.ApplyParagraphEdit(args.Block, new DocxParagraphJoinNext());
                    caret = args.Block;
                    break;
                case "undo": caret = docx.Undo() ?? -1; break;
                case "redo": caret = docx.Redo() ?? -1; break;
                case "flush": docx.FlushJournalToDisk(); break;
                default: throw new ArgumentException($"Unknown edit action '{args.Action}'.", nameof(args));
            }
            return new FastDocViewEditResult
            {
                BlockCount = docx.BlockCount, CaretBlock = caret, HasEdits = docx.HasEdits,
                CanUndo = docx.CanUndo, CanRedo = docx.CanRedo, Recovered = recovered, DroppedEdits = dropped,
            };
        });
        if (args.Action == "revert") Close(args.DocumentId);
        return edited;
    }

    /// <summary>The paragraph's text as the edit offsets count it; the page edits a paragraph only when it shows this text.</summary>
    public string ParagraphText(string documentId, int block) =>
        Use(documentId, document => Editable(document).ParagraphText(block));

    /// <summary>
    /// Writes the edits into the file (a new package swapped in), then opens the saved file: the reply is the new
    /// document (a new id; the old one is closed).
    /// </summary>
    public FastDocViewSaveResult SaveEdits(FastDocViewSaveEditsArgs args)
    {
        DocxEditHistory? history = null;
        string? path = Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            try { docx.SaveEdits(args.Overwrite); }
            catch (WordDocumentSourceChangedException) { return null; }      // kept open with its edits: the page asks
            catch (DocxOverwriteRefusedException) { return ""; }  // told to the page: CannotOverwrite
            catch (IOException exception) when (FastDocViewFileBusyException.IsBusy(exception))
            {
                throw new FastDocViewFileBusyException(exception.Message, exception);      // the page tries again
            }
            history = docx.TakeEditHistory();
            return docx.FilePath;
        });
        if (path is null) return new FastDocViewSaveResult { ChangedOutside = true };
        if (path.Length == 0) return new FastDocViewSaveResult { ChangedOutside = true, CannotOverwrite = true };
        Close(args.DocumentId);
        FastDocViewSummary summary = Open(path);
        bool kept = false;
        if (history is not null)
        {
            // Undo goes on across the save (VS Code): the saved file's copy takes the history over when it holds the same body.
            try
            {
                Use(summary.DocumentId, document => { Editable(document).AdoptEditHistory(history); return 0; });
                kept = true;
            }
            catch (DocxEditRefusedException) { kept = false; }       // reported to the page: HistoryKept false
        }
        return new FastDocViewSaveResult { Summary = summary, HistoryKept = kept };
    }

    private static DocxWindowedDocument Editable(IWordWindowedDocument document) =>
        document as DocxWindowedDocument ?? throw new DocxEditRefusedException("Only .docx documents are edited.");
}
