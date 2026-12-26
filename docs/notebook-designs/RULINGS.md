> The owners' ids (aa7b, a8360, ...) are agents of the paused session: reassign.

# Rulings of the coordinator (2026-12-23), from the user's canon
1. DATA = Word: what the file means and what we write (including LibreOffice's IMPORT guesses: there Word decides).
2. COMMANDS and LAYOUT = LibreOffice's actual code. A Word run that shows another result is NO reason to differ. Differences only where LibreOffice's
   answer is impossible in a .docx or in windowed rendering, or is a time limit / a bug it names itself; each in NOTES with the reason.
3. DocxEditJournal.FormatVersion, .rtf index FormatVersion and PAGED_LAYOUT_VERSION: the coordinator gives the number at landing, one per landing. Every
   branch that changes what a recorded edit writes, or what an index holds, must say so. Journal flag bytes: 47 = fidelity landing, 48 = docx-fidelity-2, from 49 ask.
4. Checked by a second reader against the source, by the coordinator, and by QA, before landing.

CANON 2026-12-23 (root CLAUDE.md on master, "A small change costs a small change"): an ordinary action works in proportion to what changed plus what is on screen, never to the document or everything after the change. Keep and shift, never drop and read again. Every design says for each action what its work is proportional to; every QA treats a breach as a bug.

EXCEPTION to rule 2 (the user's own words: track changes "exactly like msword"): for TRACK CHANGES Word as measured decides, commands included (what accepting, rejecting, deleting, joining and
Replace All do to the records and the text). LibreOffice's code serves where Word was not measured, and for the views and the layout.
Journal bytes given out: 47 fidelity, 48 docx-fidelity-2, 49 and 50 fields/captions, 51 paste (own copy / HTML). Ask before taking one.
Whole word (document find): LibreOffice's rule, all but letters and digits part words; combining marks stay with their letter. Field results: shown = saved = Word as measured.

## Style parity with Word (user, 2026-12-23): "for all styles in general we need parity"
- The note styles are important, the reference mark's style included (Footnote Reference / Footnote Text, Endnote Reference / Endnote Text, their linked character styles).
- Every built-in style a command uses or the user can choose is written into styles.xml as Word itself writes it when it is first used: id, name, basedOn, next, link, uiPriority, qFormat, unhideWhenUsed, pPr, rPr, and Word's localised handling (Hebrew Word file). Measured in real Word, never from memory. A style the document defines already is used as it is, never overwritten.

- 2026-12-23: byte 60 = header / footer text (wip/headers, aeba5a3e1bb4a3243).

- 2026-12-23 owners of the overwork rows (designs/audit-overwork-verdict.md): 6,7,9-12 aa7b; 8 keep-rows; 1 landed; 2 aa23 (field-counters); 3-5,13-15,24,26 a8360; 25 ad2b (design first); 18,19,27,39-43,46 ad96; 28,29 Home tab / large formatting later; 32 Replace All; free: 16,17,20,22,23,30,31,33,34,36,37,44,55.

- Journal bytes given 2026-12-24: 53 text behind a note mark (docx-fidelity-2, was 49 by mistake); 61 header/footer switches (wip/headers). FormatVersion: each takes the next higher number at landing.

- 2026-12-24: runs in w:ins / w:sdt counted as the paragraph own text = FIRST step of track changes (ac0c6fd49827d482c), on top of wip/regex-replace; ab0f writes the list of counting places.

- Journal KINDS: 11-14 part-steps; 15 NotesHeld (joined landing, was 11 on wip/land-fidelity-cs). FormatVersion 5 = joined landing.

- FormatVersion: 5 joined landing, 6 fields in body (aa23), 7 ab0f wip/docx-fidelity-2 (provisional); at landing: master + 1.
- Column delete, last line end of a plain paste: LibreOffice (ab0f). Triple click: VS Code, stays.
- Journal bytes given 2026-12-24 (2): Layout tab: SetPageSetup = 55, SetColumns = 56 (were 47/48 on its branch: taken by fidelity). 54 ParagraphRemoveField (wip/field-typing). Free from 57 (not 60, 61).
- Index versions 2026-12-24: section-mark-number raises all three (.docx, .doc 19, .rtf 36); .docx: whoever lands first of field-counters / section-mark-number takes 34, the other 35. At landing always master + 1.
- 2026-12-24: height of a paragraph that only ends a section: LibreOffice's way in every place (after a paragraph and after a table: no line; first in document / alone in section: a line). Owner a8379, on top of a85804's "top of a page" piece.
- 2026-12-24: jump / view switch lands the page top, not the paragraph; switching back moves the reader: on the list, owner a0b8 (after Layout is on master; uses its stableView / position). One gap fix: aa7b, small FDV branch, merged by a8360, a0b8.
- FormatVersion 12 (2026-12-27): find and replace by expressions (wip/replace-all-1): changes at places are made in content controls too, those in a locked one left out. wip/text-direction takes 13.
