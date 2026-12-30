# HebrewBooks Feature

Browse and download Hebrew books from the HebrewBooks.org catalog with support for local offline collections and download caching.

## Files

- `HebrewBooksPage.vue` — main catalog page with virtual scroller search
- `HebrewBooksListItem.vue` — individual book list row
- `useHebrewBooks.ts` — catalog search, book opening, and download triggers
- `hebrewBooksCatalog.ts` — catalog search engine and URL generation

## How Books Open

### Click event chain

`HebrewBooksListItem` emits `book-clicked` → `HebrewBooksPage.onBookClicked` → `useHebrewBooks.openBook(book)`.

`openBook` (in `useHebrewBooks.ts`) runs four steps in sequence:

1. `trackAccess(book)` — records the book in `hebrewBooksHistoryStore` (IDB LRU)
2. Gets the current tab ID from `paneNavigation.activeTabId`
3. `localFileStore.startHbDownload(book.title, tabId)` — sets download-in-progress state on the store, which shows a `/pdf-view` placeholder with a downloading spinner
4. `triggerHbDownload(bookId, title, tabId, localFolder, onLine)` (`webview-host/bridge.ts`) — runs `fetchHbPdfUrl`, which calls the service and then emits `hbPdfReady` (or `hbPdfCancelled`) back to the store

The `hbPdfReady` push event is handled in `localFileStore`, which navigates to `/pdf-view` with the cached file URL and the tab ID.

The download URL is built by `getHbPdfUrl(book.id)` in `hebrewBooksCatalog.ts`: `https://download.hebrewbooks.org/downloadhandler.ashx?req={bookId}`.

The dedicated download button (`download-clicked`) calls `triggerHbSaveAs` instead — shows a native SaveFileDialog and does not open the PDF viewer.

### Service resolution (after the bridge call)

`fetchHbPdfUrl` sends `triggerHbDownload` to the **service** (`KitveiHakodeshService/Ipc/Dispatcher.cs` -> `HebrewBooksService` -> Core's `HebrewBooksDownloader`). The lookup order is:
   - **The user's folder** — `{localFolder}/{bookId}.pdf`. The folder is the one the page sends, else the one saved in the shared registry value (`HebrewBooksLocalFolder.Resolve`). If the book is there, nothing is downloaded.
   - **The app cache** — `{bookId}.pdf` in `hb-cache` under `AppFileLocator.DataRoot`, beside the service exe (portable, never `%LOCALAPPDATA%`). It keeps the 10 most recent downloaded PDFs (LRU); the user's own folder is never evicted from.
   - **A download** — only when the first two miss and downloads are allowed. The service downloads over `HttpClient` (never through the browser), streamed to a `.part` file that is moved into place only when complete: the official handler first, then the mirrors from `hb-mirror.json`. The file lands in the user's folder when one is set and writable, otherwise in the cache. A reply that is not a PDF (the site answers HTML with a 200 for an unknown book) counts as not found.

Offline (`isOnline: false`), only the first two can answer; otherwise the reply is `NoInternet`. `restoreHbPdf` (a tab restored after a restart) also never downloads: a miss makes the page run `triggerHbDownload` again.

The reply carries a capability handle and the file path. `servedPdfUrl` turns it into the address the viewer loads: `/khs-file/<handle>` in dev, or, in the desktop app, the host action `openLocalFile`, which registers the file with `OpenedFileServer` (`LocalFileHandler.cs`) and returns `http://kitvei-localfile-open/<token>/<name>` — the same path a PDF opened from disk takes. The viewer then reads it with Range requests only.

All book files — both in the user's local folder and in the app cache — are named `{bookId}.pdf` with no title in the filename. This is consistent between the local folder hit path, the cache hit path, and fresh downloads.

## Save As Flow

`downloadBook()` triggers a different flow: the user gets a native Save As dialog, and the browser handles the download without any redirect. The downloaded file goes wherever the user chooses, not to the app cache.

## LocalFileStore Integration

`localFileStore` manages the `/pdf-view` tab state during download:

- `startHbDownload()` — shows the placeholder spinner (loadingType: 'downloading')
- `finishHbDownload()` — pushed by C# `hbPdfReady` event; sets the final URL and clears the spinner
- `cancelHbDownload()` — pushed by C# `hbPdfCancelled` event; the tab stays on its PDF page, which shows the failure reason in a popup (Try again / Close back to the HebrewBooks page); a user cancel leaves the tab alone. The page has no time limit of its own: the service gives up a source that is silent for 60 s (`HebrewBooksDownloader`) and tries the next; only when all fail does it answer `stalled`, shown the same way
- `restoreTab()` — on app init, restores cached/local books from persisted tab state

## Settings Integration

- `settingsStore.hebrewBooksLocalFolder` — user-configured folder path for offline PDF collection. If set, the local folder is checked first before any download attempt.
