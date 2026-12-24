# Replace All with regular expressions and preserve case on the fast service route

## 0. As built, 2026-12-23. This section overrules every later one where they differ
Code: FastDocView `wip/regex-replace` (DocxTextFind.cs, DocxPlainFind.cs, DocxScriptExpression.cs, DocxReplaceText.cs, DocxWindowedDocument.FindReplace.cs),
app `wip/regex-replace` (useVsCodeFind.ts, vsCodeFind.ts, vsCodeFindPlaces.ts, vsCodeFindWords.ts). LibreOffice read: findtxt.cxx (lcl_CleanStr, FindTextImpl, DoSearch,
Find_Text), swcrsr.cxx FindAll, viewsrch.cxx (REPLACE_ALL, FUNC_Search), textsearch.cxx RESrchPrepare / RESrchFrwrd.

**Route.** No engine of our own: .NET's, given the page's expression rewritten. What cannot be rewritten alike goes to the page's own route as a whole search (never half and half).
Not built, and dropped from the plan: the page Worker with a prepared replace (6.4), the journal in parts (6.5).

**C4, the Hebrew word rule (decided).** `\w \W \b \B` are Unicode's, as LibreOffice opens ICU with UREGEX_UWORD (textsearch.cxx:876): `\b` parts words by UAX 29.
Hebrew letter + `"` or gershayim + Hebrew letter, and `'` or geresh after a Hebrew letter, are inside the word (WB6, 7, 7a-c); so are an apostrophe or full stop between letters (WB6/7)
and `.` `,` `'` between digits (WB11/12); a vowel point belongs to its letter (WB4). `\w` is ICU's set (regexst.cpp gIsWordPattern: Alphabetic, M, Nd, Pc, ZWNJ, ZWJ), written as categories in both engines (L, M, Nd, Nl, Pc and the two joiners); left out: the circled letters U+24B6-24E9.
The Whole word box (coordinator's ruling) is LibreOffice's: textsearch.cxx TextSearch::IsDelimiter with cclass_unicode.cxx getCharType, all but letters (L) and digits (Nd, Nl, No) part words: maqaf, sof pasuk, geresh, curly quotes, dashes, `_`, a note's mark. Two differences, named: a combining mark (M) parts nothing, it goes with its letter; ours works with an expression too, where theirs is ignored (:881). Service DocxTextFind.PartsWords and page vsCodeFind.ts partsWords are held to one file of 1,485 random texts (whole-words.txt) whose places a third reading (Python) made. Only this find bar uses it; a journal's old replace (DocxParagraphFind.IsWholeWord) is replayed as it was recorded.
One rule for find, count, highlighting, replace and the page's own route (vsCodeFindWords.ts, the same sets in JavaScript). `\d \s . ^ $` and the letter case stay VS Code's.
This replaces decision 3 below, the `\w \b` rows of 4.2, the first two lines of 4.3, and "never" for `\b` + alef-bet in 8.1.
"0 differences" in 4.1 was against JavaScript only, on patterns without words. .NET against ICU against JavaScript with words: being measured again (ScriptExpression bench); figures follow.

**The checker's seven points**
| # | LibreOffice | Ours | |
|---|---|---|---|
| 1 Reach | FindAll, InSelAll: from the end of the comments section to the end of the content, so notes, headers, footers and frames too | body paragraphs, tables and block-level content controls, plain and expression alike. A locked control's text (also: bound to a custom XML part, a prompt, a list, a check box) is found, left as it is, counted, and the user is told how many: Word's data, a locked control is not edited. DIFFERS from LibreOffice, whose Replace All asks for no lock (findtxt.cxx SwFindParaText::DoFind -> ReplaceImpl); its single Replace asks SwPaM::HasReadonlySel (pam.cxx), which refuses check box, picture and drop-down controls only. Notes, headers, footers and text boxes are not searched. Nor is a paragraph with a field's code or a tracked deletion in it, nor a table or control holding such a paragraph (a table of contents), nor the text of links and inline content controls: the editor does not read those yet | DIFFERS, for this landing; for both searches after headers land |
| 2 Time limit | per search call: earlier matches in the paragraph stay replaced, the rest goes on, nobody is told | 2 s a search, 30 s a Replace All, 3 s a find step: the whole Replace All is given up, nothing changed, and the user is told | DIFFERS: never a silent partial replace |
| 3 Search after a replacement | the paragraph searched again: `(?<=a)a` -> `b` on `aaa` gives `aba` | one pass over the old text: `abb`, as VS Code | DIFFERS: one pass is the speed |
| 4 Soft hyphens, comment anchors | passed over unless named; one inside a match goes with it (lcl_CleanStr, aFltArr) | the same for plain and expression, service and page. Anchors, and Word's own `w:softHyphen`, have no text here at all. A plain query that holds a soft hyphen among other letters names it (LibreOffice: only one alone, so such a query finds nothing there) | as LibreOffice, but that last |
| 5 A match over a note's mark | the mark is one character of the searched text (lcl_CleanStr has no case for a footnote): `.*` runs over it, `ab` does not match across it. ReplaceRange: CalcBreaks breaks only at an attribute with an end, a footnote has none, so SwTextNode::ReplaceText deletes the footnote's attribute (DeleteAttribute) and SwUndoReplace brings it back | the same: found, counted, replaced, the note goes, one undo brings text, mark and note back; plain and expression, service and page | `one$` finds nothing where a note ends the paragraph, as there. DIFFERS in three things: a note at the very edge of the match stays (`one.*` with the note last; our places cannot say on which side of the edge it is); a match of the mark alone (`\W`, `.`) is none, it has no text to select; a custom mark is text, and a match taking a part of it is passed over |
| 6 Empty paragraphs | only `^`, `\A`, `$`, `^$`, `$^` match | the same for `^`, `$`, `^$`, `$^` (`\A` is no JavaScript) | as LibreOffice |
| 7 The caret | back where it was (Push / Pop, i#8288) | back on its text; the plain one does this today | as LibreOffice |

Left as VS Code's: empty matches inside a paragraph with text (`x*` on `axb` is `-a--b-`; LibreOffice's forward search returns an empty match, RESrchFrwrd and DoSearch's bZeroMatch, and FindAll then goes on by lcl_FindSelection, so by reading at most the first of a paragraph is taken; its backward search drops them but for `$`), and an expression with `\n` or `\r`, whose route is unchanged
(whole text joined in the page; point 6 is not applied there, points 4 and 5 are).

**What the work is proportional to** (canon "a small change costs a small change"): find next = the paragraphs up to the next match, in steps; find previous = steps of 2,000 blocks backward;
the count and Replace All = the range searched, once, which is what was asked. The edit = the paragraphs that match; its undo and redo the same. Held meanwhile: the places and new texts of all
matches, once, for the journal record (accepted by the coordinator; the plain one does the same). After an edit with the find bar open only the blocks it changed are searched again and the list is
corrected (useVsCodeFind.ts matchesAfterEdits; the list is at most 19,999 places, whatever the document; past that the end of the list is filled up from where it stopped). A test holds it against a whole search (written, not run yet)
after each of 180 random rounds of edits (useVsCodeFind.test.ts). Searched whole instead: an expression that crosses paragraphs, more than 64 edits apart, or half the range changed; that search waits
100 ms after the last edit (findModel.ts _updateDecorationsScheduler) - its 240 ms (RESEARCH_DELAY) is for the find box's changes on a large model, not for edits. After a Replace All the service tells when no match is left.
Not in proportion still: an expression only the page reads is sent the texts of the range.

**Journal.** A Replace All is recorded as the changes it made (DocxParagraphReplaceEach), whatever found them: this work needs no new FormatVersion. The commit "new text's look by position" would, as it changes what a recorded edit writes; it is not built: OPEN, owner: this branch's agent, as its own last commit (LibreOffice ndtxt.cxx SwTextNode::ReplaceText: each new character keeps the attributes of its position; a longer text's rest, the last one's).


Research and design only, 2026-12-22. No product code written, nothing committed.

Sources, with the commits read:
- **ours, FastDocView**: `origin/wip/replace-speed-2` eb92ae39 (paths under `FastDocView/Docx/`).
- **ours, app**: `origin/master`. Read at 6b2a599a7; no file of this area changed up to 93f5aa806. Page paths are under
  `KitveiHakodesh/vue-frontend/src/features/fast-doc-view/`.
- **VS Code** main 1c91914aed (`src/vs/...`). **LibreOffice** master 032b9383b2.
- **.NET**: dotnet/runtime release/10.0, and microsoft/referencesource for .NET Framework.

Experiments are in `js/` and `cs/`. "Not checked" means exactly that; the full list is in section 9.

## 1. Our path today

### 1.1 Where the route is chosen
`useVsCodeFind.ts:490-531 replaceAll`. The fast route is taken only when all of these hold (line 508):
`!isWholeList` (matches past MATCHES_LIMIT 19,999, line 33), `search.plain`, `options.plainMatches`, `fixedText !== null`,
and no line end in the text.

| Option | Fast route today | Why |
|---|---|---|
| Match case, whole word | yes | carried by `plainFind()`, tested in `DocxPlainFind.cs:27-88` |
| Regex | **no** | `vsCodeFind.ts:61`: `plain` needs `!isRegex`. The service has no matcher that reads JavaScript expressions (reason stated at `vsCodeFind.ts:9`) |
| Preserve case, plain query too | **no** | line 500: `needsGroups = hasReplacementPatterns \|\| keepsCase`, so `fixedText` is null |
| Line end in the replacement | no | it makes new paragraphs |
| Query not `isPlain` (`vsCodeFind.ts:65-68`: cased letters outside ASCII with case aside, surrogates, line ends) | no | the byte matcher cannot fold them |

### 1.2 Step by step

| Step | Fast plain route | Regex / preserve case route | Whole document or all matches held |
|---|---|---|---|
| Parse | `vsCodeFind.ts:49 parseSearch` | same; flags `g`, `u`, + `i`, + `m` if multi-line | no |
| Match | service, over the bytes: `DocxWindowedDocument.FindReplace.cs:147-306 FindPlain`, `SearchBlock` :158 | page: `useVsCodeFind.ts:140 allMatches`; texts come in steps (`eachBlock` :123, `FindTexts` FindReplace.cs:34, up to 1,000,000 characters a step) | **Regex: all match objects.** Multi-line: also **the whole text** (`vsCodeFindPlaces.ts:96 JoinedBlocks`) |
| Replacement text | one string | `vsCodeFind.ts:182 build` per match | **all texts** (`changes`, :521) |
| Send | one `replacePlain` | one `replaceEach` with every place and text (`apply` :401) | **all, as JSON, then as arrays** (`FastDocViewOpenDocuments.Editing.cs:747-758`) |
| Edit | premade paragraph bytes, up to 6 batches (`ReplaceSlot` :318), then one splice | `ReplaceEachLocked` :445-598, one splice :595 | **Both** hold the places: `ReplacePlainLocked` :364-388 builds a `DocxTextChange[]` for the journal |
| Undo | one step, one journal record (`WriteReplaceEach` :884) | same | record built in memory (`DocxEditJournal.cs:528 Encode`, limit 64 MB :68) |
| Count again | `research(false)` :514, by the service | `research(false)` :530; **a regex sends the document's texts to the page again**, and the usual result is no match, so to the end | list up to 19,999 |
| Drawing | changed blocks only, when the block count is unchanged | same | no |

Points that shape the design:
- Per-change texts already work in the edit: `DocxTextChange.Text`, `DocxParagraphText.cs:136 TryReplaceEach`. Only the matcher and
  the text builder are missing.
- The fast route is not fully windowed today: it holds a list of all places.
- Page matching runs on the page's own thread (no `new Worker(` in `vue-frontend/src`). That page draws every window, so a runaway
  pattern freezes all of them.
- `DocxParagraphFind.cs` has an older .NET regex path and a C# port of the replacement syntax (`DocxReplacePattern` :157-271). It is
  kept only to replay old journals. It must not change; copy from it.

## 2. VS Code, side by side

| VS Code | What it does | Ours |
|---|---|---|
| `findModel.ts:515 replaceAll` | past 19,999 matches with no scope: `_largeReplaceAll`; else `_regularReplaceAll` | same limit, two routes |
| `findModel.ts:532-570 _largeReplaceAll` | whole text as one string, one `String.replace`, one edit | must not hold the text |
| `findModel.ts:572 _regularReplaceAll` | all matches, then `ReplaceAllCommand` | today's page route |
| `textModelSearch.ts:69 isMultilineRegexSource` | multi-line if the source has a line feed, `\n`, `\r` or `\W` | same, `vsCodeFind.ts:37` |
| `textModelSearch.ts:226, :255` | otherwise line by line | same, `vsCodeFindPlaces.ts:49` |
| `textModelSearch.ts:513-554 Searcher.next` | stops when a match ends at the line end; an empty match found twice steps 1, or 2 over a pair | same, `vsCodeFind.ts:103`; the service must copy it |
| `replacePattern.ts parseReplaceString, _substitute` | `$1`-`$99`, `$0`, `$&`, `$$`, `\n`, `\t`, `\\`, `\u \U \l \L` | same, `vsCodeFind.ts:203-261` |
| `search.ts buildReplaceStringWithCasePreserved` | see 6.3 | same, `vsCodeFind.ts:262-281` |

**VS Code's two routes disagree.** Confirmed by running its real modules, with the body of `_largeReplaceAll` copied (`js/rep.cjs`):

| Case | Listed matches replaced | `_largeReplaceAll` |
|---|---|---|
| Whole word `ab` -> `X` in `ab abc` | `X abc` | `X Xc` (whole word ignored) |
| Regex `a` -> `[$1]` in `xa`, no group | `x[$1]` | `x[1]` (`$1` is the offset) |
| Plain `a` -> `[$&]` in `xa` | `x[$&]` | `x[a]` |
| Plain `a` -> `$$` | `$$` | `$` |
| `\s+` -> `_` in `a \n b` | `a_\n_b` | `a_b` (joins lines) |

Ours follows the listed matches: what Find shows is what is replaced. This design keeps that (decision D1).

## 3. LibreOffice, for Word's side

| Question | Source | Ours |
|---|---|---|
| Match across paragraphs | never: `findtxt.cxx:397 FindTextImpl` searches one text node; only `$`, `^$` alone reach the paragraph end | today a multi-line pattern, as VS Code; by decision D2 never |
| Undo | one group: `findtxt.cxx:1083 Find_Text`, StartUndo/EndUndo | one step |
| Formatting of new text | tracking on: first character's attributes (`DocumentContentOperationsManager.cxx:4814 ReplaceRangeImpl`). **Tracking off: by position** (`ndtxt.cxx:3946 SwTextNode::ReplaceText`) | first character's always: `DocxParagraphEditor.cs:151 ReplaceEach`; differs when a match crosses a change of formatting |
| Deleted tracked text in a match | hidden deletions removed; a mix with visible text refused (`ReplaceImpl` :1121-1239) | a paragraph with `w:delText` is not modelled by the fast reader (`DocxParagraphText.cs Reader.Next`) |
| Fields | placeholder character (`lcl_CleanStr` :182) | a paragraph with `w:fldChar` or `w:instrText` is not modelled either |
| Runaway pattern | ICU step limit, `textsearch.cxx:931 setTimeLimit(23*1000)`; the paragraph counts as no match, the user is not told, the rest goes on | .NET match timeout (section 5) |
| Note marks | soft hyphens and comment anchors removed | a match over a numbered mark is not a match (`vsCodeFindPlaces.ts:38 spansMark`); keep |

## 4. JavaScript against .NET

### 4.1 How it was tested
The expected matches come from VS Code's own `SearchParams` and `Searcher`, bundled and run in node 22 (V8 12.4). The same search
loop was then run over .NET 10's `Regex`, and over the .NET Framework engine compiled from Microsoft's published source.
That is the Framework's *source* on the .NET 10 runtime, not a real net48 process.

961,765 distinct random pattern and text pairs, of which 341,451 have a match. Patterns mix ASCII and Hebrew letters, vowel marks,
classes, groups, references, lookarounds and lazy counts. The two engines agree closely as they are and exactly when translated; with ECMAScript the .NET Framework one also refuses about 8,700 patterns per set.

Results for one 200,000-case set (seed 2026), .NET 10:

| Way | Same | Different | Error | Sent to the page |
|---|---|---|---|---|
| .NET as it is | 174,387 | 16,831 | 8,782 | - |
| `RegexOptions.ECMAScript` | 190,719 | 9,239 | 42 | - |
| **Translated, with a gate** | 159,995 | **0** | 0 | 40,005 |

All five sets: 0 differences and 0 errors for the translation, on both engines. The page share says nothing about real use, since
random patterns are far stranger than typed ones.

Two earlier results were wrong and are not used: the first random generator repeated itself (691 distinct cases), and the corrected
one exposed three gaps that are now in the gate. Keep this harness as a test.

### 4.2 The differences

| Subject | JavaScript (VS Code's flags) | .NET default | .NET ECMAScript | Rule |
|---|---|---|---|---|
| `\d` | 0-9 | all decimal digits | same as JS | write the set out |
| `\w` | A-Z a-z 0-9 _ ; with `i` also U+017F, U+212A | **includes Hebrew letters and vowel marks** | ASCII | write out |
| `\b` `\B` | by JS `\w`: **no boundary beside a Hebrew letter** | Hebrew counts as a word | mostly the same | lookarounds on the written set |
| `\s` | includes U+FEFF, not U+0085 | the reverse | ASCII only: misses U+00A0 | write out |
| `.` | not `\n \r U+2028 U+2029` | not `\n` only | same as .NET | write out. U+2028 is our line break |
| `$` | end of the line text | also before a final `\n` | same as .NET | `\z`; `^` is `\A` |
| Case aside | Unicode simple folding (`s` finds U+017F, sigma forms match) | differs for some | differs | expand ASCII by hand; any other cased letter to the page |
| `[]`, `[^]` | nothing, anything | error | error, except `[^]` on .NET 10 | write out |
| `[+-[]` | a range | subtraction syntax, error | error | classes always rewritten, escaped |
| `\u{...}` | code point | error | error | translate |
| `\p{L}`, `\p{Script=Hebrew}` | by the browser's Unicode version | own tables; no `Script=` | same | page |
| Named groups | numbered in order | **numbered last** | same as .NET | translate to plain groups |
| `(?i:...)`, repeated names | depends on the browser (node 22 refuses) | accepted | - | page |
| Group inside a repeated part | cleared at each round | keeps the last value | same as .NET | page |
| Reference to a group that took no part | matches empty | fails | matches empty | conditional group |
| Reference to a group still open, or in a lookbehind | matches empty | differs | differs | page |
| Repeated part that can be empty, `(a*)*` | the empty round is dropped | kept | kept | page |
| Captures in a lookbehind or negative lookahead | JS order | same in the hand cases | same | page, not trusted |
| Surrogate pair | one character | two | two | pair-aware form when the line has a pair; if the pattern can also match empty: page |
| Replacement `$<name>` | not supported by VS Code, stays as typed | supported | - | own parser, never `Regex.Replace` |

`RegexOptions.ECMAScript` alone is not enough: about 1 pattern in 20 differs, including U+00A0 and `$`. `NonBacktracking` refuses
lookarounds and references (run), and does not exist on net48.

Changing case: .NET's invariant mapping differs from JavaScript's for 111 characters to upper case and 9 to lower case, over the
BMP. 102 of the 111 become several characters (sharp s to `SS`). A small table covers them; versions of Unicode may differ between
the browser and .NET, so a test compares the table with the shipped WebView2. No Hebrew letter or mark is affected.

### 4.3 Hebrew
- Text is matched in stored order, so right-to-left changes nothing.
- `\w+` finds no Hebrew and `\bword\b` never finds a Hebrew word, in VS Code and so in ours. `[\u05D0-\u05EA]+` stops at a vowel
  mark; adding `\u0591-\u05C7` to the class goes past it. .NET's own `\w` would have found Hebrew: a silent difference if not translated.
- Whole word uses VS Code's separator list, not `\b`. Vowel marks, maqaf (U+05BE) and gershayim (U+05F4) are not on it; ASCII `"`,
  `'`, `-` are. Checked: alef-bet is found when followed by a space, `"` or `,`, and not when followed by maqaf, a vowel mark or gershayim.
- Preserve case on Hebrew text: a match without case counts as upper case, so a Latin replacement comes out in **capitals**
  (alef-bet -> `abc` gives `ABC`; `12` -> `abc` too). VS Code does this; keep it. A Hebrew replacement is unchanged.

## 5. Runaway patterns
VS Code has no limit. `(a+)+$` on 40 letters and `!` hangs the thread it runs on.

- **Service**: `new Regex(pattern, options, matchTimeout)` throws `RegexMatchTimeoutException` (run on .NET 10). The limit is **per
  call**: many slow calls passed it in total without an exception. So also check a cancel flag and a total between blocks.
- **Page**: only a Worker can be stopped. `terminate()` ended a runaway match while the main thread kept running (checked in node, not in WebView2).
- **A timeout skips one paragraph** (LibreOffice): it counts as no match and the rest is replaced; the message says how many paragraphs were skipped (our addition).
- **Cancel, an error or a newer text version drop everything**: all bytes are prepared beside the document and the splice is the last act. No journal record, no undo step.

## 6. Design

### 6.1 One pipeline, three matchers
`FindPlain`'s pipeline (read a batch, match, make the paragraph's bytes, one splice) stays. `SearchBlock` takes a matcher giving
(offset, length, replacement text) for one line:

1. **Plain bytes** (`DocxPlainFind`), now with preserve case. No regex involved.
2. **Translated regex**, when the gate accepts the pattern *and* the replacement.
3. **The page's own regex, in windows**, for all the rest.

The route follows from the pattern alone, except when a line holds a surrogate pair and the pattern can match empty: then the
service drops the preparation and the page route starts from the beginning.

With groups or preserve case, the service route is used for any number of matches, not only past 19,999. Otherwise the page reads all
texts a second time to collect groups.

### 6.2 The gate
A new `DocxScriptRegex` (working name) in FastDocView: parser, gate and translator, about 200 lines in the prototype `cs/Js.cs`.
- The page checks the pattern first with `new RegExp`, so an invalid pattern shows JavaScript's own message (`regexError`, `vsCodeFind.ts:80`).
- The translator accepts only what it knows. An unknown construct goes to the page, never to a guess.
- No `IgnoreCase` and no `ECMAScript` option: every set is written out, so .NET versions and culture cannot change it.
- `RegexOptions.Compiled` does nothing here: the service is NativeAOT (`KitveiHakodeshService.csproj:14`) and `Regex.cs:105` then uses the interpreter.

### 6.3 Replacement text
A C# port of `parseReplaceString`, `_substitute` and `buildReplaceStringWithCasePreserved`, separate from the journal's
`DocxReplacePattern`. Details to keep: `$12` with 2 groups is group 1 and `2`; `$1` without groups stays as typed; `\E` is not an
operator; preserve case works only on a replacement without patterns.

A literal line end in the replacement makes paragraphs and stays on today's route. `\t` and control characters go through the full paragraph
editor (`IsPlain`, `DocxParagraphText.cs:215`), as today.

### 6.4 The page route, in windows
A prepared replace in the service, tied to one text version:
1. `begin(version, scope)`.
2. For each window: the service sends texts, the Worker matches and builds, the page returns places and texts, the service prepares
   the bytes and forgets the texts.
3. `commit` makes one splice, one undo step, one journal record. `cancel`, an error or a newer version drops it.

One window is in flight plus one read ahead. The page holds no list. This also ends today's one big `replaceEach` message.

### 6.5 No full list anywhere
- `ReplacePlainLocked` keeps `places`, `replaced` and `DocxTextChange[]`. Batches finish in order, so the new pieces can go
  straight into the run being built, and the places straight into the journal record.
- The record is written in parts, as `DocxEditJournalBodyChangePart` already does for big inserts (`DocxEditJournal.cs:43, :435-439`): a
  change missing a part is cut off on open. This needs a new record kind; old kinds stay readable.
- **What does grow with the edit**: the new bytes of changed paragraphs and one piece per changed stretch, needed for undo. Same as today.

### 6.6 Finding and counting
The same matchers answer find and the count after the edit, as `plainMatches` does. Without this, a fast regex Replace All would still
end with the whole document's text going to the page to count zero matches.

### 6.7 Multi-line patterns
VS Code joins the whole text; so do we today. Decided (D2): a match stays in one paragraph. `\W+`, `[^x]*` match inside the paragraph, one paragraph at a time, on the fast
route; no text is joined and `JoinedBlocks` goes away. A pattern that needs a paragraph end (`a\nb`) then finds only a line break inside a paragraph [C4].

### 6.8 Formatting
New text takes formatting by position, as LibreOffice with tracking off: new character n has the look of old character n, and text beyond the old length the look of the last
replaced one. Where the match has one formatting only, this is today's result byte for byte. It changes finished behaviour of the plain route too [C6]. Word's own result is not checked; commit 9 probes it in real Word.

## Decisions from LibreOffice's source (2026-12-22)

User: all questions are decided by what LibreOffice does. Call paths, lines and commit (519be9d0): `libreoffice-decisions.md` in this folder. These rules overrule anything else in this file; [C#] = a clash listed there, for the user or coordinator to confirm.

1. **Reach:** a match stays inside one paragraph. `\W+`, `\s+`, `[^x]*` stop at its end. Only `$`, `^$` and `$^` alone may take the paragraph end itself (then replacing joins paragraphs); LibreOffice does this, VS Code does not, so it is part of [C4] and not built until confirmed.
2. **Anchors:** `^` and `$` are the paragraph's start and end. `\n` in the replacement starts a new paragraph, as now.
3. **Syntax and results within a paragraph stay VS Code's** (user, 2026-12-16): LibreOffice's ICU differs (Hebrew counts in `\w` and `\b`, `&` is the whole match, no `\u \L`). Two user decisions meet here [C4].
4. **Limit:** per paragraph; over it = no match there, the rest goes on. We also say how many were skipped.
5. **Replace All replaces exactly what Find lists, at any count.** LibreOffice clears whole word when the expression box is on; VS Code combines them; keep VS Code's.
6. **Undo: always, one step.** LibreOffice asks to switch undo off at 60,000 replacements; not taken, our undo does not hold a record per match [C5].
7. **Where:** body, notes, headers and footers belong to one Replace All there; hidden and protected paragraphs are skipped; field results are not searched. Whether ours reaches notes and headers: not checked.
8. **Formatting of new text: by position** when tracking is off [C6].
9. **Preserve case does not exist in LibreOffice.** VS Code's rule stays as designed (6.3).
10. The gate no longer needs a multi-line case. Section 4's test data stays valid for single lines; the last row of section 2 (`\s+` over a line end) is now simply two matches.

## 7. Decisions for the user
- **D1. Decided (LibreOffice uses one matcher at any count): which VS Code behaviour past 19,999 matches?** Replace exactly what Find lists, as ours does today. VS Code's large route
  ignores whole word and can join lines.
- **D2. Decided by LibreOffice: a match never leaves its paragraph**; no whole text, no limit in paragraphs. To confirm [C4]: this takes away multi-line find, which works today and
  is VS Code's (user, 2026-12-16).
- **D3. Decided by LibreOffice in kind: a limit per paragraph; the paragraph that hits it is skipped and the rest is replaced.** Ours: 2 seconds per match call (its limit is in engine
  steps, no time to copy). Cancel, which LibreOffice lacks while running, stays and leaves nothing replaced.
- **D4. No answer in LibreOffice (one engine, no fallback). Only if commit 1 shows .NET's interpreter is too slow:** send all regexes to the page Worker, or ship a small JavaScript regex engine
  (such as QuickJS's libregexp, not researched) beside the app.

## 8. Work plan

Start after both branches land. **R** = file changed by `wip/replace-speed-2`, **P** = by `pages-layout-rebased`.

| # | Commit | Files |
|---|---|---|
| 1 | **Speed first, no product code**: the translated regex on the service's AOT build, the page Worker and Monaco, same run, on the sample document. Decides D4 | new benchmark; notebook-live.yml **P** |
| 2 | Replacement text and preserve case in C#, with VS Code's results as test data | new `DocxScriptReplace.cs`; test; Tests/Program.cs **R P** |
| 3 | Preserve case on the plain fast route | DocxWindowedDocument.FindReplace.cs **R**; FastDocViewOpenDocuments.Editing.cs **P**; notebooksApi.ts **P**; useVsCodeFind.ts |
| 4 | Gate and translator, with the harness of 4.1 | new `DocxScriptRegex.cs`; tests; Tests/Program.cs **R P** |
| 5 | Regex in find, count and Replace All, with timeout and cancel | FindReplace.cs **R**; Editing.cs (app) **P**; Dispatcher.cs **P**; useVsCodeFind.ts; vsCodeFind.ts |
| 6 | No full lists: pieces and journal in parts | FindReplace.cs **R**; DocxWindowedDocument.Editing.cs **R P**; DocxEditJournal.cs **P**; DocxEditStep.cs **P** |
| 7 | Page route: Worker and prepared replace | new Worker; useVsCodeFind.ts; vsCodeFindPlaces.ts; notebooksApi.ts **P**; app Editing.cs **P**; Dispatcher.cs **P** |
| 8 | Messages: stopped, too slow, cancelled (he + en) | i18n fastDocView.json **P**; VsCodeFindBar.vue |
| 9 | Live speed test, Word checks, NOTES.md, SUPPORTED-FEATURES.md | replace-speed-scenario.mjs **P**; monaco-replace-speed.mjs; docx-package-save.yml **P**; NOTES.md **R P**; docs **P** |

Each commit gets QA, and each FastDocView commit gets its pin. Commits 2 and 4 are mostly new files, so they conflict least.
`vsCodeFind.ts`, `useVsCodeFind.ts`, `vsCodeFindPlaces.ts` and `DocxPlainFind.cs` are changed by neither branch.

### 8.1 Test cases, with VS Code's results
All produced by running VS Code's code (`js/oracle.cjs`, `js/rep.cjs`).

| Find | Replace | Text | Result |
|---|---|---|---|
| `(\w+) (\w+)` | `$2 $1` | `one two` | `two one` |
| `(a)(b)` | `$12` | `ab` | `a2` |
| ten groups | `$10` | `abcdefghij` | `j` |
| `a` | `[$1]` | `xa` | `x[$1]` |
| `a` | `[$&]`, `[$0]` | `a` | `[a]` |
| `a` | `$$1` | `a` | `$1` |
| `(?<n>a)` | `$<n>` | `a` | `$<n>` |
| `(a)\|(b)` | `[$1$2]` | `ab` | `[a][b]` |
| `(\w+)` | `\u\L$1` | `ABC` | `Abc` |
| `(\w+)` | `\u\u$1` | `abc` | `ABc` |
| `(\w+)` | `\U$1\E-$1` | `ab` | `AB\E-ab` |
| `(\w+) (\w+)` | `\U$1 $2` | `ab cd` | `AB cd` |
| `(.+)` | `\U$1` | `straße` | `STRASSE` |
| `a` | `x\ty`; `\\n` | `a` | x, tab, y; `\n` as two characters |
| `x*` | `-` | `axb` | `-a--b-` |
| `\w+` | `xy`, preserve case | `ABC abc Abc` | `XY xy Xy` |
| `word` | `other`, preserve case | `word Word WORD wORD` | `other Other OTHER other` |
| `foo-bar` | `new-thing`, preserve case | `Foo-Bar FOO-BAR Foo-bar` | `New-Thing NEW-THING New-thing` |
| `foo-bar` | `newthing`, preserve case | `Foo-Bar` | `Newthing` |
| alef-bet | `abc`, preserve case | alef-bet | `ABC` |
| `12` | `abc`, preserve case | `12` | `ABC` |

Matches only: `\bab\b` is found in alef + `ab`; `\b` + alef-bet + `\b` never; `\s` finds U+FEFF, not U+0085; `.` skips U+2028;
`.` takes an emoji whole; `(?:(a)|b)*` on `ab` leaves group 1 empty; `(?<y>a)(b)(?<x>c)` numbers 1, 2, 3; `s` with case aside
finds U+017F.

Must also hold: a cancel leaves the document, the journal and undo unchanged; a timeout skips only its paragraph; replay after a crash gives the same bytes;
the service route and the page route give the same bytes for every accepted pattern.

### 8.2 Live speed test
- `replace-speed-scenario.mjs runReplaceSpeed`: take `isRegex` and `preserveCase` and press the find bar's own toggles. Its "shown" test
  (`text.includes(to) && !text.includes(from)`) needs an expected text for regex, since the pattern is not in the text.
- `monaco-replace-speed.mjs`: add `isRegex` and `preserveCase` to `find.getState().change(...)`.
- Cases: plain (must not get slower), plain + preserve case, regex with a fixed text, regex with `$1`, a pattern for the page route.
  Each needs more than 19,999 matches so that Monaco takes its large route, and must avoid the cases of section 2 where the results differ.
- Pass: every round of replace, undo, redo and longest frame at or under Monaco's, same run. Compare the final texts too.

The only existing numbers are for plain text, run 50697812445 (Replace All shown, ms): ours 511 / 522 / 731, Monaco 582 / 572 / 572. There is none
for regex or preserve case.

### 8.3 Docx and Word
Per case: schema check, read back, untouched parts byte for byte. Word-saved samples: a match across runs with different
formatting, beside a note mark, in a table cell, a hyperlink, a paragraph with a field, tracked insertions and deletions, a line break. In real Word
(docx-package-save.yml): opens without repair and shows the same text and formatting.

## 9. Not checked
- Speed of any regex route. No local timing is reported.
- A real .NET Framework process, and the NativeAOT build (only a normal .NET 10 run).
- WebView2's own V8 and Unicode version; node 22 stood in for it. `(?i:...)` and repeated names may be valid there.
- Word's formatting for its own `\1` replacements, and Word's preserve case.
- How the fast reader's skipping of text inside `w:hyperlink` and `w:ins` compares with the full editor.
- QuickJS libregexp and any existing JavaScript-to-.NET converter.
- Lines with several matches in tables with the translated matcher (the harness runs one line at a time).
- Whether every caller of FastDocView's net48 build uses find at all.
