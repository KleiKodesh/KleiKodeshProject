/**
 * The id the HebrewBooks search page stores its folder search under (useFolderTextSearch, folderSearchCacheStore). Not the bare tab
 * id: the user-space search page stores its own under that, and one tab can show both pages - each must restore only its own search.
 */
export function hebrewBooksSearchOwner(tabId: string): string {
  return `hb:${tabId}`
}
