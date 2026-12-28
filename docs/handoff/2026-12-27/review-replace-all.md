# Review of "Replace All over line ends" - stopped by the user's end of day (2026-12-27)
FastDocView 3bd3d219..1ea55e1e, app f4e3b507d..2e8aafe31 (wip/replace-all-2).
VERDICT: NONE. Not reviewed to the end; nothing was built or run. No bug proven. Do not land on this review.

## Read only (nothing run)
Whole: DocxWindowedDocument.FindJoined.cs, DocxJoinedText.cs; diffs of DocxScriptExpression, DocxParagraphEditor,
DocxParagraphText, DocxSearchThreads, DocxPlainFind, UndoRange, Editing, NOTES.md; the two Word probe scripts.
Part: DocxWindowedDocument.FindReplace.cs (ReplaceRun, ReplaceInParagraphs, ReplaceInTable, KeptPlaces, Replaced,
InsideParagraph, LeavesNothing), DocxExpressionFindTest (paragraph end, section break, joined document checks).

## Suspicions to test first (from reading, none confirmed)
1. FindReplace.cs ReplaceInTable, cost: "one pass" covers only matches from cell to cell. A match over two paragraphs of
   the SAME cell (`if (!isOfCells) break;`) is made alone with DocxTableEditor.ReplaceRange, then the loop reads the whole
   table again (DocxTableText.Read). Looks like joins x table size. Case: a table of 2,000 rows, two paragraphs in each
   cell, `\n` to a space. Time it against 1,000 rows. The base had the same loop, so it may be older than this change.
2. ReplaceInTable, borders: a cell's end (\x07) counts as a line end (DocxJoinedText constructor), so `\n` to ' ' matches
   each cell's end too: the text goes into the first cell, the cells stay. By reading, each cell gets a space at its end,
   and `\n` to `\n` a new empty paragraph. The brief says a match must never go over a cell border. The tests take
   "cells stay" as intended (DocxExpressionFindTest.KeptAsText). Word's answer for ^p at a cell's end is not in the two
   probe scripts I read: ask Word before calling it a bug or right. Whether the page did this before: not checked.

## Read, nothing found
- DocxScriptExpression LineReach / Landmark: ^ $ \b, lookbehind, repeats, references, at reading level only.
- Section break: a match over it is left out (Paragraphs.Make), the break put back on the last paragraph made.
- Old path: the diff replaces ReplaceInTable's old loop; I did not search for other old code left beside the new.

## Not reviewed
- App diff (15 files): only its file list seen.
- ReplaceInParagraphs: threads, exceptions, cancellation, memory of one huge joined paragraph; not worked through.
- Bookmarks, comments, fields over the border, footnotes, tracked paragraph marks, w:id / w14:paraId, numbering, pictures,
  rtl / bidi; markup between blocks (a body-level bookmarkEnd); undo / redo bytes.
- LibreOffice's and Word's sources behind the citations were not opened.

## Random check: written, NEVER compiled or run
/tmp/claude-0/s/644687074087/scratchpad/ho-tools/RevCheck.cs. My build waited in the heavy.sh queue and was stopped.
It makes documents (paragraphs, lists, nested and merged tables, bookmarks, comments, notes, tracked changes, fields,
sections, rtl), compares the text with .NET Regex over the joined text, checks the schema, ids, pairs, last w:p of a cell,
and undo / redo bytes. Its text model accepts "cells stay" (point 2). Expect compile errors and model errors first:
a difference is a finding only after a look at the case.
How to run, in a throwaway worktree of 1ea55e1e with both submodules filled:
1. Copy RevCheck.cs into FastDocView.Tests/.
2. FastDocView.Tests.csproj: add <PackageReference Include="DocumentFormat.OpenXml" Version="3.3.0" />.
3. Program.cs, before case "--find-expression":
   case "--rev": RevCheck.Go(int.Parse(args[i+1]), int.Parse(args[i+2])); i = args.Length; skipSynthetic = true; break;
4. dotnet run -c Release --project FastDocView.Tests -- --rev 3000 1      (documents, first seed)
