DESIGN: Replace All with expressions and preserve case on the fast service route. Reading only: nothing built, run, changed or committed.

**The answer:** do not write it anew. A design and an implementation exist: `docs/notebook-designs/regex-replace-design.md` (section 0) and `origin/wip/regex-replace`, FDV 3cc0381c / app 146bec955. They are 8 commits each, and 391 / 399 commits behind field-typing-2. Several of their commits say "tests not run yet" or "not type checked yet". The job is to land that branch, fix what no longer fits fields in the text, and measure.

**Step number:** step 11 in NOTEBOOK-CONTINUE.md (lines 66-67) is the Pages-view Replace All speed work, `wip/replace-pages-2` (b12ea2f5 / f883497dc). It is not in field-typing-2 either (158 / 62 commits ahead). Regex replace is named at line 94.
- Both branches hold "Replace All tells whether a match is left" (d8e4fff4 / d32e9797), and they conflict with each other in FDV.
- Land replace-pages-2 first, then regex on top, with one copy of that commit.

Paths: FDV files are in `/home/user/work/fdv-fieldtyping/FastDocView/Docx/`. Page files are in `/home/user/work/app-fieldtyping/KitveiHakodesh/vue-frontend/src/features/fast-doc-view/`.

## 1. Today
- **Route choice:** useVsCodeFind.ts `replaceAll`. The service route (`replaceAllPlain`) needs all of these: more matches than the list holds (19,999), a plain query, one fixed text, and no line end in it.
- **Everything else goes by the page:** `allMatches` reads the texts of the range from the service (2,000 blocks a step) and matches in JavaScript. `apply` then sends every place and text back as one `replaceEach`.
- **Service:** FastDocViewOpenDocuments.Editing.cs, cases "replaceEach" and "replacePlain".
- **FDV fast route:** DocxWindowedDocument.FindReplace.cs `ReplacePlainLocked` -> `FindPlain` (`SearchBlock`) -> `ReplaceRun.Matched` / `Splice`. It searches and builds in one pass, at most 6 batches held, one splice, one undo step. The journal gets the changes made (`DocxParagraphReplaceEach`).
- **A match over a field** is passed over in both: DocxParagraphFind.cs `SpansMark` (FieldMark -1) and vsCodeFindPlaces.ts `spansMark`.

## 2. What the branch adds
- **DocxTextFind.cs:** `DocxTextFind.Matches`, `DocxExpressionFind` (.NET's engine).
- **DocxScriptExpression.cs `Translate`:** the page's JavaScript expression rewritten for .NET.
- **DocxReplaceText.cs:** groups, case operators, preserve case.
- **FindReplace.cs:** each match has its own length and text; `HasNoMatchLeft`; time limits.
- **Page `replaceAll`:** groups or preserve case use the service at any count, scope included.
- **Page `matchesAfterEdits`:** after an edit only the changed blocks are searched again.

## 3. Work per match and per document
| Step | Ours after landing | VS Code |
|---|---|---|
| Find and count | the range once, in the service; only places cross (list at most 19,999) | whole model (textModelSearch.ts `findMatches`) |
| Replace All | the range once. A match's text is made by the worker that found it. Paragraphs without a match are kept, stretches of 1,024 bytes or more by reference | under 19,999: all matches, then one edit each (`_regularReplaceAll`). At or over it, without a scope: whole text `getValue`, one `String.replace`, whole model replaced (`_largeReplaceAll`) |
| Held meanwhile | places and texts of all matches, once, for the journal | places and texts, or the whole text twice |
| Paragraph with a note mark or a dropped soft hyphen | also a cleaned copy and two place arrays, for that paragraph only | no equivalent |
| Search after it | none when `HasNoMatchLeft`, for a whole-document replace | everything again (`research(false)`) |
| Expression with `\n` / `\r`, or one .NET cannot read alike | the range's texts go to the page. `\n` / `\r` also joins them into one string | joined text too (`_doFindMatchesMultiline`) |

**Undo and cursor**
- VS Code: one undo step (findModel.ts `_executeEditorCommand`). The cursor stays on its text (replaceAllCommand.ts `trackSelection`, `computeCursorState`).
- Ours: one step. The selection is moved by the matches in its own one or two blocks (`replaceAllPlain`).
- Not checked: how field-typing-2's told edits and undo caret behave after a service Replace All. Give it a test.

## 4. LibreOffice in a match (findtxt.cxx; DocumentContentOperationsManager.cxx; ndtxt.cxx)
- **Field that is one character:** `lcl_CleanStr` puts 0x7F in its place, so `ab` does not match across it but `.*` does. `SwTextNode::ReplaceText` then deletes the field with the match.
  - Ours passes over any match touching a field, so `.*` finds nothing in a paragraph with a page number. The comment at `DocxParagraphFind.FieldMark` ("finds nothing across one") holds only for a plain text. This must be fixed.
- **Field that is a range of text:** `ReplaceRange` with `CalcBreaks` deletes around the field mark's own characters and puts the new text in the first part.
- **Links:** text like any other. The new text goes in place, so each character keeps the look of its position (`ReplaceText`, `replaceAt`). Ours takes the look of the first character replaced (DocxParagraphEditor.cs `ReplaceEach`).
- **Tracked changes:** `ReplaceImpl` and `ReplaceRangeImpl`:
  - deletions shown, match part deleted and part not: refused;
  - deletions hidden and recording off: the hidden deletions inside the match are removed;
  - recording on: the new text is inserted with the first character's look, and the old is marked deleted.
- **Tracked changes, ours:** a paragraph with `w:delText` is not searched at all (`FindTextOf` returns null). Runs in `w:ins` are not addressable (DocxRunEditor.cs header comment). Not checked: whether a match can join the text on both sides of an insertion.
- **Time limit:** 23,000 engine steps per search call (textsearch.cxx `RESrchPrepare`), nobody told.
- **Undo:** at 60,000 replacements `lcl_FindSelection` asks, and on yes drops undo. Ours keeps undo at any count, as VS Code does.

## 5. What is missing, in order
1. **Merge** onto the line that has replace-pages-2 and field-typing-2. FDV conflicts on field-typing-2 are in DocxParagraphFormatter.cs, FindReplace.cs, NOTES.md and the two FEATURES files; the app has 12 conflicted files.
2. **Field marks in the branch's `Matches` and the page's `searchedText`.** A real break that git does not flag, found by reading, not run:
   - Both map every unequal mark pair through `FirstAt` / `firstAt`. The field's -1 becomes 0, and `SpansMark` never fires.
   - So in a paragraph that also has a numbered note, or a soft hyphen that is dropped, a match over a field is accepted and the field goes silently.
   - Fix together with section 4: a one-character field is one unmatched-by-letters character of the searched text, as the branch already does for a note mark. `.*` then takes it and the field goes with it. FieldMark's passing-over is deleted. Cost: only paragraphs holding a field.
3. **Range fields and links:** their text is searched now, though the branch's notes still say it is not. Compare `ReplaceEach` with `CalcBreaks` for a match across one end, then correct the notes.
4. **Tracked changes:** not here. RULINGS.md:28 puts `w:ins` / `w:sdt` text as its own step on top of this branch. Until then such paragraphs stay unsearched, and the documentation must say so.
5. **Look by position** (`ReplaceText`). It changes what a recorded edit writes, so it needs a new journal FormatVersion (now 10). Own last commit.
6. **Measure** (section 8).

## 6. Differences kept, with reasons
- **One pass over the old text**, as VS Code. LibreOffice searches again after each replacement; one pass is the speed.
- **Time limits:** 2 s a search, 30 s a Replace All, 3 s a find step. Over it nothing is changed and the user is told, never a silent partial replace.
- **`\w \W \b` and Whole word are LibreOffice's** (`UREGEX_UWORD`, `IsDelimiter`), because JavaScript counts no Hebrew letter as a word's. `\W` alone no longer makes a search multi-line, unlike `isMultilineRegexSource`.
- **Preserve case is VS Code's** (search.ts `buildReplaceStringWithCasePreserved`), on a fixed text only. From the design document, not reopened: LibreOffice has none, and a Hebrew match counts as capitals, so a Latin replacement comes out in capitals.

## 7. Old code that goes
- `DocxPlainFind.IsWholeWord` / `IsSeparator`, the `(Find, Length, Text)` form of `DocxParagraphReplacePlain` (the branch keeps it as a second constructor), and the list-of-starts `ChangesAt`.
- In the page: building texts in JavaScript for searches the service reads, and the "more than 19,999" condition for groups and preserve case.
- `DocxReplacePattern` is already gone on field-typing-2. The merge must not bring it back, and the branch's comment in DocxReplaceText.cs naming it goes too.
- Stays: "replaceMatches" (useFastDocViewFindReplace.ts), which is the app's own search syntax, another feature.

## 8. Tests
- **Already on the branch, to run:** DocxExpressionFindTest.cs, DocxFindReplaceTest.cs, whole-words.txt (1,485 texts), useVsCodeFind.test.ts (180 random edit rounds against a whole search), and the ScriptExpression bench (.NET against JavaScript and ICU).
- **New, FDV and page alike:** `.*`, `ab` and `[^x]+` over a one-character field, alone and beside a note and a soft hyphen. Also a match across each end of a range field and of a link, and the same in a table cell. Each with undo, redo and journal replay equal to the first result.
- **Undo caret** after a service Replace All with `$1`.
- **Counts:** blocks built and drawn for 10 matches in 1,000 and in 50,000 paragraphs must be equal. Blocks searched may follow the range.
- **notebook-live, `only_replace_speed`, same run as Monaco:** plain (not slower than now), plain with preserve case, regex with fixed text, regex with `$1`, and one page-route expression. Edit, undo, redo and longest frame each at or under Monaco.
- **Real Word:** save after a `$1` replace over a field, a link and a note; opens without repair.

## 9. Decisions needed
1. **Two engines.** The branch sends what .NET cannot read alike to the page's route: for example `\p{..}`, a group inside a repeated part, a back reference with case aside, and other scripts' cased letters with case aside. That design (23 Dec) is older than the "no fallbacks" rule (24 Dec). I see it as split coverage, since JavaScript must stay for `\n` anyway, but it needs your or the user's yes. The alternative is one JavaScript engine beside the service; not researched.
2. **`\n` and `\r` expressions** join the whole range's text in the page's memory, as VS Code does, against our lazy rule. LibreOffice's text search runs paragraph by paragraph (`FindTextImpl`; `DoSearch`'s `$` cases aside). I recommend keeping the page route for these only, with the user's OK.
3. **Look by position** now, or as a later commit. I recommend later, since it changes the journal version.

Not verified: everything marked "not checked" above, all speeds, and the branch's claims in its own notes that I did not name a function for.

This session's part is done. Reds on bd7f23df1 / b60da1ab can still come to me.

## 10. Rulings (consultant, 2026-12-25)

1. Two engines: allowed as split coverage. The route is chosen from the expression alone, before any search, and never silently. NOTES lists each construct that goes to the page, with the .NET line that cannot read it alike; one file of cases runs through both engines in CI and gives the same places; the page route reads in bounded steps and is timed beside Monaco. First check the one switch made after reading data (a surrogate pair with an expression that can match empty): before anything is changed, with a test. The user is told that two engines stand; a JavaScript engine beside the service would be a new native dependency and needs the user's yes.
2. Expressions with \n / \r: the page's route stays for these only; it holds the whole text while it matches (already in the brief). Named in NOTES and in the report, measured on 50,000 paragraphs, the text freed after the search. Stopping at the paragraph as LibreOffice does would take away a feature the user decided on: only with the user's yes. First compare our "crosses paragraphs" test with VS Code's isMultilineRegexSource (it is true for \W too).
3. Look by position (LibreOffice ndtxt.cxx SwTextNode::ReplaceText): its own last commit and landing, with its own journal version. First: ReplaceRangeImpl, SwUndoReplace and the tracked-changes branch read in full; empty, shorter and longer new text; a note or field in the match; real Word; speed beside Monaco.
