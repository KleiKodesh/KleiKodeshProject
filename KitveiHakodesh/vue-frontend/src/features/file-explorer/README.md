# file-explorer

Windows' File Explorer inside the app: Explorer's look, the catalog's ways (one click opens, the page returns to the last folder).
Design: `docs/superpowers/specs/2026-12-30-file-explorer-page-design.md` (repo root). In dev only until it replaces the open-file dialog.

**FileExplorerPage.vue** - the page: address row, side tree (not in the rail's side panel), details, status line. The page holds the keyboard focus and hands the keys to the list.

**useFileExplorer.ts** - the folder, what is in it, back / forward / up, and the start at the saved folder or its nearest parent. A late answer for a folder already left is dropped. The last folder is kept on the tab (`explorerPath`) and for new visits (`settingsStore.fileExplorerLastPath`).

**explorerPaths.ts** - Windows paths: steps, the folder above, a typed path. `''` is This PC.

**FileExplorerDetails.vue** - name, date, type and size on `WindowedScroller`; sorting. **FileExplorerAddressBar.vue** - the top row.

**FileExplorerTree.vue**, **useFolderTree.ts** - quick access and the drives as one flat list of rows on `WindowedScroller`; a folder is read when it unfolds.

**useFileIcons.ts**, **FileExplorerIcon.vue** - the computer's own icons, each asked once and kept in memory; the app's icon until it arrives, or when Windows gives none.

The data comes from `webview-host/fileExplorerApi.ts`: the app itself, not the installed service, which has neither the user's mapped drives nor their access rights (C#: Core `LocalFiles/Explorer/`, Lib `FileExplorerHandler`; in dev the service).
