# file-explorer

Windows' File Explorer inside the app: Explorer's look, the catalog's ways (one click opens, the page returns to the last folder).
Design: `docs/superpowers/specs/2026-12-30-file-explorer-page-design.md` (repo root). In dev only until it replaces the open-file dialog.

**FileExplorerPage.vue** - the page: address row, side tree (not in the rail's side panel), details, status line. The page holds the keyboard focus and hands the keys to the list.

**useFileExplorer.ts** - the folder, what is in it, back / forward / up, and the start at the saved folder or its nearest parent. A late answer for a folder already left is dropped. A change in the folder (Core `ExplorerFolderWatch`) comes as the names that changed and only those are put into the list (`apply`); the folder is read whole when they are not known. The last folder is kept on the tab (`explorerPath`) and for new visits (`settingsStore.fileExplorerLastPath`).

**explorerPaths.ts** - Windows paths: steps, the folder above, a typed path. `''` is This PC.

**FileExplorerItems.vue** - Explorer's views (details, list, tiles, icons), all on one `WindowedScroller` whose row is a line of items; renaming in place, dragging. **useExplorerItems.ts** - sorting, narrowing to file types, and the selection (by path, so it holds when the folder is read again). One click opens; Ctrl / Shift select; the pointer resting on an item selects it, but not over several chosen by hand (our choice).

**FileExplorerToolbar.vue** - the command bar with the file search; what does not fit goes into "...". **FileExplorerAddressBar.vue** - the top row. **FileExplorerPreview.vue** - the preview pane: a PDF's first page, or a document's pages (**FileExplorerDocument.vue**: FastDocView's Pages view, fitted to the pane's width, to look at only).

**useExplorerMenu.ts** - the right-click menu: the page's own lines at once, then the programs' lines from Windows' own menu (Core `ShellContextMenu`), which take from 0.2 s to seconds; they are added where nothing shown moves (`ContextMenu` `grows`). Over 200 chosen files the programs are not asked. Undo and redo: Core `ExplorerHistory`. **explorerDrag.ts** - what is dragged, shared by all explorer pages. Before a delete of a folder that holds files the page does not show, it asks (our addition). Not here yet: dragging to other programs.

**FileExplorerTree.vue**, **useFolderTree.ts** - the folders the reader opens files from most (`stores/frequentFoldersStore`, as the home page's tiles) and the drives as one flat list of rows on `WindowedScroller`; a folder is read when it unfolds.

**useFileIcons.ts**, **FileExplorerIcon.vue** - the computer's own icons, each asked once and kept in memory; the app's icon until it arrives, or when Windows gives none. **CopiedIcon.vue** - an app icon in a list's rows, parsed once and copied.

The data comes from `webview-host/fileExplorerApi.ts`: the app itself, not the installed service, which has neither the user's mapped drives nor their access rights (C#: Core `LocalFiles/Explorer/`, Lib `FileExplorerHandler`; in dev the service).
