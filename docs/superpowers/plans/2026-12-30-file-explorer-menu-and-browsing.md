# File Explorer Page, Plan 1: Prove the Menu, Then Browse

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove that the real Windows context menu can be read and run from the app, then build a File Explorer page that browses folders and opens files.

**Architecture:** Shell and disk work is C# in Core source files that are also linked into the net48 app host, as `LocalFileOpenRules.cs` is. The page calls it through `desktopOp` (the app when hosted, the service in dev). The page is a new Vue feature with its own Windows 11 look on `WindowedScroller`.

**Tech Stack:** C# (net48 host, net10 service), Windows shell COM, Vue 3, Pinia, vue-windowed-scroller, vitest.

**Spec:** `docs/superpowers/specs/2026-12-30-file-explorer-page-design.md`

**Scope:** stages 1 and 2 of the spec. Plan 2 (selection, file operations, full menu and toolbar, search, folder watching, side panel polish, switching the open file button, deleting the old dialog path) is written after Task 2, because its process design depends on that result. Until then the page is reachable in dev only and the dialog stays.

Paths below are relative to `KitveiHakodesh/`. `Core` = `CSharpBackend/KitveiHakodesh.Core`, `Lib` = `CSharpBackend/KitveiHakodeshLib`, `Tests` = `CSharpBackend/KitveiHakodeshService.Tests`, `src` = `vue-frontend/src`.

## Global Constraints

- Looks like Windows 11 File Explorer, behaves like the catalog. One click opens.
- Only folders and files for which `LocalFileOpenRules.IsSupported` is true.
- Icons are the computer's own, cached in memory only; the app's own icon (`documentIcons.ts`) is the fallback.
- Lists are drawn by `WindowedScroller`. The side tree is windowed too.
- The tree is not shown in the side panel (`useIsInNavSidePanel()`).
- Nothing is written outside the app folder.
- Every window alike: `useHostWindow()`, never the global `window` / `document`; teleports go to `hostWindow.document.body`.
- Text in both locales (`src/i18n/locales/he`, `en`), file `fileExplorer.json`.
- Shell extension code never runs on the UI thread.
- C# shared with the host compiles for net48 and for the service's AOT build: follow the COM style of `Core/LocalFiles/NativeFolderPicker.cs`.
- Every new selftest prints a final `<name> selftest: PASS` line and is added to the list in `.github/scripts/run_service_selftests.py` (repo root).
- Selftests and type check run in GitHub Actions (`branch-check.yml`), dispatched at the end of a group of tasks.
- Commits end with `User-facing: none` in this plan; the page is not visible to users yet.

## Review Focus

- A mapped or network drive that does not answer: the page stays usable and shows an error for that folder only. (Task 3, Task 7)
- A folder without access rights: a message in place of the rows, and Back still works. (Task 3, Task 7)
- Quick clicks through folders: a late answer for an earlier folder never replaces the current one. (Task 5)
- The saved folder was deleted or its USB drive removed: the nearest existing parent opens, else This PC. (Task 5)
- Hebrew, very long and `&`-containing names, in lists and in menu labels: shown exactly. (Task 1, Task 3)

## Files

| File | Responsibility |
|---|---|
| `Core/LocalFiles/Explorer/ShellStaThread.cs` | One STA thread with a message pump; runs work with a time limit |
| `Core/LocalFiles/Explorer/ShellContextMenu.cs` | Reads and runs the Windows menu |
| `Core/LocalFiles/Explorer/ExplorerFolderListing.cs` | One folder's contents; which folders are left out |
| `Core/LocalFiles/Explorer/ExplorerPlaces.cs` | Drives and quick access |
| `Core/LocalFiles/Explorer/ShellFileIcons.cs` | Windows icons as PNG, by key |
| `Lib/LocalFiles/FileExplorerHandler.cs` | The host's operations over the above |
| `src/webview-host/fileExplorerApi.ts` | Typed calls to those operations |
| `src/features/file-explorer/useFileExplorer.ts` | Current folder, history, loading, resume |
| `src/features/file-explorer/useFileIcons.ts` | Icon cache and fallback |
| `src/features/file-explorer/useFolderTree.ts` | The side tree's visible rows |
| `src/features/file-explorer/FileExplorer*.vue` | Page, address bar, details list, tree |
| `src/composables/openLocalFileInTab.ts` | Opening a file, shared with the personal area page |

---

### Task 1: Read and run the Windows menu

**Files:**
- Create: `Core/LocalFiles/Explorer/ShellStaThread.cs`, `Core/LocalFiles/Explorer/ShellContextMenu.cs`
- Create: `Tests/ShellContextMenuCheck.cs`; modify `Tests/Program.cs` (`--shell-menu-selftest`)
- Modify: `Lib/KitveiHakodeshLib.csproj` (link both Core files)

**Interfaces (produces):**
```csharp
public sealed class ShellStaThread : IDisposable {
    public Task<T> Run<T>(Func<T> work, int timeoutMs);   // TimeoutException; the stuck thread is abandoned and replaced
}
public sealed class ShellMenuItem {
    public int Id; public string Label; public string Verb; public string IconPng;   // base64 or null
    public bool Separator, Disabled, Checked, IsDefault, HasSubmenu;
    public int SubmenuKey;   // for OpenSubmenu; 0 = none
}
public sealed class ShellContextMenu : IDisposable {
    // paths: items of one folder; empty = the folder's empty space
    public static ShellContextMenu Open(string folder, IReadOnlyList<string> paths, bool extended);
    public List<ShellMenuItem> Items { get; }
    public List<ShellMenuItem> OpenSubmenu(int submenuKey);   // sends WM_INITMENUPOPUP, then reads
    public void Invoke(int id, IntPtr ownerWindow);
}
```
All `ShellContextMenu` members are called on the one `ShellStaThread` that opened it.

- [ ] **Step 1: Write the failing selftest** in a new folder under the test output directory, never a user folder, holding `ספר & עוד.pdf`, `b.docx` and a subfolder:
```csharp
Check(file.Items.Any(i => i.Verb == "copy"), "file: copy");
Check(file.Items.Any(i => i.Verb == "delete"), "file: delete");
Check(file.Items.Any(i => i.Verb == "properties"), "file: properties");
Check(file.Items.Any(i => i.HasSubmenu), "file: a submenu exists");
Check(openedSubmenu.Count > 0, "send to: filled when opened");
Check(two.Items.Any(i => i.Verb == "copy"), "two files: copy");
Check(folder.Items.Any(i => i.Verb == "copy"), "folder: copy");
Check(empty.Items.Any(i => i.HasSubmenu), "empty space: a submenu exists");
Check(file.Items.All(i => i.Separator || !string.IsNullOrEmpty(i.Label)), "no blank labels");
// Invoke "copy" on the Hebrew file, then read CF_HDROP on the same thread:
Check(clipboardFiles.SequenceEqual(new[] { hebrewPath }), "copy puts the exact path on the clipboard");
Check(ThrowsTimeout(() => sta.Run(SleepForever, 300)), "a stuck extension times out");
Check(sta.Run(() => 1, 2000).Result == 1, "work goes on after a timeout");
```
- [ ] **Step 2: Implement both classes.** `IShellFolder.GetUIObjectOf` for items and `CreateViewObject` for empty space; `QueryContextMenu` with `CMF_NORMAL | CMF_CANRENAME`, plus `CMF_EXTENDEDVERBS` when `extended`; `HandleMenuMsg` through `IContextMenu3`, else `IContextMenu2`. In labels a single `&` is a mnemonic and is removed, `&&` becomes `&`. An owner-drawn item without text uses its verb; without either it is logged and left out.
- [ ] **Step 3: Run** `dotnet run --project CSharpBackend/KitveiHakodeshService.Tests -- --shell-menu-selftest`. Expected: every line `PASS`, exit code 0.
- [ ] **Step 4: Commit** `File explorer: read and run the Windows context menu`.

### Task 2: Decide where the menu runs (stop point)

**Files:**
- Create: `docs/superpowers/specs/2026-12-30-file-explorer-menu-findings.md`
- Temporary, not committed: a host operation `shellMenuProbe` in `Lib/AppViewerMessageHandlers.cs` that logs a file's menu

**Interfaces (produces):** the written decision, "in the app process" or "in a helper process", for the desktop app and for Word separately.

- [ ] **Step 1:** In GitHub Actions, where the runner has 7-Zip, print the menus from Task 1 into the log, with the milliseconds each took.
- [ ] **Step 2:** On the user's computer, with their OK, run the probe in the desktop app and in a Word pane, for a PDF, a Word file, a folder and empty space. Compare item by item with Explorer's "Show more options".
- [ ] **Step 3:** Write the findings: items missing and why, commands that exist only in the short Windows 11 menu, times, and crashes or hangs.
- [ ] **Step 4:** Decide by this rule: any crash or hang that reaches the app means a helper process; if none, the app process. Word uses a helper process if one extension loads badly there.
- [ ] **Step 5:** Remove the probe, commit the findings, **report to the user and wait** before Plan 2. Tasks 3 to 8 do not depend on the answer.

**Order (user, 2026-12-30):** the back end first (Tasks 1, 3, 4), then the page (5 to 8) while the user watches in dev, then this task.

**Known from Task 1:** "Send to" and "Include in library" go on filling after they open (first read: one line, "Retrieving..."); Plan 2 reads an open submenu again until it settles.

### Task 3: List folders, drives and quick access

**Files:**
- Create: `Core/LocalFiles/Explorer/ExplorerFolderListing.cs`, `Core/LocalFiles/Explorer/ExplorerPlaces.cs`, `Tests/ExplorerListingCheck.cs`
- Modify: `Tests/Program.cs` (`--explorer-listing-selftest`), `Lib/KitveiHakodeshLib.csproj`

**Interfaces (produces):**
```csharp
public sealed class ExplorerEntry { public string Name; public bool IsFolder; public long Size; public long ModifiedMs; public string TypeName; }
public sealed class ExplorerListing { public List<ExplorerEntry> Entries; public int OtherFiles; public string Error; }  // "notFound" | "noAccess" | "unavailable" | null
public static class ExplorerFolderListing {
    public static ExplorerListing List(string folder);
    public static bool IsLeftOut(string fullPath);
    public static string NearestExisting(string path);   // "" = This PC
}
public sealed class ExplorerPlace { public string Path; public string Name; public string Kind; }  // "quick" | "drive"
public static class ExplorerPlaces { public static List<ExplorerPlace> List(); }
```

- [ ] **Step 1: Write the failing selftest:**
```csharp
Check(names.SequenceEqual(new[] { "folder2", "folder10", "a.pdf", "ספר & עוד.docx" }), "folders first, natural order, exact names");
Check(listing.OtherFiles == 2, "two unsupported files are counted, not listed");
Check(!names.Contains("hidden.pdf"), "hidden file left out");
Check(ExplorerFolderListing.IsLeftOut(windowsDir), "Windows folder");
Check(ExplorerFolderListing.IsLeftOut(programFiles), "Program Files");
Check(ExplorerFolderListing.IsLeftOut(appData), "AppData");
Check(!ExplorerFolderListing.IsLeftOut(Path.Combine(testDir, "Windows")), "a user's folder named Windows is shown");
Check(ExplorerFolderListing.List(missing).Error == "notFound", "missing folder");
Check(ExplorerFolderListing.NearestExisting(Path.Combine(testDir, "x", "y")) == testDir, "nearest parent");
Check(ExplorerFolderListing.NearestExisting(unusedDriveLetter + @":\x") == "", "no drive: This PC");
Check(ExplorerPlaces.List().Any(p => p.Kind == "drive"), "drives");
```
- [ ] **Step 2: Implement.** Sort with `StrCmpLogicalW`, as Explorer does. `TypeName` from `SHGetFileInfo` (`SHGFI_TYPENAME | SHGFI_USEFILEATTRIBUTES`), once per extension. Left-out folders come from `Environment.GetFolderPath` and the system drive, compared by full path. Quick access comes from the shell's own Quick access folder; if it cannot be read, use Desktop, Documents and Downloads. A drive that is not ready is still listed, by its letter.
- [ ] **Step 3: Run** with `-- --explorer-listing-selftest`. Expected: all `PASS`.
- [ ] **Step 4: Commit** `File explorer: list folders, drives and quick access`.

### Task 4: Windows icons, and the operations for the page

**Files:**
- Create: `Core/LocalFiles/Explorer/ShellFileIcons.cs`, `Lib/LocalFiles/FileExplorerHandler.cs`, `src/webview-host/fileExplorerApi.ts`, `Tests/ShellFileIconsCheck.cs`
- Modify: `Lib/AppViewerMessageHandlers.cs`, `Lib/KitveiHakodeshLib.csproj`, `Tests/Program.cs` (`--shell-icons-selftest`)
- Modify (dev): `CSharpBackend/KitveiHakodeshService/Ipc/Dispatcher.cs`, `Ipc/Rpc.cs`, `Hosting/WindowsServiceMode.cs` (add the operations to `DesktopOnlyOps`)

**Interfaces (produces):**
```csharp
public static class ShellFileIcons {
    public static string KeyOf(string path, bool isFolder);      // "ext:.pdf", "folder", or "own:<shell icon index>" for a drive or a folder with its own icon
    public static byte[] Png(string path, bool isFolder, int pixels);   // null when Windows gives none
}
```
```ts
export interface ExplorerEntry { name: string; isFolder: boolean; size: number; modifiedMs: number; typeName: string }
export interface ExplorerListing { entries: ExplorerEntry[]; otherFiles: number; error?: 'notFound' | 'noAccess' | 'unavailable' }
export interface ExplorerPlace { path: string; name: string; kind: 'quick' | 'drive' }
export function explorerList(path: string): Promise<ExplorerListing>
export function explorerPlaces(): Promise<ExplorerPlace[]>
export function explorerNearest(path: string): Promise<string>
export function explorerIcon(path: string, isFolder: boolean, pixels: number): Promise<{ key: string; png: string | null }>
```
Operation names equal the function names.

- [ ] **Step 1: Write the failing selftest:** `Png` of a `.pdf` at 16 and 48 starts with the PNG signature and has that width; two `.pdf` files give the same key; a drive's key starts with `own:`; a missing path gives a result or null and does not throw.
- [ ] **Step 2: Implement.** Icons through `IShellItemImageFactory` with `SIIGBF_ICONONLY`, on a `ShellStaThread` with a 3,000 ms limit. Listing runs on a worker thread with a 10,000 ms limit and answers `unavailable` when it passes; the reply is posted back to the UI thread, as the other handlers do.
- [ ] **Step 3: Run** with `-- --shell-icons-selftest`. Expected: all `PASS`.
- [ ] **Step 4: Commit** `File explorer: Windows icons and the page's operations`.

### Task 5: Folder state, history and resume

**Files:**
- Create: `src/features/file-explorer/useFileExplorer.ts`, `src/features/file-explorer/useFileExplorer.test.ts`
- Modify: `src/stores/settingsStore.ts` (`fileExplorerLastPath`, string, default `''`, saved like `booksView`), `src/stores/tabStore.ts` (`explorerPath?: string` on the tab, listed where `userSpaceBrowsePath` is)

**Interfaces (produces):** paths are absolute; `''` is This PC.
```ts
export function useFileExplorer(o: { savedPath: string; onPath: (path: string) => void }): {
  path: Ref<string>; entries: ShallowRef<ExplorerEntry[]>; otherFiles: Ref<number>
  loading: Ref<boolean>; error: Ref<string | null>
  crumbs: ComputedRef<{ name: string; path: string }[]>
  canBack: ComputedRef<boolean>; canForward: ComputedRef<boolean>; canUp: ComputedRef<boolean>
  start(): Promise<void>; open(path: string): Promise<void>
  back(): Promise<void>; forward(): Promise<void>; up(): Promise<void>; refresh(): Promise<void>
}
```

- [ ] **Step 1: Write the failing tests** with `fileExplorerApi` mocked:
```ts
it('a late answer for an earlier folder is dropped')      // open A (slow), open B: entries are B's, path is B
it('opens at the saved path')                             // start(): path === 'D:\\Books'
it('a deleted saved path opens the nearest parent')       // explorerNearest -> 'D:\\': path === 'D:\\'
it('no drive: This PC')                                   // explorerNearest -> '': path === '', entries are the drives
it('back, forward and up')                                // A, B, back -> A, forward -> B, up -> its parent; up from 'D:\\' -> ''
it('opening a folder after back drops the forward steps') // canForward === false
it('an unreadable folder shows its error and back works') // error === 'noAccess', back() clears it
it('tells the page each path it lands on')                // onPath calls, in order
it('crumbs of a network path')                            // '\\\\srv\\share\\a' -> '\\\\srv\\share', 'a'
```
- [ ] **Step 2: Run** `npx vitest run --config vitest.config.ts src/features/file-explorer` in `vue-frontend`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** with a request counter for late answers.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `File explorer: folder state, history and resume`.

### Task 6: Icon cache with the app's icon as fallback

**Files:**
- Create: `src/features/file-explorer/useFileIcons.ts`, `src/features/file-explorer/useFileIcons.test.ts`

**Interfaces (produces):**
```ts
export type RowIcon = { kind: 'windows'; url: string } | { kind: 'app'; icon: DocumentIcon }
/** Answers at once; reactive: turns to 'windows' when the icon arrives. */
export function iconFor(path: string, isFolder: boolean, pixels: number): RowIcon
export function clearFileIcons(): void
```

- [ ] **Step 1: Write the failing tests:** the first answer is `app`, then `windows` once the call resolves; 1,000 `.pdf` paths make one `explorerIcon` call; `png: null` or a rejected call leaves `app` and is not asked again; two pixel sizes make two calls; `clearFileIcons()` asks again.
- [ ] **Step 2: Run** the same vitest command. Expected: FAIL.
- [ ] **Step 3: Implement.** Files are asked once per extension and pixel size, folders once per path and size (deduplicated by the returned key), at `pixels * hostWindow.devicePixelRatio`. The fallback for a file is `documentIcon(iconKeyForFileName(name))`.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `File explorer: the computer's icons, cached`.

### Task 7: The page: address bar and details list

**Files:**
- Create: `FileExplorerPage.vue`, `FileExplorerAddressBar.vue`, `FileExplorerDetails.vue`, `README.md` and `FileExplorerPage.test.ts` in `src/features/file-explorer/`; `src/composables/openLocalFileInTab.ts`; `src/i18n/locales/{he,en}/fileExplorer.json`
- Modify: `src/features/user-space/UserSpacePage.vue` (its `onSelectFile` moves to `openLocalFileInTab`)
- Modify, wherever `'/user-space'` is registered: `src/layout/appPages.ts`, `src/stores/tabStore.ts`, `src/stores/navLocation.ts`, `src/utils/documentIcons.ts`, `src/layout/useNavSidePanel.ts`
- Modify: `src/layout/appNavItems.ts`, `src/composables/useAppNavigation.ts` (a dev-only item, as notebooks has, labelled `סייר קבצים`, route `/file-explorer`)

**Interfaces:**
- Consumes: `useFileExplorer`, `iconFor`, `useInputListNavigation`.
- Produces: `openLocalFileInTab(pane, file: { path: string; name: string; title?: string }, openInNewTab: boolean): Promise<void>`; `FileExplorerDetails` with props `entries`, `folder` and emits `open: [ExplorerEntry, boolean]`.

- [ ] **Step 1: Write the failing page tests:** one click on a folder opens it; one click on a file calls `openLocalFileInTab`; Ctrl+click and middle click pass `true`; with 10,000 entries fewer than 200 rows are in the DOM; an error shows its message in place of the rows; `otherFiles: 3` shows in the status line; the path is saved to the tab and to `fileExplorerLastPath`.
  Ctrl+click changes to selecting in Plan 2, as the spec says; the test changes with it.
- [ ] **Step 2: Move `onSelectFile`** into `openLocalFileInTab` with no change in behaviour, and run the user-space tests. Expected: PASS.
- [ ] **Step 3: Build the page.** Top row: back, forward, up, refresh, address. The address shows crumbs, and becomes a text field on a click on its empty part; Enter opens the typed path, Escape returns. Columns: name, date modified, type, size; a click on a header sorts, folders stay first. Rows on `WindowedScroller`, its key the path, so a new folder starts at the top. Focus and arrow keys as in the catalog (`useInputListNavigation` with `scrollIntoView` through `revealIndex`). Measure colours, heights and spacing from the real Windows 11 Explorer, light and dark, and record the values in the README.
- [ ] **Step 4: Run** the vitest command. Expected: PASS.
- [ ] **Step 5: Commit** `File explorer: page with address bar and details list`.

### Task 8: The folder tree at the side

**Files:**
- Create: `src/features/file-explorer/useFolderTree.ts`, `useFolderTree.test.ts`, `FileExplorerTree.vue`
- Modify: `FileExplorerPage.vue`, `src/stores/settingsStore.ts` (`fileExplorerTreeWidth`, number, default 220; `fileExplorerTreeOpen`, boolean, default true)

**Interfaces (produces):**
```ts
export interface TreeRow { path: string; name: string; depth: number; expanded: boolean; kind: 'quick' | 'pc' | 'folder'; loading: boolean }
export function useFolderTree(current: Ref<string>): { rows: ShallowRef<TreeRow[]>; toggle(path: string): Promise<void> }
```

- [ ] **Step 1: Write the failing tests:** a folder's children are asked for only when it unfolds; folding hides all of its descendants; opening `D:\Books\Gemara` in the page unfolds the tree to it, asking only for the folders on the way; a folder that fails to load stays folded and the other rows are unchanged; the tree is not drawn when `useIsInNavSidePanel()` is true.
- [ ] **Step 2: Run** the vitest command. Expected: FAIL.
- [ ] **Step 3: Implement** as one flat row list on `WindowedScroller`. The arrow unfolds; the name opens the folder in the page. The border can be dragged between 140 and 480 px.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `File explorer: folder tree`.

### Task 9: Check the whole

- [ ] **Step 1:** Push (with the user's OK), dispatch `branch-check.yml`, read the result. Expected: build, selftests, type check and vitest green.
- [ ] **Step 2:** Measure in dev on a generated folder of 10,000 files: time to the first rows, number of rows in the DOM against a folder of 100, and number of icon calls. Record the numbers in the README. Expected: the same row count for both, one icon call per file type.
- [ ] **Step 3:** The user looks at the page beside the real Explorer. Fix what differs.
- [ ] **Step 4:** Write Plan 2 from the spec and the Task 2 findings.
