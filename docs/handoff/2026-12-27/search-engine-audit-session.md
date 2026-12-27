# Audit discussion with the user: state (2026-12-27, 10:33 Jerusalem time)

Written by the audit session (`session_01MWaM7bwnFSitE4AuRyYddA`), filed by the search engine session. The findings themselves:
`search-engine-audits.md` beside this file. What the session "read" or "measured" was not checked again by a second reader.

## How the user wants this work (their words)
- One item at a time: "yiu are rchestor we duscus stuff one by one and ince dcuded yiu lunch sub agnt onit". Being ready for an
  item means ready to DISCUSS it. Start an agent only after a clear decision; never go to the next item unasked.
- "saying aworng stuff making assumptions etc can you make sure this behaviour stops": read the code just before each
  claim, mark the rest "not checked", short simple answers.
- **An index format change may be offered as an option, openly, with its price** ("teh rule is mean so you dont go around
  destroying the format"). Nothing is changed in the format without the user's OK.

## Item 1, in discussion: a per-book update's delete. NO design decided; the user wants it done right, not postponed
Read in the code:
- `LineWriter::delete_book` -> `BookSetQuery` reads the book column of every line for each delete operation (lines.rs:1984, 2703).
  `LineWriter::delete(line_id)` is a term delete (lines.rs:1964). `book_id` is a fast field, not indexed (schema.rs:311); `line_id` is.
- The search's `book_docs` keeps each book's first and last doc per segment (searcher.rs:2000); deletes do not use it.
- Both hosts compare `book.contentHash` and replace the whole book (LineIndexAdapter.BookUpdates.cs:88, 136; book_updates.dart:208, 269).
- Otzaria/SeforimLibrary 6af3e7f: contentHash covers line text, lineIndex and notes (BookContentHash.kt). A release's patch holds
  row-level upsert / delete tables, lines included (PatchDbProducer.kt:693, PatchTables.kt:79); its LuceneUpdater.kt (16, 149)
  updates its own index from them. An inserted line shifts lineIndex, so later lines count as changed too (concluded, not seen).

Measured (made-up short lines, 4-core cloud machine), one commit with 0 / 1 / 10 / 50 deleted books:

| | 0 | 1 | 10 | 50 |
|---|---|---|---|---|
| today, 4M lines | 9 ms | 32 | 183 | 838 |
| today, 1M lines | 11 ms | 18 | 55 | 231 |
| book number indexed (bare index without text) | 7 ms | 10 | 10 | 12 |

With the number indexed, an engine index of 1M lines grows 13.98 -> 14.43 MB; build time about equal. Books broken into pieces
inside one segment appeared only when books grew and no repack ran (33 of 800, up to 280 pieces).

Options: (a) direct lookup by book number: simplest, but a format change, every user rebuilds once; (b) a per-segment list
of every stretch of each book, perhaps shared with the search; (c) the patch's exact lines where available, whole books
otherwise. The user was last asked whether (c) is the direction; no answer yet.
Not checked: whether the patch file still exists when the index is updated; how many lines a real update changes; a real
update on the full library.
Correction: this row was ranked first without a measurement. It is small beside a merge (1.23 min) or a re-sort (2.56 min in
ENGINE-REFERENCE.md).

## Also discussed
Autocomplete's 1,024 words (missing cap C): the session withdrew its proposal. Past the limit the half-typed word is only not used to
narrow (inline_suggest.rs:768, 786), and cutting the list could hide a continuation. The user said "ok": read as "leave it",
not a firm decision.

## Not discussed yet
Every other row of the three audit tables. No code exists: `wip/book-delete` is empty and was never pushed.

## Added after reading that session's conversation from 10:06 to its end at 10:33 (the start holds the audits, filed in `search-engine-audits.md`)
More about item 1 (its statements, not checked again):
- The measurement continued: 200,000 lines: 13 / 13 / 23 / 61 ms for 0 / 1 / 10 / 50 books. About 17 ms a book at 4M lines; about 33 ms a
  book at 7.9M is a calculation. After six updates of 40 books with the merge not finished, 212 of 800 books lay in more than one segment.
- The user pointed out two things that a design must hold: after an update, before the sort has run, a book's lines are not
  together (it was right: see the pieces above); and an update may change only certain lines, not the whole book.
- Option (b) in detail, proposed, NOT accepted: the first delete in a segment writes down every stretch of every book, later deletes
  read only those; one list shared with the search's `book_docs` instead of a second one, so searches in a book also skip the other
  books' lines. Open in it: deletes also run on new segments the search does not see yet, so when is a list thrown away.
- A fourth way named: the app keeps a short fingerprint of each line in a file of its own and compares (storage, and the
  book's texts are read).
- Must stay: a delete removes only lines added before it ("delete the book, then add its new lines"); an update that is cut off
  leaves whole books only.
- Rejected by the user: leaving it because it is small ("bad implemantion and neds to be doen right now").

Autocomplete: only the C# library has it here; the Dart package does not.

**A question the user never answered**: may this rule go into CLAUDE.md? "Before saying the engine lacks something or why it is slow,
search the code for an existing mechanism and cite file:line. Not found or not checked: say so, and propose nothing on it.
Simplifying for the user must not change the facts."

Nothing else is left in that session: no code, no branch, no run. It can be archived.
