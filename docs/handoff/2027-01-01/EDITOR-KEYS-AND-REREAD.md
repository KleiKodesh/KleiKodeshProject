# Notebook editor, worker session: where it stands before Shabbat (Friday 1 January 2027)

Scope: keys, undo and the caret in the notebook editor while an edit waits, the file is read again or the service is away. Nothing else.
Order of work: the coordinator's messages. On Saturday after 18:20 Jerusalem: read the queued messages first, then the list below.

## Branches, oldest first (none is on master yet)

| Branch | Holds | State |
|---|---|---|
| `wip/edits-wait-for-service` 696787775 | typing while the service is away waits for it; a close does not (`editsWaitForService.ts`); ended again while the file is opened again | Linux: service-dies 32 of 32. Windows: run of the coordinator. New on Windows and not tried here: the rig renames the service's program while it must stay away (`serviceDies(before, true)`, run-hosted-rig.mjs) |
| `wip/keys-behind-waiting` cbb85c0b8 (holds the one above and master 07b58a44a) | Home / End and the like behind a waiting edit, then a click; Ctrl+Y / Ctrl+Z with nothing to make at a reopening; Left out of a cell that begins with a table; a format no longer selects its text over a later click | Linux, all green: keys-in-turn 127, file-changed 81, file-changed-pages, pages-reread, nested-end, undo-redraw, select-all, format-two-windows, cell-selection, notebook-text (its one red is the watch on Linux, known); before master 07b58a44a came in. Windows: run 53114223736 green but for one check of service-dies, mended in the check (cbb85c0b8), to be run once more; file-changed there not known here |
| `wip/reread-leftovers` 9c1af5eed (on master d7f83b9a0) | page breaks kept after a reread, old pictures let go | Linux: pages-reread 6 of 6. Windows: green (the coordinator) |
| `wip/reread-caret` (on the one above) | as many paragraphs as before, one put in above and one gone below: the caret found by its text and both beside it | Linux: file-changed, file-changed-pages 87, pages-reread 6, unit tests 3402: green. Windows: not run |

What each does, with its source in VS Code: src/features/fast-doc-view/NOTES.md ("The service away for longer", "Home, End, up, down", "Ctrl+Y with nothing to redo", "The Pages view while the file is read again").

## Left, in this order, each after the coordinator says so

1. What the Windows runs and the reviewer bring on the four branches.
2. The banner "service away" at once, not when the first call has failed (up to 25 s in the app). VS Code: remote.ts `ConnectionLost`, "Disconnected. Attempting to reconnect...".
3. An undo's caret is put twice (`keepCaret`, then `placeCaretWhenDrawn` some ms later): a caret put between the two is lost.
4. A letter typed over several paragraphs and the letters after it: two undo steps, one in VS Code.
5. Strikethrough, super / subscript, grow / shrink, change case read the browser's selection (useFastDocViewFormatting.ts).
6. The styles gallery keeps a renamed style's old name till the document is read again; a table's cells marked for some 8 ms behind an undo.
7. Typing in a text box's paragraph: made in the Pages view, refused in the continuous one.
8. Pages view: more keys refused under 40 ms at a reopening than in the continuous view.
9. Keys with an Enter among them on their way when a file with as many paragraphs comes: refused and told (`placeNow` looks at two numbers alone).

## To run the checks here

`node e2e-hosted/run-linux-rig.mjs <scenario> [--only <words>] [--built]` in KitveiHakodesh/vue-frontend (`PATH=$HOME/.dotnet:$PATH`). Side by side: parts by `--only` with `--built`, 3 or 4 at a time on this machine.
