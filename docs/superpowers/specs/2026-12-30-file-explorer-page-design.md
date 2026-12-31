# File explorer page: design

Program: Kitvei HaKodesh (desktop app and Word add-in panes). Status: approved by the user 2026-12-30.
Items marked **(our call)** were not stated by the user.

## Intent

Clicking "open file" in the side rail opens a page inside the app instead of the Windows open dialog. The user should
feel they are using Windows 11 File Explorer: it looks like Explorer and behaves like our book catalog.

## What the user asked for

- **Looks like Windows 11 File Explorer, behaves like the catalog** (user, 2026-12-30). A folder tree at the side, as in Explorer; no
  tree in the side panel.
- Shows only folders and the files the app supports.
- Right-click offers every action the Windows context menu offers, including what other programs add: the real Windows
  menu, drawn in our Vue style.
- The Windows 11 Explorer toolbar.
- Folders load dynamically. The page always resumes at the last visited path.
- Folders that obviously hold no user documents are left out.
- It replaces the dialog behind the side rail's open file button.

## Non-goals

- Showing unsupported files, zip contents, phones or other non-disk shell locations.
- Replacing the pickers that return a path to a feature (PDF only, database file). They keep the Windows dialog.
- Replacing the personal area page, which keeps the user's chosen roots.

## Failure even if it works

- Data lost without the user knowing, above all files we do not show.
- A slow shell extension freezing the app.
- A menu that looks real but silently lacks or misroutes a command.

## Approach

A new page of its own, built on the catalog's shared behaviour (navigation, path, keyboard, folder-by-folder loading), with its own
Windows 11 Explorer look. Chosen by the user.

## Layout

Wide (mirrored in Hebrew):

    <- -> ^ refresh | This PC > D: > Books
    New | Cut Copy Paste Rename Share Delete | Sort View | ... | search
    ---------------------------------------------------------
    Quick access  |  Name | Date modified | Type | Size
    This PC       |  folders, then files
      C:  D:      |

Side panel: no folder tree; toolbar buttons that do not fit move into "...".

- Everything drawn follows Windows 11 Explorer: toolbar, address bar, navigation pane, column headers, rows, icons, hover and
  selection, spacing, status line. Checked side by side with the real one, not from memory. 
- **Icons are the computer's own** (user, 2026-12-30): the icon Windows shows for the file, in the size and screen scale needed, read
  from the shell and cached. One icon per file type, since most types share one; folders, drives and files with an icon of their own are cached
  by the shell's icon number. Kept in memory for the app's run, nothing on disk **(our call)**; dropped when Windows says icons or
  default programs changed. Rows show at once with the app's own icon (`documentIcons.ts`), and
  the computer's icon replaces it when it arrives, without moving the row. The app's icon stays when Windows gives none (user, 2026-12-30).
- The View button offers Explorer's views: details, list, tiles and the icon sizes. Details is the default **(our call)**.
- Light and dark follow the app's theme **(our call)**.
- The tree pane can be resized and hidden **(our call)**.
- The address bar turns into a text field for typing or pasting a path, as in Explorer. The search bar is separate, in the toolbar.

## Behaviour

Moving around works as in the catalog: opening, path, keyboard, going back to where you were. What the catalog does not have
(selecting several, file operations, clipboard, sorting) works as in Windows 11 Explorer: check it there, do not invent.

- **Opening:** one click (user, 2026-12-30), or Enter. A supported file opens in the app through the same path as the personal area page
  (`UserSpacePage.vue`). Middle click and Ctrl+Enter open a new tab **(our call)**.
- **Selection:** as in Explorer's own "Single-click to open an item" mode: resting the pointer on an item selects it; Ctrl+click and
  Shift+click select several without opening; also Ctrl+A, arrows, drag rectangle. A right-click selects and opens the menu.
- **Keys:** F2, Delete, Shift+Delete, Ctrl+C/X/V/Z, Alt+Left/Right/Up, F5. Every new shortcut goes in `shortcutRegistry.ts`; browser
  keys win outside this page.
- **Clipboard and drag:** the real Windows file clipboard, so copy and paste work to and from Explorer. Drag inside the
  page moves or copies by Explorer's rules. Dragging out to other programs is a later stage **(our call)**.
- **File operations:** done by Windows (`IFileOperation`), with its own progress, conflict, elevation and recycle bin behaviour.
- **Search:** a search bar in the toolbar that runs the app's local file search and shows its results in place of the folder
  (user, 2026-12-30): the same search (`useLocalFileSearch.ts`) and results list (`LocalFileSearchResultsList.vue`) as the file search page,
  with the same scope as that page. Clearing it returns to the folder.
- **Refresh:** the open folder is watched; an outside change updates only the affected rows and keeps the selection.
- **Toolbar** (user, 2026-12-30): New, Cut, Copy, Paste, Rename, Share, Delete, Sort, View, Filter, "...", search and Preview in one row, the
  size of the app's other toolbars. The tree has sticky headers. A file type this app is the default program of shows the app's icon for the type.
- **Resume:** last path is saved for the tab, and app-wide for a new visit. If it is gone, the nearest existing parent opens, else
  This PC. An unavailable network drive must not hold up the page.

## What is shown

- Files: `LocalFileOpenRules.IsSupported`, the one existing list. An `.xml` is told apart by reading its content.
- Folders left out: hidden or system attribute; Windows, Program Files (both), ProgramData, AppData, Recovery and
  similar, resolved from the system's known folders and not by a name found anywhere on disk. A folder is never left out by
  guessing from its contents. Pictures, Music, Videos, Saved Games and the like are left out too, in the tree and in the lists: the page is
  for documents (user, 2026-12-30). Typing a left-out path in the address bar still opens it **(our call)**.
- **Files not shown:** the status line says how many other files the folder holds. Deleting or moving a folder takes them too, so
  before a delete the app warns that the folder holds files not shown here. The check walks the folder, stops at the first such file,
  and can be cancelled. This warning is our own addition: Explorer has none, because it hides nothing by type.

## The Windows context menu

- Built from the shell's `IContextMenu` (2 and 3) for the selected items, their folder, or empty space. We read the menu's items,
  icons, states and submenus, send them to the page, and run the chosen command through the same object.
- This is the full classic menu ("Show more options"). Commands that programs register only for the short Windows 11 menu may be
  missing; the first stage measures which.
- Items a program draws itself: use its text if it can be read, otherwise its verb name; an item with neither is logged and left out.
- Our own "Open" comes first and opens in the app. The Windows "Open" is kept, labelled as opening in the default program **(our call)**.
- "Rename" starts renaming in our list, since the shell expects the host view to do it.
- Submenus fill when opened. `ContextMenu.vue` allows one level today; it needs real nesting.
- The menu runs in the app process, not in the service: `WindowsServiceMode.cs` lists the related desktop operations
  (`openInDefaultApp`, `revealInFolder`) as ones the Windows service does not serve. In dev the service, run as a normal program, serves it.
- Shell extensions are other programs' code. They run on a dedicated STA thread with a time limit, never on the UI thread, so a slow
  one cannot freeze the app. A crash inside an extension could still take the process down; the first stage decides whether a separate helper
  process is needed, above all for Word panes.

## Parts

| Part | Work |
|---|---|
| Page | New `features/file-explorer/`, route `/file-explorer`, registered where `/user-space` is (`appPages.ts`, `tabStore.ts`, `navLocation.ts`, `documentIcons.ts`, `useNavSidePanel.ts`) |
| Views | The page's own, in Explorer's look, on the windowed list the catalog uses, `WindowedScroller` (user, 2026-12-30); tiles and icons through `WindowedCardGrid.vue`, which is built on it. The side tree is windowed too. The catalog's views are not changed |
| Behaviour | Share the catalog's keyboard and navigation from `useCatalogPageShell.ts`; it is tied to the catalog's four views today, so that part is split out |
| Listing | A listing of its own (`ExplorerFolderListing`), with size, date and the count of files not shown. It runs in the app, not the service: the installed service runs as Windows' system account, which does not have the user's mapped drives or access rights. `LocalFolderListing` is not changed |
| Shell operations | New host operations: menu, run command, file operations, clipboard, drives and quick access, watch |
| Entry points | `useAppNavigation.ts`: the open file label (rail, home card, Ctrl+O) and the home folder tiles, which open at their folder |

**Listing cost:** Windows returns a folder's names in no useful order, so sorting needs one read of that single folder's names. This
is a full read of one level, not a windowed one. Only the rows on screen are drawn and get icons; subfolders are read when opened.

**Old code:** the general open-file dialog path (`pickLocalFile` and its host side) is deleted once nothing uses it. The
path-returning pickers stay.

**All windows:** follow the "every window alike" rules in `KitveiHakodesh/CLAUDE.md` (host window, teleport target, overlays).
Text in both locales.

## Stages

1. **Prove the menu:** the real menu for a file, several files, a folder and empty space, in the desktop app and a Word pane, with 7-Zip,
   Open with and Send to. Settles the helper process question. If this fails, stop and tell the user.
2. Page, listing, tree, address bar, resume, opening files.
3. Multi-select, file operations, clipboard, undo, the delete warning.
4. Context menu and toolbar in full.
5. Search, folder watching, side panel layout.
6. Switch the entry points and delete the old dialog path. Until then the dialog stays in use.

## How we know it is right

- The menu's items match the classic Explorer menu for the same selection, item by item.
- Copy, cut, paste, rename, delete and undo checked both ways with Explorer, on test folders only.
- A folder of 10,000 files opens and scrolls on `WindowedScroller` without holding up input; measured, not assumed. The number of rows
  drawn is the same as for 100 files, and each icon is read from Windows once.
- The page is compared side by side with Windows 11 Explorer, light and dark.
- Catalog and personal area behave as before.

## Not verified yet

- How shell extensions behave inside the Word process.
- Which programs' commands exist only in the short Windows 11 menu.
