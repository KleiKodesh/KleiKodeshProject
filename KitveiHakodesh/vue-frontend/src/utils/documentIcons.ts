import type { Component } from 'vue'
import {
  IconDocumentPdf20Regular,
  IconDocumentText20Regular,
  IconDocumentGlobe20Regular,
  IconDocument20Regular,
  IconPuzzlePiece20Regular,
  IconPuzzlePiece20Filled,
  IconHome20Regular,
  IconLibrary20Filled,
  IconBookLetter20Filled,
  IconCalendarRtl20Filled,
  IconRuler20Filled,
  IconFolder20Filled,
  IconFolderSearch20Filled,
  IconFolderSearch24Filled,
  IconGlobe20Filled,
  IconGlobe24Filled,
  IconDocumentPdf24Regular,
  IconDocumentText24Regular,
  IconDocumentGlobe24Regular,
  IconDocument24Regular,
  IconPuzzlePiece24Regular,
  IconPuzzlePiece24Filled,
  IconHome24Regular,
  IconLibrary24Filled,
  IconBookLetter24Filled,
  IconCalendarRtl24Filled,
  IconRuler24Filled,
  IconFolder24Filled,
  IconDocumentSearch20Filled,
  IconDocumentSearch24Filled,
  IconFolderPerson20Filled,
  IconFolderPerson24Filled,
  IconNotebook20Filled,
  IconNotebook24Filled,
} from '@iconify-prerendered/vue-fluent'
import { IconSettings24 } from '@iconify-prerendered/vue-fluent-color'
import IconWordDocument20 from '@/components/IconWordDocument20.vue'
import IconWordDocument24 from '@/components/IconWordDocument24.vue'
import IconHebrewBooks from '@/components/IconHebrewBooks.vue'
import IconHebrewBooksSearch from '@/components/IconHebrewBooksSearch.vue'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import IconWorkspaces from '@/components/IconWorkspaces.vue'
import IconNotebookRtl20 from '@/components/IconNotebookRtl20.vue'
import IconNotebookRtl24 from '@/components/IconNotebookRtl24.vue'
import { uiLanguage } from '@/i18n'
import IconSearchSparkleCalm from '@/components/IconSearchSparkleCalm.vue'
import { EXTENSION_LIBRARY_ICONS } from '@/components/extensionLibraryIcons'
import { EXTENSION_LIBRARY_COLORS, extensionLibraryColorIndex, extensionLibrarySlot, isExtensionLibraryId } from '@/utils/extensionLibrary'

/**
 * The one document-icon mapping — favicon-style glyph + brand color per kind of
 * document. Every surface that labels a document uses it: the home tiles, the
 * address-bar dropdown (tab rows AND search results), and the native chrome tab
 * strip. There used to be four near-copies of this table that had already drifted
 * apart (the tab rows showed uncolored outline glyphs while the tiles showed
 * filled colored ones); keep it to this one.
 *
 * Sizes are explicit rather than scaled: Fluent ships each icon drawn for its own
 * size, so a 20px icon is not a shrunken 24px one. Ask for the size you need.
 */

/** Stable identifier per icon — also the cache key when rasterizing for the native strip. */
export type DocumentIconKey =
  | 'book'
  | ExtensionBookIconKey
  | 'pdf'
  | 'html'
  | 'txt'
  | 'word'
  | 'addin'
  | 'document'
  | 'library'
  | 'hbooks'
  | 'dict'
  | 'calendar'
  | 'ruler'
  | 'apps'
  | 'folder'
  | 'fileSearch'
  | 'userSpace'
  | 'userSpaceSearch'
  | 'notebooks'
  | 'hbooksSearch'
  | 'websites'
  | 'globe'
  | 'settings'
  | 'home'
  | 'search'

/** One icon key per extra-library badge colour (EXTENSION_LIBRARY_COLORS has 8). */
type ExtensionBookIconKey = `extensionBook${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`
// Fails to compile when the palette's length changes: update the key list above with it.
const EXTENSION_BOOK_KEY_COUNT: 8 = EXTENSION_LIBRARY_COLORS.length
void EXTENSION_BOOK_KEY_COUNT

export interface DocumentIcon {
  key: DocumentIconKey
  /** Empty string means "no explicit color" — inherit the surrounding text color. */
  color: string
  icon20: Component
  icon24: Component
}

const ICONS: Record<DocumentIconKey, DocumentIcon> = {
  // One filled book glyph, spine on the right, for every book.
  book:     { key: 'book',     color: '#B5451B', icon20: IconLibraryGradient,       icon24: IconLibraryGradient },
  // A book from an extra library (database added in Settings): the book with a database badge in
  // that library's colour, one key per colour (extensionBook1 = the first colour).
  ...(Object.fromEntries(EXTENSION_LIBRARY_ICONS.map((icon, i) => {
    const key = `extensionBook${i + 1}` as ExtensionBookIconKey
    return [key, { key, color: '#B5451B', icon20: icon, icon24: icon }]
  })) as Record<ExtensionBookIconKey, DocumentIcon>),
  pdf:      { key: 'pdf',      color: '#F2564F', icon20: IconDocumentPdf20Regular,   icon24: IconDocumentPdf24Regular },
  html:     { key: 'html',     color: '#0097fb', icon20: IconDocumentGlobe20Regular, icon24: IconDocumentGlobe24Regular },
  txt:      { key: 'txt',      color: '#9e9e9e', icon20: IconDocumentText20Regular,  icon24: IconDocumentText24Regular },
  // Lighter Office blue (the dark #2B579A vanished on dark backgrounds); Fluent's outline page with a W.
  word:     { key: 'word',     color: '#2F7DE1', icon20: IconWordDocument20,       icon24: IconWordDocument24 },
  addin:    { key: 'addin',    color: '#7b5ea7', icon20: IconPuzzlePiece20Regular,  icon24: IconPuzzlePiece24Regular },
  document: { key: 'document', color: '#3478f6', icon20: IconDocument20Regular,      icon24: IconDocument24Regular },
  // Destination routes. These mirror the home page's navigation cards
  // (useHomeNavCards) glyph-for-glyph and colour-for-colour, so a tab for one of them
  // is recognisably the same thing as its card.
  // Sidebar colours: Microsoft 365 / Outlook app colours, with two fixed anchors - library's
  // rust (first) and the classic folder gold (open file). Search: Outlook-blue glass with
  // gold sparkles; HebrewBooks PowerPoint orange; file search orange; user space Fluent
  // teal; document search To Do blue; websites deep violet, the end of the rail's warm - teal - raspberry - violet run.
  library:  { key: 'library',  color: '#B5451B', icon20: IconLibrary20Filled,       icon24: IconLibrary24Filled },
  hbooks:   { key: 'hbooks',   color: '#D35230', icon20: IconHebrewBooks,           icon24: IconHebrewBooks },
  dict:     { key: 'dict',     color: '#7b5ea7', icon20: IconBookLetter20Filled,    icon24: IconBookLetter24Filled },
  calendar: { key: 'calendar', color: '#2e7d32', icon20: IconCalendarRtl20Filled,   icon24: IconCalendarRtl24Filled },
  ruler:    { key: 'ruler',    color: '#8b6914', icon20: IconRuler20Filled,         icon24: IconRuler24Filled },
  // Workspaces (title bar): stacked layers.
  apps:     { key: 'apps',     color: '#6b7fc4', icon20: IconWorkspaces,            icon24: IconWorkspaces },
  folder:   { key: 'folder',   color: '#E3AC2A', icon20: IconFolder20Filled, icon24: IconFolder24Filled },
  userSpace: { key: 'userSpace', color: '#038387', icon20: IconFolderPerson20Filled, icon24: IconFolderPerson24Filled },
  userSpaceSearch: { key: 'userSpaceSearch', color: '#038387', icon20: IconDocumentSearch20Filled, icon24: IconDocumentSearch24Filled },
  // Raspberry: the notebooks. Mirrored in the Hebrew UI (rings on the left, as a Hebrew notebook opens).
  notebooks: uiLanguage === 'he'
    ? { key: 'notebooks', color: '#C2396B', icon20: IconNotebookRtl20, icon24: IconNotebookRtl24 }
    : { key: 'notebooks', color: '#C2396B', icon20: IconNotebook20Filled, icon24: IconNotebook24Filled },
  hbooksSearch: { key: 'hbooksSearch', color: '#D35230', icon20: IconHebrewBooksSearch, icon24: IconHebrewBooksSearch },
  search:   { key: 'search',   color: '',        icon20: IconSearchSparkleCalm, icon24: IconSearchSparkleCalm },
  fileSearch: { key: 'fileSearch', color: '#E07B24', icon20: IconFolderSearch20Filled, icon24: IconFolderSearch24Filled },
  // The Websites & add-ins page: the add-ins' puzzle piece, filled.
  websites: { key: 'websites', color: '#6F42C1', icon20: IconPuzzlePiece20Filled,   icon24: IconPuzzlePiece24Filled },
  // A website before its own favicon loads, or when it has none.
  globe:    { key: 'globe',    color: '#5B5FC7', icon20: IconGlobe20Filled,          icon24: IconGlobe24Filled },
  // Self-contained multi-colour icon: carries its own fills, takes no colour of its own.
  settings: { key: 'settings', color: '',        icon20: IconSettings24,            icon24: IconSettings24 },
  // Home has no tile of its own — it IS the tile grid — so it keeps a plain
  // theme-coloured glyph.
  home:     { key: 'home',     color: '',        icon20: IconHome20Regular,         icon24: IconHome24Regular },
}

export function documentIcon(key: DocumentIconKey): DocumentIcon {
  return ICONS[key]
}

/** Every icon, for callers that need to enumerate (e.g. rasterizing the whole set). */
/** Whether a string is one of the document icon keys. */
export function isDocumentIconKey(key: string): key is DocumentIconKey {
  return Object.prototype.hasOwnProperty.call(ICONS, key)
}

export function allDocumentIcons(): DocumentIcon[] {
  return Object.values(ICONS)
}

/** Route (+ addin flag) → icon key. Shared by tabs, recently-opened entries, and tiles. */
export function iconKeyForRoute(route: string, isOtzariaAddin = false): DocumentIconKey {
  if (route === '/html-view' && isOtzariaAddin) return 'addin'
  switch (route) {
    case '/book-view':
      return 'book'
    case '/pdf-view':
      return 'pdf'
    case '/html-view':
      return 'html'
    case '/fast-doc-view':
      return 'document'
    case '/':
      return 'home'
    case '/search':
      return 'search'
    // Destination routes, matched to their home-page tile.
    case '/books':
      return 'library'
    case '/hebrewbooks':
      return 'hbooks'
    case '/websites':
      return 'websites'
    case '/web-view':
      return 'globe'
    case '/file-search':
      return 'fileSearch'
    case '/user-space':
      return 'userSpace'
    case '/file-explorer':
      return 'folder'
    case '/user-space-search':
      return 'userSpaceSearch'
    case '/notebooks':
      return 'notebooks'
    case '/hebrewbooks-search':
      return 'hbooksSearch'
    case '/settings':
      return 'settings'
    default:
      return 'document'
  }
}

/**
 * A tab / recents entry's icon: a computer file shows its file type's icon (txt, Word, ...),
 * anything else its route's. One rule for home cards, history list and the tab strip.
 */
export function iconKeyForEntry(
  entry: { route: string; bookId?: number; isOtzariaAddin?: boolean; localFileName?: string; localFilePath?: string; localFileHbBookId?: string },
): DocumentIconKey {
  if (entry.route === '/book-view' && isExtensionLibraryId(entry.bookId)) {
    return `extensionBook${extensionLibraryColorIndex(extensionLibrarySlot(entry.bookId!)) + 1}` as ExtensionBookIconKey
  }
  // A scan downloaded from HebrewBooks is a PDF file, but it is a HebrewBooks book to the reader.
  if (entry.localFileHbBookId) return 'hbooks'
  // The name can be a display title without its extension (a scanned edition added from the
  // computer is named after the file, minus ".pdf"); then the path tells the type.
  const name = entry.localFileName
  // The path wins when it has an extension: a title like "פרק א. ב" has a dot that is no extension.
  const path = entry.localFilePath
  const fileName = path && /\.[^.\\/]+$/.test(path) ? path : name && /\.[^.\\/]+$/.test(name) ? name : path || name
  if (entry.route !== '/book-view' && fileName && !entry.isOtzariaAddin) return iconKeyForFileName(fileName)
  return iconKeyForRoute(entry.route, entry.isOtzariaAddin)
}

/** File name (+ addin flag) → icon key, for file-search results. */
export function iconKeyForFileName(fileName: string, isAddin = false): DocumentIconKey {
  if (isAddin) return 'addin'
  switch (fileName.toLowerCase().split('.').pop()) {
    case 'pdf':
      return 'pdf'
    case 'html':
    case 'htm':
    case 'mht':
    case 'mhtml':
      return 'html'
    case 'txt':
      return 'txt'
    // Every file Word opens: its own types, plus rtf and the OpenDocument text types.
    case 'rtf':
    case 'odt':
    case 'ott':
    case 'fodt':
    case 'doc':
    case 'docx':
    case 'docm':
    case 'dot':
    case 'dotx':
    case 'dotm':
    case 'xml': // Word XML (Flat OPC / Word 2003): FastDocView opens it like any Word file
      return 'word'
    default:
      return 'document'
  }
}
