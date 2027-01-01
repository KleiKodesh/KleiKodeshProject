# file-picker

The app's own open-file dialog, in place of Windows' (in dev only until the user says otherwise; releases keep the Windows dialog).

**FilePicker.vue** only puts the parts together and says where the focus goes. New code goes into the part whose job it is, or into a new one.

| Job | File |
|---|---|
| what the list shows, and what is chosen in it | `usePickerItems.ts` |
| opening: clicks, the address, a typed name | `useFileOpening.ts` |
| commands: cut, paste, delete, undo, rename, new folder, drop | `useFileCommands.ts` |
| what the menus hold | `useFileMenus.ts` |
| the keys | `usePickerKeys.ts` |
| the file name and the names offered | `useFileNameField.ts`, drawn by `FilePickerNameField.vue` |
| the dialog's own window, as the widgets' | `FilePickerWindow.vue` |
| the tree's width | `useTreeWidth.ts` |
| dialog to page and back | `usePlaceSwitch.ts` |
| rows of the window, which only draw | `FilePickerCommandLine.vue`, `FilePickerBottomBar.vue`, `FilePickerSearchField.vue`, `FilePickerSearchScope.vue` |
| the frame of every field | `FilePickerField.vue` |

**useFilePicker.ts** - the folder, what is in it, back / forward / up, and the start at the saved folder or its nearest parent. A late answer for a folder already left is dropped. A change in the folder (Core `ExplorerFolderWatch`) comes as the names that changed and only those are put into the list (`apply`); the folder is read whole when they are not known. The last folder is kept for the next time (`settingsStore.filePickerLastPath`).

**explorerPaths.ts** - Windows paths: steps, the folder above, a typed path. `''` is This PC.

**FilePickerItems.vue** - Windows' eight views, all on one `WindowedScroller` whose row is a line of items; renaming in place, dragging. **useExplorerItems.ts** - sorting, and what is selected (by path, so it holds when the folder is read again). **useFoundItems.ts** - the search's results in the same views: size and type are read only for the rows drawn. **useCutItems.ts** - the cut files, shown dim: the clipboard itself is asked.

**FilePicker.vue**, **openFilePicker.ts** - Windows' rows and bottom bar over the list and the tree, with Organize's commands on a right-click too. It opens in the search field, in a window of its own (**FilePickerWindow.vue** on `DetachedWindow`, as the widgets: title bar, edges, size and place are that window's), and the app stays in use beside it; asked for again, it comes to the front. The last button of its command line (the pop-in / pop-out icon of Word's panes) turns it into a page and back (**FilePickerPage.vue**, **openFilePage.ts**: in the side panel while that is on screen, without the tree and the preview and with the path in the search field, as the catalog's bar: **FilePickerPanelBar.vue**, and with quick access under the drives of This PC; else in a tab; no bottom bar there, and one click opens a file, as in the catalog; `settingsStore.filePickerAsPage`). One file at a time; a click chooses, a double click or Open opens; a folder opens at one click (Ctrl+click only chooses it); a name may be typed (without its extension too), or a path. `useAppNavigation` asks for it, AppShell of the window that asked opens it, one at a time (`askOpenFile`).

**FilePickerAddressBar.vue** - the top row. **FilePickerPreview.vue** - the preview pane: a PDF's first page, or a document's pages (**FilePickerDocument.vue**: FastDocView's Pages view, fitted to the pane's width, to look at only).

Undo and redo: Core `ExplorerHistory`. **explorerDrag.ts** - what is dragged onto a folder. Before a delete of a folder that holds files the dialog does not show, it asks (our addition). Not here: dragging to other programs.

**FilePickerTree.vue**, **useFolderTree.ts** - Desktop, Downloads and Documents, the folders the reader opens files from most (`stores/frequentFoldersStore`, as the home page's tiles) and the drives as one flat list of rows on `WindowedScroller`; a folder is read when it unfolds.

**useFileIcons.ts**, **FilePickerIcon.vue** - the computer's own icons, each asked once and kept in memory; the app's icon until it arrives, or when Windows gives none. **CopiedIcon.vue** - an app icon in a list's rows, parsed once and copied.

Folders with no file the app opens anywhere under them are left out, by the file-search index (service op `foldersWithoutFiles`, Core `LocalFileIndex.EmptyFolders.cs`, which says when it is sure enough); a folder shows without waiting for an index that is still opening, and drops them when it answers.

The data comes from `webview-host/filePickerApi.ts`: the app itself, not the installed service, which has neither the user's mapped drives nor their access rights (C#: Core `LocalFiles/Explorer/`, Lib `FilePickerHandler`; in dev the service).

**Quick access** (`QUICK_ACCESS`, the tree's first row) - a page as Windows 11's Home: the folders at hand (**useQuickFolders.ts**: Desktop, Downloads, Documents, the most used, the pinned) and the files opened last in the app (**useRecentFiles.ts**).

**Search** - the whole computer, or the open folder only (`settingsStore.filePickerSearchFolder`; the index reads that folder alone). A result can be renamed and deleted: the index learns of it moments later, so `useFoundItems` puts the row right itself.

**Keys** - **explorerKeys.ts**: those the app has a use for too are the explorer's while the focus is in it. The tree has its own (Tab to it). Place, size, columns and order are kept in `settingsStore`.

Small ones: **fileTypes.ts** - the kinds of files and how a size is written; **columnWidths.ts** - the details view's columns; **useFolderWatch.ts** - the open folder's changes; **useDriveWatch.ts** - drives that come and go (Core `ExplorerDriveWatch`, which also lets a drive go before "Safely remove"); **reportFailure.ts** - a command that failed.
