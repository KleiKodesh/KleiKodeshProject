import type { BookRow, CategoryRow } from '@/webview-host/queries.types'

// Row shapes come FROM the data layer; this file only adds the tree view model below. The
// catalog itself is never held whole: folders load one at a time from Core (useBookCatalog).
// Consumers import the rows from queries.types directly — no re-export here, so there
// is exactly one path to each type.

/** A file on disk under a user-space computer folder. The catalog itself never has these. */
export interface LocalFileItem {
  /** Absolute path - also the item's identity. */
  path: string
  /** File name with its extension. */
  name: string
  /** Hebrew name to show instead of the file name (Torat Emet books); absent = the file name. */
  title?: string
  /** The folder line with Hebrew folder names (Torat Emet books), in search results; absent = the real folder. */
  folderTitle?: string
  /** Last modified, Unix ms; absent or 0 = unknown. */
  modifiedDate?: number
  /** Why a search does not find this file (no text in it), shown as a warning icon's hover; absent = searched. */
  warning?: string
}

export interface CategoryNode extends CategoryRow {
  children: CategoryNode[]
  books: BookRow[]
  /** UserSpace only: a root whose drive is not connected - shown greyed with a "not connected" mark, removable, not opened. */
  offline?: boolean
  /** UserSpace only: the openable files of a computer folder, listed after its subfolders. */
  files?: LocalFileItem[]
  /**
   * Ids of every book in this node's whole subtree, precomputed once at load.
   * The filter tree reads this for its checked/indeterminate/count state; without
   * it each node would re-flatten its subtree on every render, which is O(N·depth)
   * across the tree and froze the UI when "expand all" mounted every node at once.
   */
  subtreeBookIds?: number[]
  /** Browsed catalog folders: books in the folder's whole subtree (from Core; the ids are not held). */
  bookCount?: number
  /** Browsed catalog folders: the folder has subfolders (from Core). */
  hasSubfolders?: boolean
}
