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
/// one paragraph per line, as one undo step), "undo", "redo", "flush" (the crash journal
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
        return Use(args.DocumentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            int caret = -1;
            bool recovered = false;
            switch (args.Action)
            {
                case "start":
                    DocxEditJournalState state = docx.AttachJournal(EditJournalDirectory);
                    // Edits of another version of the file (it was changed outside, in Word, after a crash): the file wins.
                    if (state == DocxEditJournalState.ChangedOutside) docx.DiscardJournal();
                    recovered = state == DocxEditJournalState.Recoverable;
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
                CanUndo = docx.CanUndo, CanRedo = docx.CanRedo, Recovered = recovered,
            };
        });
    }

    /// <summary>The paragraph's text as the edit offsets count it; the page edits a paragraph only when it shows this text.</summary>
    public string ParagraphText(string documentId, int block) =>
        Use(documentId, document => Editable(document).ParagraphText(block));

    /// <summary>
    /// Writes the edits into the file (a new package swapped in), then opens the saved file: the reply is the new
    /// document (a new id; the old one is closed).
    /// </summary>
    public FastDocViewSummary SaveEdits(string documentId)
    {
        string path = Use(documentId, document =>
        {
            DocxWindowedDocument docx = Editable(document);
            docx.SaveEdits();
            return docx.FilePath;
        });
        Close(documentId);
        return Open(path);
    }

    private static DocxWindowedDocument Editable(IWordWindowedDocument document) =>
        document as DocxWindowedDocument ?? throw new DocxEditRefusedException("Only .docx documents are edited.");
}
