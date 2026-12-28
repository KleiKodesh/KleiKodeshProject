# Single commentary mode (2026-12-29, approved by the user)

**Why:** read one commentary as a continuous book beside the text, not only its pieces on the chosen line.

**What:** a button in the commentary panel's toolbar switches the panel between the list of all commentators
on the line and one commentary as a whole book.
- Opens on the commentator being read, at the place matching the chosen line.
- The toolbar's picker offers every commentator on the book, whatever the line.
- A click on a line, and scroll sync by the panel's sync mode, move the commentary to the matching place.
  No matching place: it stays where it is. One way: scrolling the commentary never moves the book.
- The panel's search covers the whole commentary.
- Saved and restored with everything a panel saves today; works in every panel and in a detached window.

**Not in it:** syncing the book from the commentary; several commentaries side by side in one panel.

## Approaches
1. **A lines view base, wrapped twice (picked by the user).** `BookViewLinesBase` holds the lines view without a tab;
   the main text and the panel are thin wrappers. One scroller, windowed read, search and menus for both.
   Cost: the main view had to be split first.
2. The main lines view with "in a panel" checks: less to move, but the two uses get tangled.
3. A single-book list inside the present commentary view: a second lines view to write and keep up.

Where the code is: `book-view/commentary/README.md`, `book-view/lines/README.md`.
