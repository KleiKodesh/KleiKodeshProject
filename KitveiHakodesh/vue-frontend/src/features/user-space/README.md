# user-space

The user's own computer folders (Torat Emet, added by default when installed, and any folder they add). There is no separate page: the catalog page (`features/book-catalog/BookCatalogPage.vue`) lists them after its own top-level folders, with add / remove / reorder, and its search covers them.

**Only the roots are stored** (`stores/userSpaceStore.ts`, IDB `app-user-space`). Everything under a root is read when opened, one level at a time from the service (`listLocalFolder` → Core `LocalFolderListing`, openable files only).

**useUserSpace.ts** - the roots as catalog-shaped `CategoryNode`s (with `files`), lazy loading (`ensureLoaded` on open, `unload` on close). The catalog page hands them to `useBookCatalog` as `ExtraCatalogRoots`.

**useUserSpaceSearch.ts** - one `userSpaceSearch` call (Core UserSpaceSearch): the catalog index filtered to the given categories (the catalog page passes its top-level folders) and the file index filtered to the given folders, merged and ranked by the catalog search's own rules. The catalog page uses it while the user has computer folders, unless its pills narrow the search to the catalog alone (then the catalog's own search runs).

**UserSpaceSearchPage.vue** - full-text search over the computer folders (in development, dev builds only, route `/user-space-search`).

Computer roots are limited to folders file search covers (`checkUserSpaceFolder`): local NTFS drives, not excluded, not a skipped system folder.
