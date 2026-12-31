import type { FastDocViewLook } from '@/features/fast-doc-view/fastDocViewDefaultView'
import type { DtSearchOptions } from '@/features/hebrewbooks/dtSearchQuery'
import type { AllWords } from '@/features/full-text-search/queryWordSyntax'
import { defineStore } from 'pinia'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
import { lsGet, lsHas, lsSet, lsDelete, lsKeys } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { useWorkspaceStore, workspaceDisplayKey } from './workspaceStore'
import { copyCleanFlagsOf } from '@/utils/copyCleanFlags'
import { readingColumnMaxWidth } from './bookFont'

/**
 * Disk names for the settings this store owns. Nothing else reads them.
 *
 * Every name is namespaced by area, so two features can never claim the same slot
 * in localStorage's one flat namespace. Keep that rule for anything added here:
 * `area.name`, never a bare word.
 */
const KEYS = {
  // Book text display
  SETTINGS_HEADER_FONT: 'text.headerFont',
  SETTINGS_TEXT_FONT: 'text.textFont',
  SETTINGS_TEAMIM_TEXT_FONT: 'text.teamimTextFont',
  // Word's pane keeps its own sizes (own defaults, never shared with the desktop app).
  SETTINGS_FONT_SIZE: isVstoEnvironment ? 'text.fontSize.word' : 'text.fontSize',
  SETTINGS_FONT_WEIGHT: 'text.fontWeight',
  SETTINGS_HEADER_FONT_WEIGHT: 'text.headerFontWeight',
  SETTINGS_LINE_PADDING: 'text.linePadding',
  SETTINGS_FIXED_LINE_HEIGHT: 'text.fixedLineHeight',
  SETTINGS_LINES_CONTENT_MAX_WIDTH: 'text.maxWidth',
  SETTINGS_LINES_LAYOUT: 'text.linesLayout',
  SETTINGS_PAGES_TEXT_LAYOUT: 'text.pagesTextLayout',
  SETTINGS_CLEAN_TEXT_OPTIONS: 'text.cleanText.options.v3', // v3: no global on/off - options alone decide (0 = off)
  SETTINGS_HIDDEN_WORD_LINK_MARKERS: 'text.hiddenWordLinkMarkers',

  // Commentary display
  SETTINGS_COMMENTARY_HEADER_FONT: 'commentary.headerFont',
  SETTINGS_COMMENTARY_TEXT_FONT: 'commentary.textFont',
  SETTINGS_COMMENTARY_FONT_SIZE: isVstoEnvironment ? 'commentary.fontSize.word' : 'commentary.fontSize',
  SETTINGS_COMMENTARY_FONT_WEIGHT: 'commentary.fontWeight',
  SETTINGS_COMMENTARY_HEADER_FONT_WEIGHT: 'commentary.headerFontWeight',
  SETTINGS_COMMENTARY_LINE_PADDING: 'commentary.linePadding',
  SETTINGS_DEFAULT_AUTO_SYNC_COMMENTARY: 'commentary.defaultAutoSync',

  // Word link tooltip
  SETTINGS_WORD_LINK_TOOLTIP_FONT_SIZE: 'wordLinkTooltip.fontSize',

  // Divine-name censoring
  SETTINGS_CENSOR_DIVINE: 'censor.divineNames',
  SETTINGS_CENSOR_ELOKIM: 'censor.elokimMode',
  SETTINGS_CENSOR_OTHER_NAMES: 'censor.otherNamesMode',

  // Copy flags
  SETTINGS_COPY_STRIP_NIKKUD: 'copy.stripNikkud',
  SETTINGS_COPY_STRIP_TEAMIM: 'copy.stripTeamim',
  SETTINGS_COPY_STRIP_MODERN_PUNCTUATION: 'copy.stripModernPunctuation',
  // FastDocView: the text column ignores the document's page width / margins (book view column width instead)
  SETTINGS_FAST_DOC_VIEW_IGNORE_MARGINS: 'fastDocView.ignoreMargins',
  SETTINGS_PDF_FLAT_PAGES: 'pdf.flatPages',
  SETTINGS_FAST_DOC_VIEW_FLAT_PAGES: 'fastDocView.flatPages',
  SETTINGS_FAST_DOC_VIEW_DEFAULT_LOOK: 'fastDocView.defaultLook',
  // the ribbon (was the formatting bar, off by default): a new key so an old saved "off" does not hide it
  SETTINGS_FAST_DOC_VIEW_FORMAT_BAR: 'fastDocView.ribbon',
  SETTINGS_FAST_DOC_VIEW_RIBBON_LAYOUT: 'fastDocView.ribbonLayout',
  SETTINGS_FAST_DOC_VIEW_AUTO_SAVE: 'fastDocView.autoSave',
  SETTINGS_BOOK_FLAT_PAGES: 'text.pagesFlat',
  SETTINGS_COPY_JOIN_LINES: 'copy.joinLines',
  SETTINGS_COPY_SOURCE_POSITION: 'copy.sourcePosition',
  SETTINGS_COPY_WITH_NOTES: 'copy.withNotes',
  SETTINGS_COPY_AS_SOURCE_WITH_QUOTATION: 'copy.asSourceWithQuotation',

  // Full-text search
  SETTINGS_SEARCH_CONTEXT_MARGIN: 'search.contextMargin',
  SETTINGS_SEARCH_SEMANTIC: 'search.semantic',
  SETTINGS_SEARCH_COMBINED: 'search.combined',
  SETTINGS_SEARCH_HEADERS_ONLY: 'search.headersOnly',
  SETTINGS_SEARCH_OPEN_IN_NEW_TAB: 'search.openInNewTab',
  SETTINGS_SEARCH_MAX_WORD_DISTANCE: 'search.maxWordDistance',
  SETTINGS_SEARCH_REQUIRE_ORDERED: 'search.requireOrdered',
  SETTINGS_SEARCH_EXPAND_KETIV: 'search.expandKetiv',
  SETTINGS_SEARCH_EXPAND_INFLECTIONS: 'search.expandInflections',
  SETTINGS_SEARCH_EXPAND_SYNONYMS: 'search.expandSynonyms',
  SETTINGS_SEARCH_WILDCARD_PREFIX: 'search.wildcardPrefix',
  SETTINGS_SEARCH_WILDCARD_SUFFIX: 'search.wildcardSuffix',
  SETTINGS_SEARCH_GRAMMAR_PREFIX: 'search.grammarPrefix',
  SETTINGS_SEARCH_GRAMMAR_SUFFIX: 'search.grammarSuffix',
  SETTINGS_SEARCH_FUZZY: 'search.fuzzy',
  SETTINGS_READER_SEARCH_OPTIONS: 'search.readerOptions',

  // App shell / chrome
  SETTINGS_APP_ZOOM: 'app.zoom',
  SETTINGS_TABS_ENABLED: 'app.tabsEnabled',
  SETTINGS_NEW_TAB_PAGE: 'app.newTabPage',
  SETTINGS_SHOW_CLOCK: 'app.showClock',
  SETTINGS_DATE_BAR_PINNED: 'app.dateBarPinned',
  SETTINGS_SETUP_DONE: 'app.setupDone',
  SETTINGS_ADDRESS_BAR_HINT_DONE: 'app.addressBarHintDone',
  SETTINGS_SCROLLBARS_HIDDEN: 'app.scrollbarsHidden',
  SETTINGS_NAV_SIDEBAR: 'app.navSidebar',
  SETTINGS_NAV_SIDE_PANEL_OPEN: 'app.navSidePanelOpen',
  SETTINGS_NAV_SIDE_PANEL_ROUTE: 'app.navSidePanelRoute',
  SETTINGS_NAV_SIDE_PANEL_WIDTH: 'app.navSidePanelWidth',
  SETTINGS_SHOW_RECENTLY_OPENED: 'app.showRecentlyOpened',
  SETTINGS_SHOW_FREQUENT_FOLDERS: 'app.showFrequentFolders',
  SETTINGS_SELECTION_TOOLBAR_ENABLED: 'app.selectionToolbarEnabled',
  SETTINGS_RESUME_LAST_READ: 'app.resumeLastRead',
  SETTINGS_EDITIONS_OPEN_MODE: 'bookView.editionsOpenMode',
  SETTINGS_RELATED_SPLIT_VIEW: 'bookView.relatedSplitView',
  SETTINGS_KEEP_SCREEN_ON_MODE: 'app.keepScreenOn.mode',
  SETTINGS_KEEP_SCREEN_ON_IDLE_MINUTES: 'app.keepScreenOn.idleMinutes',
  SETTINGS_KEEP_SCREEN_ON_LAST_MODE: 'app.keepScreenOn.lastMode',
  SETTINGS_KEEP_SCREEN_ON_FOR_AMOUNT: 'app.keepScreenOn.forAmount',
  SETTINGS_KEEP_SCREEN_ON_FOR_UNIT: 'app.keepScreenOn.forUnit',

  // Book-view chrome. These are reader preferences like any other, so they live here
  // and get wiped by reset() — bookViewStore owned them until the settings reset left
  // its refs holding stale values. The key strings are the ones it used, so an existing
  // preference carries over.
  SETTINGS_TOOLBAR: 'bookView.toolbarVisible',
  SETTINGS_TOOLBAR_POSITION: 'bookView.toolbarPosition',
  SETTINGS_PDF_TOOLBAR_POSITION: 'pdfReader.toolbarPosition',

  // Per-feature preferences
  SETTINGS_BOOKS_VIEW: 'books.view',
  SETTINGS_CATALOG_ROOT_ORDER: 'books.rootOrder',
  SETTINGS_USER_SPACE_VIEW: 'userSpace.view',
  SETTINGS_FILE_EXPLORER_LAST_PATH: 'fileExplorer.lastPath',
  SETTINGS_FILE_EXPLORER_TREE_WIDTH: 'fileExplorer.treeWidth',
  SETTINGS_FILE_EXPLORER_TREE_OPEN: 'fileExplorer.treeOpen',
  SETTINGS_FILE_EXPLORER_VIEW: 'fileExplorer.view',
  SETTINGS_FILE_EXPLORER_PREVIEW_OPEN: 'fileExplorer.previewOpen',
  SETTINGS_FILE_EXPLORER_AS_PAGE: 'fileExplorer.asPage',
  SETTINGS_FILE_EXPLORER_PLACE: 'fileExplorer.place',
  SETTINGS_FILE_EXPLORER_COLUMNS: 'fileExplorer.columns',
  SETTINGS_FILE_EXPLORER_SORT: 'fileExplorer.sort',
  SETTINGS_FILE_EXPLORER_SEARCH_FOLDER: 'fileExplorer.searchFolder',
  SETTINGS_HOME_VIEW: 'home.view',
  SETTINGS_WEBSITES_VIEW: 'websites.view',
  SETTINGS_PDF_FILTERS: 'pdf.pageFilters',
  SETTINGS_HTML_FILTERS: 'html.pageFilters',
  SETTINGS_PDF_PAPER_COLOR: 'pdf.paperColor',
  SETTINGS_BOOK_PAPER: 'bookView.paper',
  SETTINGS_PAGE_NUMBER_PLACE: 'pages.numberPlace',
  SETTINGS_PAGE_NUMBER_HEBREW: 'pages.numberHebrew',
  SETTINGS_PAGES_NUMBER_PLACE: 'pages.pagedNumberPlace',
  SETTINGS_DICTIONARY_ZOOM: 'dictionary.zoom',
  SETTINGS_DICTIONARY_SOURCE_FILTER: 'dictionary.sourceFilter',
  SETTINGS_MIDOT_DISCLAIMER: 'midot.disclaimerAccepted',
  SETTINGS_TERMS_ACCEPTED: 'app.termsAccepted',
  SETTINGS_HB_LOCAL_FOLDER: 'hebrewBooks.localFolder',
  SETTINGS_NOTEBOOKS_FOLDER: 'notebooks.folder',
  SETTINGS_HB_STORAGE_CHOSEN: 'hebrewBooks.storageChosen',
  SETTINGS_HB_FTS_ASKED: 'hebrewBooks.ftsAsked',
  SETTINGS_US_INDEX_LOCATION_ASKED: 'userSpace.indexLocationAsked',
  SETTINGS_HB_OCR_VARIANTS: 'hebrewBooks.ocrVariants',
  SETTINGS_HB_SEARCH_ENGINE: 'hebrewBooks.searchEngine',
  SETTINGS_HB_DT_EXE_PATH: 'hebrewBooks.dtExePath',
  SETTINGS_HB_DT_DATA_ROOT: 'hebrewBooks.dtDataRoot',
  SETTINGS_HB_DT_OPTIONS: 'hebrewBooks.dtOptions',
  SETTINGS_FILE_SEARCH_SORT_ORDER: 'fileSearch.sortOrder',
  SETTINGS_ERROR_REPORT_EMAIL: 'errorReport.senderEmail',
} as const
import { tabsEnabled } from '@/webview-host/tabMode'
import { getHbLocalFolderFromRegistry, setHbLocalFolderInRegistry, hasAppZoom, hasNativeChromeTabs, setPageZoom, isVstoEnvironment } from '@/webview-host/bridge'
import { wordLinkTargetsForOpenBook } from '@/features/book-view/lines/bookWordLinkTargets'
import { normalizeCopyFlags } from '@/features/book-view/copyFlagExclusivity'
import {
  DEFAULT_DIVINE_NAME_MODE,
  DEFAULT_ELOKIM_MODE,
  DEFAULT_OTHER_NAMES_SELECTED,
  normalizeDivineNameMode,
  normalizeElokimMode,
  normalizeOtherNamesSelected,
  type CensorOptions,
  type DivineNameMode,
  type ElokimMode,
  type OtherNameKey,
} from '@/utils/censorDivineNames'
import { logged } from '@/utils/errorLog'

/** The reading views' search options (useReaderSearchOptions). */
export interface ReaderSearchSettings {
  maxWordDistance: number
  requireOrdered: boolean
  /** The options on for every word. */
  allWords: Partial<AllWords>
}

/**
 * When the app holds the screen awake (no dimming, no sleep). Each value matches a
 * behaviour other readers use: 'reading' = Kindle / Moon+ Reader (only while a book or
 * document is open), 'fullscreen' = SumatraPDF / Adobe (only in full screen), 'always' =
 * the whole app while it is visible. The idle limit is a separate setting.
 */
export type KeepScreenOnMode = 'off' | 'always' | 'reading' | 'fullscreen'
export type KeepScreenOnUnit = 'minutes' | 'hours'
/** The file explorer page's views, Explorer's own. */
export type FileExplorerView = 'extraLarge' | 'large' | 'medium' | 'small' | 'list' | 'details' | 'tiles' | 'content'
export type NewTabPage = 'homepage' | 'openfile' | 'hebrewbooks' | 'search'
/**
 * How the book's lines are laid out: a block per line, or flowing on as one
 * paragraph between headings (WindowedScroller's flow mode).
 */
export type LinesLayout = 'rows' | 'flow'

/** The book Pages view's page margins: 0.5 in, Word's 1 in, 1.25 in (a print starts from the same). */
export type PagesMargins = 'narrow' | 'normal' | 'wide'
/** How the book's Pages view sets its text (the page layout dropdown). */
export interface PagesTextLayout {
  /** The page margins (the Pages view and the print dialog's starting choice). */
  margins: PagesMargins
  /** The text in two columns. */
  twoColumns: boolean
  /** With two columns: the headings (the TOC's lines) run across both columns, one column of their own. */
  headingsSpan: boolean
  /** Each paragraph's last line centred. */
  centerLastLine: boolean
  /** Each paragraph's first word bold and larger, with an empty notch of its width in the line under it. */
  openingWord: boolean
}
/** Which edge of the book view the toolbar docks to. */
export type ToolbarPosition = 'top' | 'bottom' | 'left' | 'right'

/** Where a scanned edition opens from the book view: in the text's place, beside the book (split view), in a new tab. */
export type EditionsOpenMode = 'switch' | 'split' | 'tab'
/** Where a page shows its number in the PDF and Pages views. */
export type PageNumberPlace = 'none' | 'top' | 'bottom' | 'left' | 'right'
/** Where the Pages views (book view, FastDocView) put the page number: the footer (centre) or the header (odd pages on
 *  the left, even pages on the right, as a printed book). */
export type PagesNumberPlace = 'footer' | 'header'
/** The three layouts a page of items can render in (see ViewModeDropdown.vue). */
export type CardsViewMode = 'list' | 'cards' | 'tiles'
/** Layout modes for the book catalog page: the three card layouts plus a tree. */
export type BooksView = CardsViewMode | 'tree'
/**
 * Layout modes for the home page's suggestion cards. Its own setting, never tied
 * to the catalog's: switching one page's layout must not change the other's.
 */
export type HomeView = CardsViewMode
// Legacy values from previous app name iterations — kept only for migrating old user data.
// Do not remove these; they are matched in normalizeNewTabPage below.
type LegacyNewTabPage = NewTabPage | 'kezayit-search' | 'kitveihakodesh-search'

const DEFAULTS = {
  // How the divine names are rendered. Was a boolean in builds before the
  // multi-mode setting; normalizeDivineNameMode migrates old stored values.
  // divineNameMode covers the tetragrammaton and is the master off switch
  // ('none' disables all censoring); the other two cover the other names.
  divineNameMode: DEFAULT_DIVINE_NAME_MODE,
  elokimMode: DEFAULT_ELOKIM_MODE,
  otherNamesSelected: DEFAULT_OTHER_NAMES_SELECTED,
  // CLEAN_TEXT bit flags; the last choice made in any book (each book keeps its own).
  cleanTextOptions: 0 as number,
  hiddenWordLinkMarkerBookIds: [] as number[],
  // Bundled, so headings match across machines; the Segoe faces are Windows-only and
  // now trail as fallbacks for a build with the font files stripped.
  headerFont: "'Heebo', 'Segoe UI Variable', 'Segoe UI', sans-serif",
  // Bundled, so this resolves on every machine; OS David only if the file is missing.
  // Frank Ruehl Libre is the default for all books and commentaries.
  textFont: "'Frank Ruehl Libre', David, serif",
  // Body font for books whose text carries cantillation marks (the hasTeamim column).
  // Taamey Frank CLM is the dedicated teamim font; it is bundled in public/fonts/ and
  // draws all 31 cantillation marks correctly. David follows as the Windows fallback
  // for a build with the font files stripped -- it draws only 1 of the 31 marks, so
  // it is a last resort.
  teamimTextFont: "'Taamey Frank CLM', David, serif",
  // Word pane: 110 book / 100 commentary; desktop app: 125 / 110.
  fontSize: isVstoEnvironment ? 110 : 125,
  // 400 = CSS `normal`. Both Heebo and Frank Ruehl Libre are variable fonts, so the
  // slider is 1:1 mapped to real weight values across the full range. Taamey Frank CLM
  // (for teamim books only) is discrete with 400/700 only.
  fontWeight: 400,
  // headings used to follow the text's weight + 300; now their own level (the same look by default)
  headerFontWeight: 700,
  linePadding: 1.6,
  // Off by default: with an absolute line box, a word larger than the body text
  // overlaps the neighbouring row instead of pushing it apart. That trade — even
  // spacing at the cost of a possible overlap — is the user's to opt into.
  fixedLineHeight: false,
  commentaryHeaderFont: "'Heebo', 'Segoe UI Variable', 'Segoe UI', sans-serif",
  commentaryTextFont: "'Frank Ruehl Libre', David, serif",
  // Deliberately smaller than the main text. The commentary is the supporting
  // column, and separate settings are ON by default, so this size is what a reader
  // actually sees rather than a value that only takes effect once they opt in.
  commentaryFontSize: isVstoEnvironment ? 100 : 110,
  commentaryFontWeight: 400,
  commentaryHeaderFontWeight: 800,
  commentaryLinePadding: 1.6,
  wordLinkTooltipFontSize: 100,
  appZoom: 1.0,
  dictionaryZoom: 100,
  /** Dictionary source pills the user picked; empty = all sources. */
  dictionarySourceFilter: [] as string[],
  // Word's pane and the dev browser: tabs, until the reader chooses a single tab (tabMode.ts).
  tabsEnabled: true,
  newTabPage: 'homepage' as NewTabPage,
  booksView: 'cards' as BooksView,
  /** The catalog's top shelves (category ids) as the user dragged them; empty = the library's own order. */
  catalogRootOrder: [] as number[],
  // The UserSpace page's own view, never linked to the catalog's. Cards by default, like the catalog and home.
  userSpaceView: 'cards' as BooksView,
  fileExplorerTreeWidth: 220,
  fileExplorerView: 'details' as FileExplorerView,
  homeView: 'cards' as HomeView,
  // The Websites page's own view, never linked to home's.
  websitesView: 'cards' as HomeView,
  fileSearchSortOrder:
    'relevance' as import('@/features/local-file-search/useLocalFileSearch').LocalFileSearchSortOrder,
  // The address a "דיווח על טעות" report is sent from. Remembered so the user types
  // it once, not once per report; empty means they have never filled it in.
  errorReportSenderEmail: '',
  pdfPageFilters: false,
  htmlPageFilters: false,
  pdfPaperColor: '',
  bookPaper: '',
  pageNumberPlace: 'none' as PageNumberPlace,
  pageNumberHebrew: false,
  pagesNumberPlace: 'footer' as PagesNumberPlace,
  resumeLastRead: true,
  editionsOpenMode: 'switch' as EditionsOpenMode,
  relatedSplitView: false,
  showClock: false,
  dateBarPinned: false,
  defaultAutoSyncCommentary: false,
  // Number of characters of context shown before and after the matched terms in a search snippet.
  searchContextMarginWords: 30,
  // Search by meaning (Pardes's model and vectors) instead of by words.
  searchSemantic: false,
  // With search by meaning: words and meaning together, one ranked list (combined search) instead of meaning alone.
  searchCombined: false,
  // Search results show only their headers (each row can still be opened on its own).
  searchHeadersOnly: false,
  // Desktop app: a plain click on a search result opens a new tab (Ctrl/middle-click: the current tab); false flips the two.
  searchOpenInNewTab: true,
  // Full-text search options
  searchMaxWordDistance: 10,
  searchRequireOrdered: false,
  searchExpandKetiv: true,
  searchExpandInflections: false,
  searchExpandSynonyms: false,
  searchWildcardPrefix: false,
  searchWildcardSuffix: false,
  searchGrammarPrefix: false,
  searchGrammarSuffix: false,
  searchFuzzy: false,
  // The reading views' search (book, PDF, document), apart from the library search's: words in order, next to each other
  readerSearchOptions: { maxWordDistance: 0, requireOrdered: true, allWords: {} } as ReaderSearchSettings,
  copyStripNikkud: false,
  copyStripTeamim: false,
  copyStripModernPunctuation: false,
  fastDocViewIgnoreMargins: false,
  // Flat pages (no shadow around each page), one choice per viewer: the PDF viewer, FastDocView's Pages view, the book's Pages view.
  pdfFlatPages: false,
  fastDocViewFlatPages: false,
  /** The view and zoom documents open in ("set as default" in the view menu); null = none set. */
  fastDocViewDefaultLook: null as FastDocViewLook | null,
  /** Editing mode (notebooks): the formatting bar under the toolbar is shown. */
  fastDocViewFormatBar: true,
  /** The notebook ribbon's layout, as Word's: two rows (classic) or one (single line). */
  fastDocViewRibbonLayout: 'classic' as 'classic' | 'single',
  /** A .docx of the user's own files is saved by itself while edited (notebooks always are). */
  fastDocViewAutoSave: false,
  bookFlatPages: false,
  // Join the selected lines into one continuous run of text with NO line break
  // between them (default off = keep one line break per source line on paste).
  copyJoinLines: false,
  copySourcePosition: null as 'end' | 'start' | null,
  copyWithNotes: false,
  copyAsSourceWithQuotation: false,
  hebrewBooksLocalFolder: '',
  // Where the notebooks (.docx per catalog book) are kept; asked on the notebooks page's first visit.
  notebooksFolder: '',
  // Set once the user answered the HebrewBooks page's first-visit storage question.
  hebrewBooksStorageChosen: false,
  // Set once the HebrewBooks search page asked whether to build the folder's full-text index.
  hebrewBooksFtsAsked: false,
  /** The user-space index tab asked once where its indexes are kept. */
  userSpaceIndexLocationAsked: false,
  /** HebrewBooks search also matches common Hebrew OCR misreadings (look-alike letters). */
  hebrewBooksOcrVariants: false,
  /** What the HebrewBooks search page searches with: our own index of the HebrewBooks folder, or the user's DT search (hbsearch.exe). */
  hebrewBooksSearchEngine: 'ours' as 'ours' | 'dt',
  /** The DT search's hbsearch.exe the user chose ("" = the installed service's). */
  hebrewBooksDtExePath: '',
  /** The HebrewBooks library folder the DT search serves ("" = hbsearch finds it itself). */
  hebrewBooksDtDataRoot: '',
  /** The DT search's own options (features/hebrewbooks/dtSearchQuery.ts); only those changed are held. */
  hebrewBooksDtOptions: {} as Partial<DtSearchOptions>,
  // Measure cap in px; 0 means unlimited. 900 keeps a comfortable line length on a wide
  // window, where full-bleed text would otherwise run too far for the eye to track back.
  linesContentMaxWidth: 900,
  linesLayout: 'rows' as LinesLayout,
  pagesTextLayout: { margins: 'normal', twoColumns: false, headingsSpan: true, centerLastLine: false, openingWord: false } as PagesTextLayout,
  // Scrollbars completely hidden except while scrolling. The DOM effect (root
  // class + per-element scroll activity tracking) is owned by
  // useUiChromeVisibility, not this store.
  scrollbarsHidden: false,
  toolbarVisible: true,
  toolbarPosition: 'top' as ToolbarPosition,
  /** The PDF viewer's own toolbar edge (separate from the book view's). */
  pdfToolbarPosition: 'top' as ToolbarPosition,
  // The always-on icon rail beside the page (AppNavSidebar). On by default in the standalone
  // desktop app, which has the width for it and no other chrome competing down that side; off in
  // the VSTO task pane (too narrow to give 44px away) and in the dev browser, which mirrors
  // the task pane so that is the path we exercise day to day. hasNativeChromeTabs is exactly
  // that distinction - the demo host has the bridge and is not VSTO - so it is reused rather
  // than adding a second flag that means the same thing.
  //
  // A default, not a lock: once the reader has toggled the rail either way, their stored
  // value is what loads (see init), per pane.
  navSidebarVisible: hasNativeChromeTabs,
  showRecentlyOpened: true,
  showFrequentFolders: true,
  selectionToolbarEnabled: true,
  keepScreenOnMode: 'reading' as KeepScreenOnMode,
  // Let the screen sleep after this many minutes with no scroll, key or click; 0 = never.
  keepScreenOnIdleMinutes: 10,
  keepScreenOnForAmount: 30,
  keepScreenOnForUnit: 'minutes' as KeepScreenOnUnit,
}

/**
 * Remove only display/reading settings from localStorage, preserving app structure:
 * the tab lists, the workspace list, and the one-time onboarding flag (so the setup
 * wizard never re-appears).
 *
 * The settings-versus-structural split is a product decision, which is why it lives
 * here and not in the storage driver: the driver has no way to know that `tabs:*` is
 * structure while `text.fontSize` is a preference.
 *
 * Now that every key is namespaced, structure is identified by prefix rather than by
 * a list of bare names — so a new structural key is preserved automatically as long
 * as it lands under one of these namespaces.
 */
const PRESERVE_PREFIXES = ['tabs:', 'nav-side-panel.tabs:', 'workspaces.']
// The two accepted notices are answers the user gave once, not preferences.
const PRESERVE_KEYS = new Set<string>([
  KEYS.SETTINGS_SETUP_DONE,
  KEYS.SETTINGS_TERMS_ACCEPTED,
  KEYS.SETTINGS_MIDOT_DISCLAIMER,
])

function clearPersistedSettings(): void {
  for (const key of lsKeys()) {
    if (PRESERVE_PREFIXES.some((p) => key.startsWith(p))) continue
    if (PRESERVE_KEYS.has(key)) continue
    lsDelete(key)
  }
}

/**
 * First family of a font-stack default, e.g. "'Taamey Frank CLM', David, serif"
 * → "Taamey Frank CLM". The font picker badges a row by bare family name, while the
 * defaults are full fallback chains — this is the one place that bridges the two, so
 * the badge cannot drift from the default it claims to mark.
 */
function firstFamily(stack: string): string {
  // Takes the FIRST entry whatever its quoting — matching on the first quoted name
  // instead would skip past an unquoted leader and badge the wrong row.
  const first = stack.split(',')[0]!.trim()
  return first.replace(/^['"]|['"]$/g, '')
}

/** Default families the font pickers badge — one per picker. */
export const DEFAULT_HEADER_FONT_FAMILY = firstFamily(DEFAULTS.headerFont)
export const DEFAULT_TEXT_FONT_FAMILY = firstFamily(DEFAULTS.textFont)
export const DEFAULT_TEAMIM_FONT_FAMILY = firstFamily(DEFAULTS.teamimTextFont)

export const useSettingsStore = defineStore('settings', () => {
  const divineNameMode = ref<DivineNameMode>(DEFAULTS.divineNameMode)
  const elokimMode = ref<ElokimMode>(DEFAULTS.elokimMode)
  const otherNamesSelected = ref<OtherNameKey[]>([...DEFAULTS.otherNamesSelected])
  // The LAST clean-text choice made in any book (CLEAN_TEXT bits, 0 = nothing). Each book keeps
  // its own choice (bookViewStore.getCleanOptions); this is what a book without one starts with,
  // and what FastDocView uses.
  const cleanTextOptions = ref(DEFAULTS.cleanTextOptions)
  const cleanTextFlags = computed(() => cleanTextOptions.value)
  const hiddenWordLinkMarkerBookIds = ref<number[]>([...DEFAULTS.hiddenWordLinkMarkerBookIds])
  const headerFont = ref(DEFAULTS.headerFont)
  const textFont = ref(DEFAULTS.textFont)
  const teamimTextFont = ref(DEFAULTS.teamimTextFont)
  const fontSize = ref(DEFAULTS.fontSize)
  const fontWeight = ref(DEFAULTS.fontWeight)
  const headerFontWeight = ref(DEFAULTS.headerFontWeight)
  const linePadding = ref(DEFAULTS.linePadding)
  const fixedLineHeight = ref(DEFAULTS.fixedLineHeight)
  const commentaryHeaderFont = ref(DEFAULTS.commentaryHeaderFont)
  const commentaryTextFont = ref(DEFAULTS.commentaryTextFont)
  const commentaryFontSize = ref(DEFAULTS.commentaryFontSize)
  const commentaryFontWeight = ref(DEFAULTS.commentaryFontWeight)
  const commentaryHeaderFontWeight = ref(DEFAULTS.commentaryHeaderFontWeight)
  const commentaryLinePadding = ref(DEFAULTS.commentaryLinePadding)
  const wordLinkTooltipFontSize = ref(DEFAULTS.wordLinkTooltipFontSize)
  const appZoom = ref(DEFAULTS.appZoom)
  const dictionaryZoom = ref(DEFAULTS.dictionaryZoom)
  const dictionarySourceFilter = ref<string[]>([...DEFAULTS.dictionarySourceFilter])
  tabsEnabled.value = DEFAULTS.tabsEnabled
  const newTabPage = ref<NewTabPage>(DEFAULTS.newTabPage)
  const pdfPageFilters = ref(DEFAULTS.pdfPageFilters)
  /** The theme's colours on HTML pages (the html view's colour mask): its own setting, apart from the PDF's. */
  const htmlPageFilters = ref(DEFAULTS.htmlPageFilters)
  /** A custom paper colour ("#rrggbb") tinting the PDF's pages; '' = none (the theme filter / the pages' own colours). */
  const pdfPaperColor = ref(DEFAULTS.pdfPaperColor)
  /** The library books' paper, one for all books: 'theme', 'white' or a custom colour ("#rrggbb"); '' = not chosen yet. */
  const bookPaper = ref(DEFAULTS.bookPaper)
  /** Where each page of the PDF and Pages views shows its number, as if the page were numbered ('none' = not shown). */
  const pageNumberPlace = ref<PageNumberPlace>(DEFAULTS.pageNumberPlace)
  /** The page numbers are written as Hebrew numerals (א, ב ... טו) instead of digits. */
  const pageNumberHebrew = ref(DEFAULTS.pageNumberHebrew)
  /** Where the Pages views put the page number (paperSurface.css, data-pages-number-place on PagedViewHost). */
  const pagesNumberPlace = ref<PagesNumberPlace>(DEFAULTS.pagesNumberPlace)
  const resumeLastRead = ref(DEFAULTS.resumeLastRead)
  /** Scanned editions (book toolbar) open beside the book (split view); off: in a tab of their own. */
  /** Where a scanned edition picked in the book view opens: in the text's place, beside the book, or in a tab of its own. */
  const editionsOpenMode = ref<EditionsOpenMode>(DEFAULTS.editionsOpenMode)
  /** Related books (book toolbar) open beside the book (split view); off: in a new tab. */
  const relatedSplitView = ref(DEFAULTS.relatedSplitView)
  const showClock = ref(DEFAULTS.showClock)
  const dateBarPinned = ref(DEFAULTS.dateBarPinned)
  const defaultAutoSyncCommentary = ref(DEFAULTS.defaultAutoSyncCommentary)
  const setupDone = ref(false)
  const midotDisclaimerAccepted = ref(false)
  const termsAccepted = ref(false)
  const addressBarHintDone = ref(false)
  const searchContextMarginWords = ref(DEFAULTS.searchContextMarginWords)
  const searchSemantic = ref(DEFAULTS.searchSemantic)
  const searchCombined = ref(DEFAULTS.searchCombined)
  const searchHeadersOnly = ref(DEFAULTS.searchHeadersOnly)
  const searchOpenInNewTab = ref(DEFAULTS.searchOpenInNewTab)
  const searchMaxWordDistance = ref(DEFAULTS.searchMaxWordDistance)
  const searchRequireOrdered = ref(DEFAULTS.searchRequireOrdered)
  const searchExpandKetiv = ref(DEFAULTS.searchExpandKetiv)
  const searchExpandInflections = ref(DEFAULTS.searchExpandInflections)
  const searchExpandSynonyms = ref(DEFAULTS.searchExpandSynonyms)
  const searchWildcardPrefix = ref(DEFAULTS.searchWildcardPrefix)
  const searchWildcardSuffix = ref(DEFAULTS.searchWildcardSuffix)
  const searchGrammarPrefix = ref(DEFAULTS.searchGrammarPrefix)
  const searchGrammarSuffix = ref(DEFAULTS.searchGrammarSuffix)
  const searchFuzzy = ref(DEFAULTS.searchFuzzy)
  const readerSearchOptions = ref<ReaderSearchSettings>(DEFAULTS.readerSearchOptions)
  const copyStripNikkud = ref(DEFAULTS.copyStripNikkud)
  const copyStripTeamim = ref(DEFAULTS.copyStripTeamim)
  const copyStripModernPunctuation = ref(DEFAULTS.copyStripModernPunctuation)
  /** The clean-text flags every copy applies by default (0 = copy as-is). Independent of the toolbar's clean-text view. */
  const copyCleanFlags = computed(() => copyCleanFlagsOf({
    copyStripNikkud: copyStripNikkud.value,
    copyStripTeamim: copyStripTeamim.value,
    copyStripModernPunctuation: copyStripModernPunctuation.value,
  }))
  const fastDocViewIgnoreMargins = ref(DEFAULTS.fastDocViewIgnoreMargins)
  const pdfFlatPages = ref(DEFAULTS.pdfFlatPages)
  const fastDocViewFlatPages = ref(DEFAULTS.fastDocViewFlatPages)
  const fastDocViewDefaultLook = ref(DEFAULTS.fastDocViewDefaultLook)
  const fastDocViewFormatBar = ref(DEFAULTS.fastDocViewFormatBar)
  const fastDocViewRibbonLayout = ref(DEFAULTS.fastDocViewRibbonLayout)
  const fastDocViewAutoSave = ref(DEFAULTS.fastDocViewAutoSave)
  const bookFlatPages = ref(DEFAULTS.bookFlatPages)
  const copyJoinLines = ref(DEFAULTS.copyJoinLines)
  const copySourcePosition = ref<'end' | 'start' | null>(DEFAULTS.copySourcePosition)
  const copyWithNotes = ref(DEFAULTS.copyWithNotes)
  const copyAsSourceWithQuotation = ref(DEFAULTS.copyAsSourceWithQuotation)
  const hebrewBooksLocalFolder = ref(DEFAULTS.hebrewBooksLocalFolder)
  const notebooksFolder = ref(DEFAULTS.notebooksFolder)
  const hebrewBooksStorageChosen = ref(DEFAULTS.hebrewBooksStorageChosen)
  const hebrewBooksFtsAsked = ref(DEFAULTS.hebrewBooksFtsAsked)
  const userSpaceIndexLocationAsked = ref(DEFAULTS.userSpaceIndexLocationAsked)
  const hebrewBooksOcrVariants = ref(DEFAULTS.hebrewBooksOcrVariants)
  const hebrewBooksSearchEngine = ref<'ours' | 'dt'>(DEFAULTS.hebrewBooksSearchEngine)
  const hebrewBooksDtExePath = ref(DEFAULTS.hebrewBooksDtExePath)
  const hebrewBooksDtDataRoot = ref(DEFAULTS.hebrewBooksDtDataRoot)
  const hebrewBooksDtOptions = ref(DEFAULTS.hebrewBooksDtOptions)
  const linesContentMaxWidth = ref(DEFAULTS.linesContentMaxWidth)
  const linesLayout = ref<LinesLayout>(DEFAULTS.linesLayout)
  /** How the book's Pages view sets its text (the toolbar's page layout dropdown); always replaced whole, never mutated. */
  const pagesTextLayout = ref<PagesTextLayout>({ ...DEFAULTS.pagesTextLayout })
  const scrollbarsHidden = ref(DEFAULTS.scrollbarsHidden)
  // Book-view chrome preferences. bookViewStore reads these; the session state
  // (toolbar visible per pane, focused pane) stays there because it is session state.
  const toolbarVisible = ref(DEFAULTS.toolbarVisible)
  /** The edge the reading toolbar docks to: the book view's (FastDocView shares it) and the PDF viewer's own. */
  const toolbarPosition = ref<ToolbarPosition>(DEFAULTS.toolbarPosition)
  const pdfToolbarPosition = ref<ToolbarPosition>(DEFAULTS.pdfToolbarPosition)
  // The nav rail's visibility.
  const navSidebarVisible = ref(DEFAULTS.navSidebarVisible)

  function getNavSidebarVisible(): boolean {
    return navSidebarVisible.value
  }

  function setNavSidebarVisible(value: boolean): void {
    navSidebarVisible.value = value
  }
  // The rail's expanded state (AppNavSidePanel): a toggle on the rail widens it into a panel
  // that shows one destination page beside the main area. Which page, and how wide.
  const navSidePanelOpen = ref(false)
  /** The route the panel shows; '' = none picked yet (the panel opens on the catalog). */
  const navSidePanelRoute = ref('')
  /** Panel width in px; 0 = the default width. */
  const navSidePanelWidth = ref(0)
  const showRecentlyOpened = ref(DEFAULTS.showRecentlyOpened)
  const showFrequentFolders = ref(DEFAULTS.showFrequentFolders)
  const selectionToolbarEnabled = ref(DEFAULTS.selectionToolbarEnabled)
  const keepScreenOnMode = ref<KeepScreenOnMode>(DEFAULTS.keepScreenOnMode)
  const keepScreenOnIdleMinutes = ref(DEFAULTS.keepScreenOnIdleMinutes)
  // The mode F4 turns back on after turning it off. Never 'off'.
  const keepScreenOnLastMode = ref<KeepScreenOnMode>(DEFAULTS.keepScreenOnMode)
  /**
   * "Right now": held on until this time (ms), over the mode and the idle limit. Infinity = until stopped,
   * null = not in use. Never saved, so closing the app ends it.
   */
  const keepScreenOnUntil = ref<number | null>(null)
  // The last length of time chosen for it.
  const keepScreenOnForAmount = ref(DEFAULTS.keepScreenOnForAmount)
  const keepScreenOnForUnit = ref<KeepScreenOnUnit>(DEFAULTS.keepScreenOnForUnit)
  /** F4: off <-> the last mode that was on. While held on "right now", F4 always means off. */
  function toggleKeepScreenOn(): boolean {
    if (keepScreenOnUntil.value !== null) {
      keepScreenOnUntil.value = null
      keepScreenOnMode.value = 'off'
      return false
    }
    if (keepScreenOnMode.value === 'off') keepScreenOnMode.value = keepScreenOnLastMode.value
    else keepScreenOnMode.value = 'off'
    return keepScreenOnMode.value !== 'off'
  }
  watch(keepScreenOnMode, (mode) => { if (mode !== 'off') keepScreenOnLastMode.value = mode })
  const fileSearchSortOrder = ref(DEFAULTS.fileSearchSortOrder)
  const errorReportSenderEmail = ref(DEFAULTS.errorReportSenderEmail)
  /** Which layout the book catalog page renders in. */
  const booksView = ref<BooksView>(DEFAULTS.booksView)
  const catalogRootOrder = ref<number[]>([...DEFAULTS.catalogRootOrder])
  const userSpaceView = ref<BooksView>(DEFAULTS.userSpaceView)
  // The file explorer page: the last folder ('' = This PC), and its side tree.
  const fileExplorerLastPath = ref('')
  const fileExplorerTreeWidth = ref(DEFAULTS.fileExplorerTreeWidth)
  const fileExplorerTreeOpen = ref(true)
  const fileExplorerView = ref<FileExplorerView>(DEFAULTS.fileExplorerView)
  const fileExplorerPreviewOpen = ref(false)
  /** Choosing a file to open: in a page of its own, not in a dialog over the open one. */
  const fileExplorerAsPage = ref(false)
  /** The open-file dialog's place and size as the reader left it; null = the middle, at its first size. */
  const fileExplorerPlace = shallowRef<{ left: number; top: number; width: number; height: number } | null>(null)
  /** The widths the reader gave the columns of its list. */
  const fileExplorerColumns = shallowRef<{ modified?: number; type?: number; size?: number }>({})
  const fileExplorerSort = shallowRef<{ by: 'name' | 'modified' | 'created' | 'type' | 'size'; descending: boolean }>({ by: 'name', descending: false })
  /** Its search looks in the open folder only, not in the whole computer. */
  const fileExplorerSearchFolder = ref(false)
  /** Which layout the home page renders its suggestion cards in. */
  const homeView = ref<HomeView>(DEFAULTS.homeView)
  const websitesView = ref<HomeView>(DEFAULTS.websitesView)

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** Read a value from localStorage and assign it to the ref if present. */
  function loadSetting<T>(key: string, target: Ref<T>): void {
    const value = lsGet<T>(key)
    if (value != null) target.value = value
  }

  /**
   * Display state each workspace keeps for itself (the same setting has its own value in
   * another workspace): read from `inWorkspace(name)`, saved through the workspace store,
   * which drops a write made after the workspace was switched or deleted.
   */
  const inWorkspace = workspaceDisplayKey
  function persistInWorkspace<T>(target: Ref<T>, name: string): void {
    watch(target, (value) => useWorkspaceStore().saveDisplaySetting(name, value))
  }

  /** Every setting stored under a key of its own, and the values just read from storage (by key, as JSON). */
  const sharedSettings = new Map<string, { target: Ref<unknown>; read: () => unknown }>()
  const adopted = new Map<string, string>()
  /** Changed here but refused by a full localStorage: the stored value is the older one, so it is not taken over this one. */
  const unsaved = new Set<string>()

  /** Watch a ref and persist it to localStorage on every change. */
  function persistSetting<T>(target: Ref<T>, key: string, afterSave?: () => void, normalize?: (stored: never) => T | null): void {
    shareSetting(target, key, normalize)
    watch(target, (value) => {
      // A value read from storage is not written back: two pages would answer each other for ever.
      if (adopted.get(key) !== JSON.stringify(value)) {
        if (lsSet(key, value) === false) unsaved.add(key)
        else unsaved.delete(key)
        announceSharedChange('settings')
      }
      adopted.delete(key)
      afterSave?.()
    })
  }

  // ── Settings changed in another page ──────────────────────────────────────
  // The Word pane and the desktop app share the stored settings: a change in one is taken by the other at once. A workspace's
  // own display state (persistInWorkspace) is not: a panel opened in the app must not open in Word's narrow pane meanwhile.
  function shareSetting<T>(target: Ref<T>, key: string, normalize?: (stored: never) => T | null): void {
    const initial = JSON.stringify(target.value)   // called before init(): the default, which a missing key means (settings reset)
    const read = () => {
      const byDefault = JSON.parse(initial) as T
      if (!lsHas(key)) return byDefault
      const stored = lsGet<T>(key)
      return normalize ? normalize(stored as never) ?? byDefault : stored
    }
    sharedSettings.set(key, { target: target as Ref<unknown>, read })
  }

  function adoptStoredSettings(): void {
    let changed = false
    for (const [key, { target, read }] of sharedSettings) {
      if (unsaved.has(key)) continue
      const stored = read()
      const json = JSON.stringify(stored)
      if (json === JSON.stringify(target.value)) continue
      adopted.set(key, json)
      target.value = stored
      changed = true
    }
    if (!changed) return
    repairCopyFlags()
    applyCSSVariables()
    void nextTick(() => adopted.clear())   // the watchers have run: nothing stays to swallow a later change
  }

  // ── CSS sync ──────────────────────────────────────────────────────────────

  /**
   * Starts loading the reading fonts now, before any text is on screen. The bundled
   * faces are `font-display: swap` and a browser only fetches a face when text first
   * uses it: a book or commentary panel then painted once in the fallback font and
   * re-wrapped a moment later when the real one arrived - every row below the top
   * moved. Asked for here (app start, and whenever a font setting changes), the face
   * is there by the time the first row is laid out.
   */
  function warmReadingFonts() {
    if (typeof document === 'undefined' || !document.fonts?.load) return
    const families = new Set([
      textFont.value, teamimTextFont.value, headerFont.value,
      commentaryTextFont.value, commentaryHeaderFont.value,
    ])
    // Every declared face of each family the settings name first (the one the text
    // really uses), not just regular and bold: the weight setting and the headings'
    // "+300" reach 300, 600 and 900 too, and each weight is its own file - a row drawn
    // in a weight still on its way re-wraps when it arrives.
    const wanted = new Set<string>()
    for (const family of families) {
      const first = family?.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '').toLowerCase()
      if (first) wanted.add(first)
    }
    document.fonts.forEach((face) => {
      const name = face.family.replace(/^['"]|['"]$/g, '').toLowerCase()
      if (wanted.has(name) && face.status === 'unloaded') void face.load().catch(logged('settingsStore: face.load'))
    })
    // The stylesheet declaring the faces may not be applied yet this early: once more
    // when the page has loaded.
    if (document.readyState !== 'complete') window.addEventListener('load', warmReadingFonts, { once: true })
  }

  function applyCSSVariables() {
    warmReadingFonts()
    const style = document.documentElement.style
    style.setProperty('--header-font', headerFont.value)
    style.setProperty('--text-font', textFont.value)
    style.setProperty('--teamim-text-font', teamimTextFont.value)
    style.setProperty('--font-size', `${fontSize.value}%`)
    style.setProperty('--font-weight', fontWeight.value.toString())
    style.setProperty('--header-font-weight', headerFontWeight.value.toString())
    style.setProperty('--line-height', linePadding.value.toString())
    // Exact line spacing: the reading views resolve --line-height against their own
    // font-size once (an absolute length) instead of letting every inline element
    // recompute it, so an oversized word no longer stretches its row.
    document.documentElement.setAttribute('data-fixed-line-height', fixedLineHeight.value ? 'true' : 'false')
    // Word-link point markers hidden per commentary book: one display:none rule per
    // hidden id, keyed on the marker's data-wl prefix ("bookId:index:line"). An
    // injected stylesheet instead of re-splicing, so toggling from the toolbar
    // dropdown never invalidates the render caches of already-spliced lines.
    let wlStyle = document.getElementById('word-link-marker-visibility')
    if (!wlStyle) {
      wlStyle = document.createElement('style')
      wlStyle.id = 'word-link-marker-visibility'
      document.head.appendChild(wlStyle)
    }
    wlStyle.textContent = hiddenWordLinkMarkerBookIds.value
      .filter((id) => Number.isFinite(id))
      .map((id) => `.word-link-marker[data-wl^="${id}:"] { display: none; }`)
      .join('\n')
    style.setProperty('--commentary-header-font', commentaryHeaderFont.value)
    style.setProperty('--commentary-text-font', commentaryTextFont.value)
    style.setProperty('--commentary-font-size', `${commentaryFontSize.value}%`)
    style.setProperty('--commentary-font-weight', commentaryFontWeight.value.toString())
    style.setProperty('--commentary-header-font-weight', commentaryHeaderFontWeight.value.toString())
    style.setProperty('--commentary-line-height', commentaryLinePadding.value.toString())
    style.setProperty('--lines-content-max-width', readingColumnMaxWidth(linesContentMaxWidth.value))
    // The reading column's width and side padding divide by it: the app zoom scales the text, not its margins.
    style.setProperty('--app-zoom', hasAppZoom ? appZoom.value.toString() : '1')
    document.documentElement.setAttribute('data-pdf-filters', pdfPageFilters.value ? 'true' : 'false')
    applyPageNumberPlace()
    applyPdfPaperColor()
    applyPdfFlatPages()
    applyAppZoom()
  }

  let appliedAppZoom: number | null = null
  /**
   * The app's zoom: the host sets it as the browser's page zoom, so whatever is drawn outside #app (menus,
   * dialogs, toasts) scales too. A plain browser has none (hasAppZoom).
   */
  function applyAppZoom() {
    if (appliedAppZoom === appZoom.value) return
    appliedAppZoom = appZoom.value
    setPageZoom(appZoom.value)
  }

  // ── Init ──────────────────────────────────────────────────────────────────

  // Synchronous — all settings are in localStorage
  function repairCopyFlags() {
    const repaired = normalizeCopyFlags({
      copySourcePosition: copySourcePosition.value,
      copyWithNotes: copyWithNotes.value,
      copyAsSourceWithQuotation: copyAsSourceWithQuotation.value,
    })
    copySourcePosition.value = repaired.copySourcePosition
    copyWithNotes.value = repaired.copyWithNotes
    copyAsSourceWithQuotation.value = repaired.copyAsSourceWithQuotation
  }

  function init() {
    // Accepts both the current mode string and the legacy boolean (true → 'yudDaled').
    const storedDivineNameMode = normalizeDivineNameMode(lsGet(KEYS.SETTINGS_CENSOR_DIVINE))
    if (storedDivineNameMode != null) divineNameMode.value = storedDivineNameMode
    const storedElokimMode = normalizeElokimMode(lsGet(KEYS.SETTINGS_CENSOR_ELOKIM))
    if (storedElokimMode != null) elokimMode.value = storedElokimMode
    const storedOtherNamesSelected = normalizeOtherNamesSelected(lsGet(KEYS.SETTINGS_CENSOR_OTHER_NAMES))
    if (storedOtherNamesSelected != null) otherNamesSelected.value = storedOtherNamesSelected
    loadSetting(KEYS.SETTINGS_CLEAN_TEXT_OPTIONS, cleanTextOptions)
    loadSetting(KEYS.SETTINGS_HIDDEN_WORD_LINK_MARKERS, hiddenWordLinkMarkerBookIds)
    loadSetting(KEYS.SETTINGS_HEADER_FONT, headerFont)
    loadSetting(KEYS.SETTINGS_TEXT_FONT, textFont)
    loadSetting(KEYS.SETTINGS_TEAMIM_TEXT_FONT, teamimTextFont)
    loadSetting(KEYS.SETTINGS_FONT_SIZE, fontSize)
    loadSetting(KEYS.SETTINGS_FONT_WEIGHT, fontWeight)
    loadSetting(KEYS.SETTINGS_HEADER_FONT_WEIGHT, headerFontWeight)
    loadSetting(KEYS.SETTINGS_LINE_PADDING, linePadding)
    loadSetting(KEYS.SETTINGS_FIXED_LINE_HEIGHT, fixedLineHeight)
    loadSetting(KEYS.SETTINGS_COMMENTARY_HEADER_FONT, commentaryHeaderFont)
    loadSetting(KEYS.SETTINGS_COMMENTARY_TEXT_FONT, commentaryTextFont)
    loadSetting(KEYS.SETTINGS_COMMENTARY_FONT_SIZE, commentaryFontSize)
    loadSetting(KEYS.SETTINGS_COMMENTARY_FONT_WEIGHT, commentaryFontWeight)
    loadSetting(KEYS.SETTINGS_COMMENTARY_HEADER_FONT_WEIGHT, commentaryHeaderFontWeight)
    loadSetting(KEYS.SETTINGS_COMMENTARY_LINE_PADDING, commentaryLinePadding)
    loadSetting(KEYS.SETTINGS_WORD_LINK_TOOLTIP_FONT_SIZE, wordLinkTooltipFontSize)
    loadSetting(KEYS.SETTINGS_APP_ZOOM, appZoom)
    loadSetting(KEYS.SETTINGS_DICTIONARY_ZOOM, dictionaryZoom)
    loadSetting(KEYS.SETTINGS_DICTIONARY_SOURCE_FILTER, dictionarySourceFilter)
    loadSetting(KEYS.SETTINGS_TABS_ENABLED, tabsEnabled)
    const storedNewTabPage = normalizeNewTabPage(lsGet<LegacyNewTabPage>(KEYS.SETTINGS_NEW_TAB_PAGE))
    if (storedNewTabPage != null) newTabPage.value = storedNewTabPage
    loadSetting(KEYS.SETTINGS_PDF_FILTERS, pdfPageFilters)
    loadSetting(KEYS.SETTINGS_HTML_FILTERS, htmlPageFilters)
    loadSetting(KEYS.SETTINGS_PDF_PAPER_COLOR, pdfPaperColor)
    loadSetting(KEYS.SETTINGS_BOOK_PAPER, bookPaper)
    loadSetting(KEYS.SETTINGS_PAGE_NUMBER_PLACE, pageNumberPlace)
    loadSetting(KEYS.SETTINGS_PAGE_NUMBER_HEBREW, pageNumberHebrew)
    loadSetting(KEYS.SETTINGS_PAGES_NUMBER_PLACE, pagesNumberPlace)
    loadSetting(KEYS.SETTINGS_RESUME_LAST_READ, resumeLastRead)
    loadSetting(KEYS.SETTINGS_EDITIONS_OPEN_MODE, editionsOpenMode)
    loadSetting(KEYS.SETTINGS_RELATED_SPLIT_VIEW, relatedSplitView)
    loadSetting(KEYS.SETTINGS_SHOW_CLOCK, showClock)
    loadSetting(KEYS.SETTINGS_DATE_BAR_PINNED, dateBarPinned)
    loadSetting(KEYS.SETTINGS_SETUP_DONE, setupDone)
    loadSetting(KEYS.SETTINGS_DEFAULT_AUTO_SYNC_COMMENTARY, defaultAutoSyncCommentary)
    loadSetting(KEYS.SETTINGS_MIDOT_DISCLAIMER, midotDisclaimerAccepted)
    loadSetting(KEYS.SETTINGS_TERMS_ACCEPTED, termsAccepted)
    loadSetting(KEYS.SETTINGS_ADDRESS_BAR_HINT_DONE, addressBarHintDone)
    loadSetting(KEYS.SETTINGS_SEARCH_CONTEXT_MARGIN, searchContextMarginWords)
    loadSetting(KEYS.SETTINGS_SEARCH_SEMANTIC, searchSemantic)
    loadSetting(KEYS.SETTINGS_SEARCH_COMBINED, searchCombined)
    loadSetting(KEYS.SETTINGS_SEARCH_HEADERS_ONLY, searchHeadersOnly)
    loadSetting(KEYS.SETTINGS_SEARCH_OPEN_IN_NEW_TAB, searchOpenInNewTab)
    loadSetting(KEYS.SETTINGS_SEARCH_MAX_WORD_DISTANCE, searchMaxWordDistance)
    loadSetting(KEYS.SETTINGS_SEARCH_REQUIRE_ORDERED, searchRequireOrdered)
    loadSetting(KEYS.SETTINGS_SEARCH_EXPAND_KETIV, searchExpandKetiv)
    loadSetting(KEYS.SETTINGS_SEARCH_EXPAND_INFLECTIONS, searchExpandInflections)
    loadSetting(KEYS.SETTINGS_SEARCH_EXPAND_SYNONYMS, searchExpandSynonyms)
    loadSetting(KEYS.SETTINGS_SEARCH_WILDCARD_PREFIX, searchWildcardPrefix)
    loadSetting(KEYS.SETTINGS_SEARCH_WILDCARD_SUFFIX, searchWildcardSuffix)
    loadSetting(KEYS.SETTINGS_SEARCH_GRAMMAR_PREFIX, searchGrammarPrefix)
    loadSetting(KEYS.SETTINGS_SEARCH_GRAMMAR_SUFFIX, searchGrammarSuffix)
    loadSetting(KEYS.SETTINGS_SEARCH_FUZZY, searchFuzzy)
    loadSetting(KEYS.SETTINGS_READER_SEARCH_OPTIONS, readerSearchOptions)
    loadSetting(KEYS.SETTINGS_COPY_STRIP_NIKKUD, copyStripNikkud)
    loadSetting(KEYS.SETTINGS_COPY_STRIP_TEAMIM, copyStripTeamim)
    loadSetting(KEYS.SETTINGS_COPY_STRIP_MODERN_PUNCTUATION, copyStripModernPunctuation)
    loadSetting(KEYS.SETTINGS_FAST_DOC_VIEW_IGNORE_MARGINS, fastDocViewIgnoreMargins)
    loadSetting(KEYS.SETTINGS_PDF_FLAT_PAGES, pdfFlatPages)
    loadSetting(KEYS.SETTINGS_FAST_DOC_VIEW_FLAT_PAGES, fastDocViewFlatPages)
    loadSetting(KEYS.SETTINGS_FAST_DOC_VIEW_DEFAULT_LOOK, fastDocViewDefaultLook)
    loadSetting(KEYS.SETTINGS_FAST_DOC_VIEW_FORMAT_BAR, fastDocViewFormatBar)
    loadSetting(KEYS.SETTINGS_FAST_DOC_VIEW_RIBBON_LAYOUT, fastDocViewRibbonLayout)
    loadSetting(KEYS.SETTINGS_FAST_DOC_VIEW_AUTO_SAVE, fastDocViewAutoSave)
    loadSetting(KEYS.SETTINGS_BOOK_FLAT_PAGES, bookFlatPages)
    loadSetting(KEYS.SETTINGS_COPY_JOIN_LINES, copyJoinLines)
    loadSetting(KEYS.SETTINGS_COPY_SOURCE_POSITION, copySourcePosition)
    loadSetting(KEYS.SETTINGS_COPY_WITH_NOTES, copyWithNotes)
    loadSetting(KEYS.SETTINGS_COPY_AS_SOURCE_WITH_QUOTATION, copyAsSourceWithQuotation)
    // Repair any contradictory copy-flag combination persisted by an OLDER build
    // (before the copy menu's exclusivity guards existed). Loaded values are read
    // back verbatim with no validation, so normalize once here — otherwise a saved
    // e.g. {withNotes, sourcePosition:'end'} would drive the copy builder into a
    // self-contradicting state. See copyFlagExclusivity.ts for the rules.
    repairCopyFlags()
    loadSetting(KEYS.SETTINGS_HB_LOCAL_FOLDER, hebrewBooksLocalFolder)
    loadSetting(KEYS.SETTINGS_NOTEBOOKS_FOLDER, notebooksFolder)
    loadSetting(KEYS.SETTINGS_HB_STORAGE_CHOSEN, hebrewBooksStorageChosen)
    loadSetting(KEYS.SETTINGS_HB_FTS_ASKED, hebrewBooksFtsAsked)
    loadSetting(KEYS.SETTINGS_US_INDEX_LOCATION_ASKED, userSpaceIndexLocationAsked)
    loadSetting(KEYS.SETTINGS_HB_OCR_VARIANTS, hebrewBooksOcrVariants)
    loadSetting(KEYS.SETTINGS_HB_SEARCH_ENGINE, hebrewBooksSearchEngine)
    loadSetting(KEYS.SETTINGS_HB_DT_EXE_PATH, hebrewBooksDtExePath)
    loadSetting(KEYS.SETTINGS_HB_DT_DATA_ROOT, hebrewBooksDtDataRoot)
    loadSetting(KEYS.SETTINGS_HB_DT_OPTIONS, hebrewBooksDtOptions)
    // In dev, the HB folder lives in the SHARED registry (HKCU\...\KitveiHakodesh\HebrewBooks\
    // LocalFolder) so dev and the hosted app agree. Seed from there when localStorage is empty;
    // the persist watcher below writes user changes back to the same registry value.
    if (!hebrewBooksLocalFolder.value) {
      getHbLocalFolderFromRegistry()
        .then((folder) => {
          if (folder && !hebrewBooksLocalFolder.value) hebrewBooksLocalFolder.value = folder
        })
        .catch(logged('settingsStore: if'))
    }
    loadSetting(KEYS.SETTINGS_LINES_CONTENT_MAX_WIDTH, linesContentMaxWidth)
    loadSetting(KEYS.SETTINGS_LINES_LAYOUT, linesLayout)
    loadSetting(KEYS.SETTINGS_PAGES_TEXT_LAYOUT, pagesTextLayout)
    pagesTextLayout.value = { ...DEFAULTS.pagesTextLayout, ...pagesTextLayout.value }
    loadSetting(KEYS.SETTINGS_SCROLLBARS_HIDDEN, scrollbarsHidden)
    loadSetting(inWorkspace(KEYS.SETTINGS_TOOLBAR), toolbarVisible)
    loadSetting(KEYS.SETTINGS_TOOLBAR_POSITION, toolbarPosition)
    loadSetting(KEYS.SETTINGS_PDF_TOOLBAR_POSITION, pdfToolbarPosition)
    loadSetting(KEYS.SETTINGS_NAV_SIDEBAR, navSidebarVisible)
    loadSetting(inWorkspace(KEYS.SETTINGS_NAV_SIDE_PANEL_OPEN), navSidePanelOpen)
    loadSetting(inWorkspace(KEYS.SETTINGS_NAV_SIDE_PANEL_ROUTE), navSidePanelRoute)
    loadSetting(inWorkspace(KEYS.SETTINGS_NAV_SIDE_PANEL_WIDTH), navSidePanelWidth)
    loadSetting(KEYS.SETTINGS_SHOW_RECENTLY_OPENED, showRecentlyOpened)
    loadSetting(KEYS.SETTINGS_SHOW_FREQUENT_FOLDERS, showFrequentFolders)
    loadSetting(KEYS.SETTINGS_SELECTION_TOOLBAR_ENABLED, selectionToolbarEnabled)
    loadSetting(KEYS.SETTINGS_KEEP_SCREEN_ON_LAST_MODE, keepScreenOnLastMode)
    loadSetting(KEYS.SETTINGS_KEEP_SCREEN_ON_MODE, keepScreenOnMode)
    loadSetting(KEYS.SETTINGS_KEEP_SCREEN_ON_IDLE_MINUTES, keepScreenOnIdleMinutes)
    loadSetting(KEYS.SETTINGS_KEEP_SCREEN_ON_FOR_AMOUNT, keepScreenOnForAmount)
    loadSetting(KEYS.SETTINGS_KEEP_SCREEN_ON_FOR_UNIT, keepScreenOnForUnit)
    loadSetting(KEYS.SETTINGS_FILE_SEARCH_SORT_ORDER, fileSearchSortOrder)
    loadSetting(KEYS.SETTINGS_ERROR_REPORT_EMAIL, errorReportSenderEmail)
    loadSetting(KEYS.SETTINGS_CATALOG_ROOT_ORDER, catalogRootOrder)
    const storedBooksView = normalizeBooksView(lsGet<string>(workspaceDisplayKey(KEYS.SETTINGS_BOOKS_VIEW)))
    if (storedBooksView != null) booksView.value = storedBooksView
    const storedUserSpaceView = normalizeBooksView(lsGet<string>(workspaceDisplayKey(KEYS.SETTINGS_USER_SPACE_VIEW)))
    if (storedUserSpaceView != null) userSpaceView.value = storedUserSpaceView
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_LAST_PATH), fileExplorerLastPath)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_TREE_WIDTH), fileExplorerTreeWidth)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_TREE_OPEN), fileExplorerTreeOpen)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_VIEW), fileExplorerView)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_PREVIEW_OPEN), fileExplorerPreviewOpen)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_AS_PAGE), fileExplorerAsPage)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_PLACE), fileExplorerPlace)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_COLUMNS), fileExplorerColumns)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_SORT), fileExplorerSort)
    loadSetting(inWorkspace(KEYS.SETTINGS_FILE_EXPLORER_SEARCH_FOLDER), fileExplorerSearchFolder)
    const storedHomeView = lsGet<HomeView>(workspaceDisplayKey(KEYS.SETTINGS_HOME_VIEW))
    if (storedHomeView === 'list' || storedHomeView === 'cards' || storedHomeView === 'tiles') homeView.value = storedHomeView
    const storedWebsitesView = lsGet<HomeView>(workspaceDisplayKey(KEYS.SETTINGS_WEBSITES_VIEW))
    if (storedWebsitesView === 'list' || storedWebsitesView === 'cards' || storedWebsitesView === 'tiles') websitesView.value = storedWebsitesView
    applyCSSVariables()
    onSharedChange('settings', adoptStoredSettings, (key) => sharedSettings.has(key))
  }

  // ── Persistence watchers ──────────────────────────────────────────────────

  // Answered once for every page (saved by their own actions below): setup, terms and the hint.
  shareSetting(setupDone, KEYS.SETTINGS_SETUP_DONE)
  shareSetting(midotDisclaimerAccepted, KEYS.SETTINGS_MIDOT_DISCLAIMER)
  shareSetting(termsAccepted, KEYS.SETTINGS_TERMS_ACCEPTED)
  shareSetting(addressBarHintDone, KEYS.SETTINGS_ADDRESS_BAR_HINT_DONE)

  persistSetting(divineNameMode, KEYS.SETTINGS_CENSOR_DIVINE, applyCSSVariables, normalizeDivineNameMode)
  persistSetting(elokimMode, KEYS.SETTINGS_CENSOR_ELOKIM, undefined, normalizeElokimMode)
  persistSetting(otherNamesSelected, KEYS.SETTINGS_CENSOR_OTHER_NAMES, undefined, normalizeOtherNamesSelected)
  persistSetting(cleanTextOptions, KEYS.SETTINGS_CLEAN_TEXT_OPTIONS)
  persistSetting(hiddenWordLinkMarkerBookIds, KEYS.SETTINGS_HIDDEN_WORD_LINK_MARKERS, applyCSSVariables)
  persistSetting(headerFont, KEYS.SETTINGS_HEADER_FONT, applyCSSVariables)
  persistSetting(textFont, KEYS.SETTINGS_TEXT_FONT, applyCSSVariables)
  persistSetting(teamimTextFont, KEYS.SETTINGS_TEAMIM_TEXT_FONT, applyCSSVariables)
  persistSetting(fontSize, KEYS.SETTINGS_FONT_SIZE, applyCSSVariables)
  persistSetting(fontWeight, KEYS.SETTINGS_FONT_WEIGHT, applyCSSVariables)
  persistSetting(headerFontWeight, KEYS.SETTINGS_HEADER_FONT_WEIGHT, applyCSSVariables)
  persistSetting(linePadding, KEYS.SETTINGS_LINE_PADDING, applyCSSVariables)
  persistSetting(fixedLineHeight, KEYS.SETTINGS_FIXED_LINE_HEIGHT, applyCSSVariables)
  persistSetting(commentaryHeaderFont, KEYS.SETTINGS_COMMENTARY_HEADER_FONT, applyCSSVariables)
  persistSetting(commentaryTextFont, KEYS.SETTINGS_COMMENTARY_TEXT_FONT, applyCSSVariables)
  persistSetting(commentaryFontSize, KEYS.SETTINGS_COMMENTARY_FONT_SIZE, applyCSSVariables)
  persistSetting(commentaryFontWeight, KEYS.SETTINGS_COMMENTARY_FONT_WEIGHT, applyCSSVariables)
  persistSetting(commentaryHeaderFontWeight, KEYS.SETTINGS_COMMENTARY_HEADER_FONT_WEIGHT, applyCSSVariables)
  persistSetting(commentaryLinePadding, KEYS.SETTINGS_COMMENTARY_LINE_PADDING, applyCSSVariables)
  persistSetting(wordLinkTooltipFontSize, KEYS.SETTINGS_WORD_LINK_TOOLTIP_FONT_SIZE)
  persistSetting(appZoom, KEYS.SETTINGS_APP_ZOOM, applyCSSVariables)
  persistSetting(dictionaryZoom, KEYS.SETTINGS_DICTIONARY_ZOOM)
  persistSetting(dictionarySourceFilter, KEYS.SETTINGS_DICTIONARY_SOURCE_FILTER)
  persistSetting(tabsEnabled, KEYS.SETTINGS_TABS_ENABLED)
  persistSetting(newTabPage, KEYS.SETTINGS_NEW_TAB_PAGE, undefined, normalizeNewTabPage)
  persistSetting(pdfPageFilters, KEYS.SETTINGS_PDF_FILTERS)
  persistSetting(htmlPageFilters, KEYS.SETTINGS_HTML_FILTERS)
  persistSetting(pdfPaperColor, KEYS.SETTINGS_PDF_PAPER_COLOR)
  persistSetting(bookPaper, KEYS.SETTINGS_BOOK_PAPER)
  persistSetting(pageNumberPlace, KEYS.SETTINGS_PAGE_NUMBER_PLACE)
  persistSetting(pageNumberHebrew, KEYS.SETTINGS_PAGE_NUMBER_HEBREW)
  persistSetting(pagesNumberPlace, KEYS.SETTINGS_PAGES_NUMBER_PLACE)
  persistSetting(resumeLastRead, KEYS.SETTINGS_RESUME_LAST_READ)
  persistSetting(editionsOpenMode, KEYS.SETTINGS_EDITIONS_OPEN_MODE)
  persistSetting(relatedSplitView, KEYS.SETTINGS_RELATED_SPLIT_VIEW)
  persistSetting(showClock, KEYS.SETTINGS_SHOW_CLOCK)
  persistSetting(dateBarPinned, KEYS.SETTINGS_DATE_BAR_PINNED)
  persistSetting(defaultAutoSyncCommentary, KEYS.SETTINGS_DEFAULT_AUTO_SYNC_COMMENTARY)
  persistSetting(searchContextMarginWords, KEYS.SETTINGS_SEARCH_CONTEXT_MARGIN)
  persistSetting(searchSemantic, KEYS.SETTINGS_SEARCH_SEMANTIC)
  persistSetting(searchCombined, KEYS.SETTINGS_SEARCH_COMBINED)
  persistSetting(searchHeadersOnly, KEYS.SETTINGS_SEARCH_HEADERS_ONLY)
  persistSetting(searchOpenInNewTab, KEYS.SETTINGS_SEARCH_OPEN_IN_NEW_TAB)
  persistSetting(searchMaxWordDistance, KEYS.SETTINGS_SEARCH_MAX_WORD_DISTANCE)
  persistSetting(searchRequireOrdered, KEYS.SETTINGS_SEARCH_REQUIRE_ORDERED)
  persistSetting(searchExpandKetiv, KEYS.SETTINGS_SEARCH_EXPAND_KETIV)
  persistSetting(searchExpandInflections, KEYS.SETTINGS_SEARCH_EXPAND_INFLECTIONS)
  persistSetting(searchExpandSynonyms, KEYS.SETTINGS_SEARCH_EXPAND_SYNONYMS)
  persistSetting(searchWildcardPrefix, KEYS.SETTINGS_SEARCH_WILDCARD_PREFIX)
  persistSetting(searchWildcardSuffix, KEYS.SETTINGS_SEARCH_WILDCARD_SUFFIX)
  persistSetting(searchGrammarPrefix, KEYS.SETTINGS_SEARCH_GRAMMAR_PREFIX)
  persistSetting(searchGrammarSuffix, KEYS.SETTINGS_SEARCH_GRAMMAR_SUFFIX)
  persistSetting(searchFuzzy, KEYS.SETTINGS_SEARCH_FUZZY)
  persistSetting(readerSearchOptions, KEYS.SETTINGS_READER_SEARCH_OPTIONS)
  persistSetting(copyStripNikkud, KEYS.SETTINGS_COPY_STRIP_NIKKUD)
  persistSetting(copyStripTeamim, KEYS.SETTINGS_COPY_STRIP_TEAMIM)
  persistSetting(copyStripModernPunctuation, KEYS.SETTINGS_COPY_STRIP_MODERN_PUNCTUATION)
  persistSetting(fastDocViewIgnoreMargins, KEYS.SETTINGS_FAST_DOC_VIEW_IGNORE_MARGINS)
  persistSetting(pdfFlatPages, KEYS.SETTINGS_PDF_FLAT_PAGES, applyPdfFlatPages)
  persistSetting(fastDocViewFlatPages, KEYS.SETTINGS_FAST_DOC_VIEW_FLAT_PAGES)
  persistSetting(fastDocViewDefaultLook, KEYS.SETTINGS_FAST_DOC_VIEW_DEFAULT_LOOK)
  persistSetting(fastDocViewFormatBar, KEYS.SETTINGS_FAST_DOC_VIEW_FORMAT_BAR)
  persistSetting(fastDocViewRibbonLayout, KEYS.SETTINGS_FAST_DOC_VIEW_RIBBON_LAYOUT)
  persistSetting(fastDocViewAutoSave, KEYS.SETTINGS_FAST_DOC_VIEW_AUTO_SAVE)
  persistSetting(bookFlatPages, KEYS.SETTINGS_BOOK_FLAT_PAGES)
  persistSetting(copyJoinLines, KEYS.SETTINGS_COPY_JOIN_LINES)
  persistSetting(copySourcePosition, KEYS.SETTINGS_COPY_SOURCE_POSITION)
  persistSetting(copyWithNotes, KEYS.SETTINGS_COPY_WITH_NOTES)
  persistSetting(copyAsSourceWithQuotation, KEYS.SETTINGS_COPY_AS_SOURCE_WITH_QUOTATION)
  persistSetting(notebooksFolder, KEYS.SETTINGS_NOTEBOOKS_FOLDER)
  persistSetting(hebrewBooksLocalFolder, KEYS.SETTINGS_HB_LOCAL_FOLDER, () => {
    // Mirror the folder into the shared registry (dev only; hosted persists via the C# host),
    // so the hosted app and dev read the same HKCU value.
    setHbLocalFolderInRegistry(hebrewBooksLocalFolder.value || '')
  })
  persistSetting(hebrewBooksStorageChosen, KEYS.SETTINGS_HB_STORAGE_CHOSEN)
  persistSetting(hebrewBooksFtsAsked, KEYS.SETTINGS_HB_FTS_ASKED)
  persistSetting(userSpaceIndexLocationAsked, KEYS.SETTINGS_US_INDEX_LOCATION_ASKED)
  persistSetting(hebrewBooksOcrVariants, KEYS.SETTINGS_HB_OCR_VARIANTS)
  persistSetting(hebrewBooksSearchEngine, KEYS.SETTINGS_HB_SEARCH_ENGINE)
  persistSetting(hebrewBooksDtExePath, KEYS.SETTINGS_HB_DT_EXE_PATH)
  persistSetting(hebrewBooksDtDataRoot, KEYS.SETTINGS_HB_DT_DATA_ROOT)
  persistSetting(hebrewBooksDtOptions, KEYS.SETTINGS_HB_DT_OPTIONS)
  persistSetting(linesContentMaxWidth, KEYS.SETTINGS_LINES_CONTENT_MAX_WIDTH, applyCSSVariables)
  persistSetting(linesLayout, KEYS.SETTINGS_LINES_LAYOUT)
  persistSetting(pagesTextLayout, KEYS.SETTINGS_PAGES_TEXT_LAYOUT, undefined, (stored: Partial<PagesTextLayout> | null) => ({ ...DEFAULTS.pagesTextLayout, ...stored }))
  persistSetting(scrollbarsHidden, KEYS.SETTINGS_SCROLLBARS_HIDDEN)
  persistInWorkspace(toolbarVisible, KEYS.SETTINGS_TOOLBAR)
  persistSetting(toolbarPosition, KEYS.SETTINGS_TOOLBAR_POSITION)
  persistSetting(pdfToolbarPosition, KEYS.SETTINGS_PDF_TOOLBAR_POSITION)
  persistSetting(navSidebarVisible, KEYS.SETTINGS_NAV_SIDEBAR)
  persistInWorkspace(navSidePanelOpen, KEYS.SETTINGS_NAV_SIDE_PANEL_OPEN)
  persistInWorkspace(navSidePanelRoute, KEYS.SETTINGS_NAV_SIDE_PANEL_ROUTE)
  persistInWorkspace(navSidePanelWidth, KEYS.SETTINGS_NAV_SIDE_PANEL_WIDTH)
  persistSetting(showRecentlyOpened, KEYS.SETTINGS_SHOW_RECENTLY_OPENED)
  persistSetting(showFrequentFolders, KEYS.SETTINGS_SHOW_FREQUENT_FOLDERS)
  persistSetting(selectionToolbarEnabled, KEYS.SETTINGS_SELECTION_TOOLBAR_ENABLED)
  persistSetting(keepScreenOnMode, KEYS.SETTINGS_KEEP_SCREEN_ON_MODE)
  persistSetting(keepScreenOnIdleMinutes, KEYS.SETTINGS_KEEP_SCREEN_ON_IDLE_MINUTES)
  persistSetting(keepScreenOnLastMode, KEYS.SETTINGS_KEEP_SCREEN_ON_LAST_MODE)
  persistSetting(keepScreenOnForAmount, KEYS.SETTINGS_KEEP_SCREEN_ON_FOR_AMOUNT)
  persistSetting(keepScreenOnForUnit, KEYS.SETTINGS_KEEP_SCREEN_ON_FOR_UNIT)
  persistSetting(fileSearchSortOrder, KEYS.SETTINGS_FILE_SEARCH_SORT_ORDER)
  persistSetting(errorReportSenderEmail, KEYS.SETTINGS_ERROR_REPORT_EMAIL)
  persistSetting(catalogRootOrder, KEYS.SETTINGS_CATALOG_ROOT_ORDER)
  persistInWorkspace(booksView, KEYS.SETTINGS_BOOKS_VIEW)
  persistInWorkspace(userSpaceView, KEYS.SETTINGS_USER_SPACE_VIEW)
  persistInWorkspace(fileExplorerLastPath, KEYS.SETTINGS_FILE_EXPLORER_LAST_PATH)
  persistInWorkspace(fileExplorerTreeWidth, KEYS.SETTINGS_FILE_EXPLORER_TREE_WIDTH)
  persistInWorkspace(fileExplorerTreeOpen, KEYS.SETTINGS_FILE_EXPLORER_TREE_OPEN)
  persistInWorkspace(fileExplorerView, KEYS.SETTINGS_FILE_EXPLORER_VIEW)
  persistInWorkspace(fileExplorerPreviewOpen, KEYS.SETTINGS_FILE_EXPLORER_PREVIEW_OPEN)
  persistInWorkspace(fileExplorerAsPage, KEYS.SETTINGS_FILE_EXPLORER_AS_PAGE)
  persistInWorkspace(fileExplorerPlace, KEYS.SETTINGS_FILE_EXPLORER_PLACE)
  persistInWorkspace(fileExplorerColumns, KEYS.SETTINGS_FILE_EXPLORER_COLUMNS)
  persistInWorkspace(fileExplorerSort, KEYS.SETTINGS_FILE_EXPLORER_SORT)
  persistInWorkspace(fileExplorerSearchFolder, KEYS.SETTINGS_FILE_EXPLORER_SEARCH_FOLDER)
  persistInWorkspace(homeView, KEYS.SETTINGS_HOME_VIEW)
  persistInWorkspace(websitesView, KEYS.SETTINGS_WEBSITES_VIEW)

  // ── Derived ───────────────────────────────────────────────────────────────

  /**
   * The three censoring settings bundled for censorDivineNames(). Every render
   * path reads this so they cannot drift apart, and so a render cache can key on
   * it — see the cache keys in useBookViewLineRenderer / useCommentaryRender.
   */
  const censorOptions = computed<CensorOptions>(() => ({
    mode: divineNameMode.value,
    elokim: elokimMode.value,
    otherNames: otherNamesSelected.value,
  }))

  /** Stable cache key for the censoring settings. */
  const censorCacheKey = computed(
    () => `${divineNameMode.value}:${elokimMode.value}:${[...otherNamesSelected.value].sort().join(',')}`,
  )

  // ── Actions ───────────────────────────────────────────────────────────────


  /**
   * Flip a set of word-link marker commentaries at once: all currently visible →
   * hide them all, otherwise show them all. The dropdown's select-all row and the
   * Ctrl+Shift+U shortcut share this, so the semantics can never drift apart.
   */
  function toggleWordLinkMarkers(bookIds: number[]) {
    if (!bookIds.length) return
    const hidden = new Set(hiddenWordLinkMarkerBookIds.value)
    const allVisible = bookIds.every((id) => !hidden.has(id))
    for (const id of bookIds) {
      if (allVisible) hidden.add(id)
      else hidden.delete(id)
    }
    hiddenWordLinkMarkerBookIds.value = [...hidden]
  }

  /** Ctrl+Shift+U: toggle all point markers of one book. No-op on books without markers,
   *  on schema-v1 DBs (empty target list), and on transient failures — including a
   *  dev service transport error, which rejects rather than resolving null. */
  async function toggleWordLinkMarkersForBook(bookId: number) {
    // The open view already asked for this book: its answer, not a second query.
    const targets = await wordLinkTargetsForOpenBook(bookId)
    if (!targets?.length) return
    toggleWordLinkMarkers([...new Set(targets.map((t) => t.targetBookId))])
  }

  /** The PDF paper choice: the theme filter, none (the pages' own colours) or a custom colour tinting the pages. */
  function setPdfPaper(paper: 'theme' | 'white' | string) {
    pdfPaperColor.value = paper === 'theme' || paper === 'white' ? '' : paper
    pdfPageFilters.value = paper === 'theme'
    document.documentElement.setAttribute('data-pdf-filters', pdfPageFilters.value ? 'true' : 'false')
    applyPdfPaperColor()
  }
  /** Where the page numbers show (the PDF and Pages views): mirrored on <html>, CSS draws them (pageNumberPlace.css). */
  function setPageNumberPlace(place: PageNumberPlace) {
    pageNumberPlace.value = place
    applyPageNumberPlace()
  }
  function setPageNumberHebrew(on: boolean) {
    pageNumberHebrew.value = on
    applyPageNumberPlace()
  }
  /** The Pages views bind it on their own host (PagedViewHost), a print on its own root. */
  function setPagesNumberPlace(place: PagesNumberPlace) {
    pagesNumberPlace.value = place
  }
  function applyPageNumberPlace() {
    document.documentElement.setAttribute('data-page-number-place', pageNumberPlace.value)
    document.documentElement.setAttribute('data-page-number-format', pageNumberHebrew.value ? 'hebrew' : 'arabic')
  }
  /** Mirrored on <html> (every window copies it): CSS drops the shadow around each PDF page (pdfReaderTheme.css). */
  function applyPdfFlatPages() {
    document.documentElement.setAttribute('data-pdf-flat-pages', pdfFlatPages.value ? 'true' : 'false')
  }
  /** Mirrored on <html> (every window copies it): CSS tints the page pictures from --pdf-paper-color. */
  function applyPdfPaperColor() {
    const root = document.documentElement
    if (pdfPaperColor.value) {
      root.setAttribute('data-pdf-paper', 'custom')
      root.style.setProperty('--pdf-paper-color', pdfPaperColor.value)
    } else {
      root.removeAttribute('data-pdf-paper')
      root.style.removeProperty('--pdf-paper-color')
    }
  }

  function completeSetup() {
    setupDone.value = true
    lsSet(KEYS.SETTINGS_SETUP_DONE, true)
  }

  function acceptMidotDisclaimer() {
    midotDisclaimerAccepted.value = true
    lsSet(KEYS.SETTINGS_MIDOT_DISCLAIMER, true)
  }

  function acceptTerms() {
    termsAccepted.value = true
    lsSet(KEYS.SETTINGS_TERMS_ACCEPTED, true)
  }

  /**
   * The title bar has taught the reader that its box opens. Called the first time
   * they click into it, and never unset - the hint has done its job for good.
   */
  function completeAddressBarHint() {
    if (addressBarHintDone.value) return
    addressBarHintDone.value = true
    lsSet(KEYS.SETTINGS_ADDRESS_BAR_HINT_DONE, true)
  }

  /**
   * Back to defaults, in memory and on disk. Returns a promise that resolves once
   * localStorage has actually been cleared — the clear has to wait for the persist
   * watchers to flush, so a caller that reloads the page immediately should await this
   * rather than race it.
   */
  async function reset() {
    divineNameMode.value = DEFAULTS.divineNameMode
    elokimMode.value = DEFAULTS.elokimMode
    otherNamesSelected.value = [...DEFAULTS.otherNamesSelected]
    cleanTextOptions.value = DEFAULTS.cleanTextOptions
    hiddenWordLinkMarkerBookIds.value = [...DEFAULTS.hiddenWordLinkMarkerBookIds]
    headerFont.value = DEFAULTS.headerFont
    textFont.value = DEFAULTS.textFont
    teamimTextFont.value = DEFAULTS.teamimTextFont
    fontSize.value = DEFAULTS.fontSize
    fontWeight.value = DEFAULTS.fontWeight
    headerFontWeight.value = DEFAULTS.headerFontWeight
    linePadding.value = DEFAULTS.linePadding
    fixedLineHeight.value = DEFAULTS.fixedLineHeight
    commentaryHeaderFont.value = DEFAULTS.commentaryHeaderFont
    commentaryTextFont.value = DEFAULTS.commentaryTextFont
    commentaryFontSize.value = DEFAULTS.commentaryFontSize
    commentaryFontWeight.value = DEFAULTS.commentaryFontWeight
    commentaryHeaderFontWeight.value = DEFAULTS.commentaryHeaderFontWeight
    commentaryLinePadding.value = DEFAULTS.commentaryLinePadding
    wordLinkTooltipFontSize.value = DEFAULTS.wordLinkTooltipFontSize
    appZoom.value = DEFAULTS.appZoom
    dictionaryZoom.value = DEFAULTS.dictionaryZoom
    dictionarySourceFilter.value = [...DEFAULTS.dictionarySourceFilter]
    tabsEnabled.value = DEFAULTS.tabsEnabled
    newTabPage.value = DEFAULTS.newTabPage
    pdfPageFilters.value = DEFAULTS.pdfPageFilters
    htmlPageFilters.value = DEFAULTS.htmlPageFilters
    pdfPaperColor.value = DEFAULTS.pdfPaperColor
    bookPaper.value = DEFAULTS.bookPaper
    pageNumberPlace.value = DEFAULTS.pageNumberPlace
    pageNumberHebrew.value = DEFAULTS.pageNumberHebrew
    pagesNumberPlace.value = DEFAULTS.pagesNumberPlace
    applyPageNumberPlace()
    resumeLastRead.value = DEFAULTS.resumeLastRead
    editionsOpenMode.value = DEFAULTS.editionsOpenMode
    relatedSplitView.value = DEFAULTS.relatedSplitView
    // Reset re-teaches the address bar: the key is not in PRESERVE_KEYS, so it is
    // cleared from disk, and the ref has to follow or the hint stays retired for the
    // life of the process. (Callers reload today, which would hide the mismatch.)
    addressBarHintDone.value = false
    showClock.value = DEFAULTS.showClock
    dateBarPinned.value = DEFAULTS.dateBarPinned
    defaultAutoSyncCommentary.value = DEFAULTS.defaultAutoSyncCommentary
    searchContextMarginWords.value = DEFAULTS.searchContextMarginWords
    searchSemantic.value = DEFAULTS.searchSemantic
    searchCombined.value = DEFAULTS.searchCombined
    searchHeadersOnly.value = DEFAULTS.searchHeadersOnly
    searchOpenInNewTab.value = DEFAULTS.searchOpenInNewTab
    searchMaxWordDistance.value = DEFAULTS.searchMaxWordDistance
    searchRequireOrdered.value = DEFAULTS.searchRequireOrdered
    searchExpandKetiv.value = DEFAULTS.searchExpandKetiv
    searchExpandInflections.value = DEFAULTS.searchExpandInflections
    searchExpandSynonyms.value = DEFAULTS.searchExpandSynonyms
    searchWildcardPrefix.value = DEFAULTS.searchWildcardPrefix
    searchWildcardSuffix.value = DEFAULTS.searchWildcardSuffix
    searchGrammarPrefix.value = DEFAULTS.searchGrammarPrefix
    searchGrammarSuffix.value = DEFAULTS.searchGrammarSuffix
    searchFuzzy.value = DEFAULTS.searchFuzzy
    readerSearchOptions.value = DEFAULTS.readerSearchOptions
    copyStripNikkud.value = DEFAULTS.copyStripNikkud
    copyStripTeamim.value = DEFAULTS.copyStripTeamim
    copyStripModernPunctuation.value = DEFAULTS.copyStripModernPunctuation
    fastDocViewIgnoreMargins.value = DEFAULTS.fastDocViewIgnoreMargins
    pdfFlatPages.value = DEFAULTS.pdfFlatPages
    fastDocViewFlatPages.value = DEFAULTS.fastDocViewFlatPages
    fastDocViewDefaultLook.value = DEFAULTS.fastDocViewDefaultLook
    fastDocViewFormatBar.value = DEFAULTS.fastDocViewFormatBar
    fastDocViewRibbonLayout.value = DEFAULTS.fastDocViewRibbonLayout
    fastDocViewAutoSave.value = DEFAULTS.fastDocViewAutoSave
    bookFlatPages.value = DEFAULTS.bookFlatPages
    copyJoinLines.value = DEFAULTS.copyJoinLines
    copySourcePosition.value = DEFAULTS.copySourcePosition
    copyWithNotes.value = DEFAULTS.copyWithNotes
    copyAsSourceWithQuotation.value = DEFAULTS.copyAsSourceWithQuotation
    hebrewBooksLocalFolder.value = DEFAULTS.hebrewBooksLocalFolder
    notebooksFolder.value = DEFAULTS.notebooksFolder
    hebrewBooksStorageChosen.value = DEFAULTS.hebrewBooksStorageChosen
    hebrewBooksFtsAsked.value = DEFAULTS.hebrewBooksFtsAsked
    userSpaceIndexLocationAsked.value = DEFAULTS.userSpaceIndexLocationAsked
    hebrewBooksOcrVariants.value = DEFAULTS.hebrewBooksOcrVariants
    hebrewBooksSearchEngine.value = DEFAULTS.hebrewBooksSearchEngine
    hebrewBooksDtExePath.value = DEFAULTS.hebrewBooksDtExePath
    hebrewBooksDtDataRoot.value = DEFAULTS.hebrewBooksDtDataRoot
    hebrewBooksDtOptions.value = DEFAULTS.hebrewBooksDtOptions
    linesContentMaxWidth.value = DEFAULTS.linesContentMaxWidth
    linesLayout.value = DEFAULTS.linesLayout
    pagesTextLayout.value = { ...DEFAULTS.pagesTextLayout }
    scrollbarsHidden.value = DEFAULTS.scrollbarsHidden
    toolbarVisible.value = DEFAULTS.toolbarVisible
    toolbarPosition.value = DEFAULTS.toolbarPosition
    pdfToolbarPosition.value = DEFAULTS.pdfToolbarPosition
    navSidebarVisible.value = DEFAULTS.navSidebarVisible
    navSidePanelOpen.value = false
    navSidePanelRoute.value = ''
    navSidePanelWidth.value = 0
    showRecentlyOpened.value = DEFAULTS.showRecentlyOpened
    showFrequentFolders.value = DEFAULTS.showFrequentFolders
    selectionToolbarEnabled.value = DEFAULTS.selectionToolbarEnabled
    keepScreenOnMode.value = DEFAULTS.keepScreenOnMode
    keepScreenOnIdleMinutes.value = DEFAULTS.keepScreenOnIdleMinutes
    keepScreenOnLastMode.value = DEFAULTS.keepScreenOnMode
    keepScreenOnUntil.value = null
    keepScreenOnForAmount.value = DEFAULTS.keepScreenOnForAmount
    keepScreenOnForUnit.value = DEFAULTS.keepScreenOnForUnit
    // Both of these have a persist watcher and a stored key, so leaving them out left the
    // key deleted while the ref kept the old value — memory and disk disagreeing until the
    // next reload.
    fileSearchSortOrder.value = DEFAULTS.fileSearchSortOrder
    errorReportSenderEmail.value = DEFAULTS.errorReportSenderEmail
    booksView.value = DEFAULTS.booksView
    catalogRootOrder.value = [...DEFAULTS.catalogRootOrder]
    userSpaceView.value = DEFAULTS.userSpaceView
    fileExplorerLastPath.value = ''
    fileExplorerTreeWidth.value = DEFAULTS.fileExplorerTreeWidth
    fileExplorerTreeOpen.value = true
    fileExplorerView.value = DEFAULTS.fileExplorerView
    fileExplorerPreviewOpen.value = false
    fileExplorerAsPage.value = false
    fileExplorerPlace.value = null
    fileExplorerColumns.value = {}
    fileExplorerSort.value = { by: 'name', descending: false }
    fileExplorerSearchFolder.value = false
    homeView.value = DEFAULTS.homeView
    websitesView.value = DEFAULTS.websitesView
    applyCSSVariables()
    // The persist watchers flush on nextTick, so clearing synchronously here would be
    // undone by them re-writing every key we just deleted. Clear once they have run.
    await nextTick()
    clearPersistedSettings()
    announceSharedChange('settings')
  }

  return {
    divineNameMode, elokimMode, otherNamesSelected, censorOptions, censorCacheKey,
    cleanTextFlags, cleanTextOptions, hiddenWordLinkMarkerBookIds, headerFont, textFont, teamimTextFont, fontSize, fontWeight, headerFontWeight, linePadding, fixedLineHeight,
    commentaryHeaderFont, commentaryTextFont, commentaryFontSize, commentaryFontWeight, commentaryHeaderFontWeight, commentaryLinePadding, wordLinkTooltipFontSize,
    appZoom, dictionaryZoom, dictionarySourceFilter, tabsEnabled, newTabPage, pdfPageFilters, htmlPageFilters, pdfPaperColor, bookPaper, pageNumberPlace, pageNumberHebrew, pagesNumberPlace, resumeLastRead, editionsOpenMode, relatedSplitView,
    showClock,
    dateBarPinned,
    toolbarVisible, toolbarPosition, pdfToolbarPosition,
    defaultAutoSyncCommentary, setupDone, termsAccepted, midotDisclaimerAccepted, addressBarHintDone, searchContextMarginWords, searchSemantic, searchCombined, searchHeadersOnly, searchOpenInNewTab,
    searchMaxWordDistance, searchRequireOrdered, searchExpandKetiv, searchExpandInflections, searchExpandSynonyms, searchWildcardPrefix, searchWildcardSuffix, searchGrammarPrefix, searchGrammarSuffix, searchFuzzy, readerSearchOptions,
    copyStripNikkud, copyStripTeamim, copyStripModernPunctuation, copyCleanFlags,
    fastDocViewIgnoreMargins,
    fastDocViewDefaultLook,
    pdfFlatPages, fastDocViewFlatPages, fastDocViewFormatBar, fastDocViewRibbonLayout, fastDocViewAutoSave, bookFlatPages,
    copyJoinLines,
    copySourcePosition,
    copyWithNotes,
    copyAsSourceWithQuotation,
    hebrewBooksLocalFolder,
    notebooksFolder,
    hebrewBooksStorageChosen,
    hebrewBooksFtsAsked,
    userSpaceIndexLocationAsked,
    hebrewBooksOcrVariants,
    hebrewBooksSearchEngine,
    hebrewBooksDtExePath,
    hebrewBooksDtDataRoot,
    hebrewBooksDtOptions,
    linesContentMaxWidth,
    linesLayout,
    pagesTextLayout,
    scrollbarsHidden,
    navSidebarVisible,
    getNavSidebarVisible,
    setNavSidebarVisible,
    navSidePanelOpen,
    navSidePanelRoute,
    navSidePanelWidth,
    showRecentlyOpened,
    showFrequentFolders,
    selectionToolbarEnabled,
    keepScreenOnMode,
    keepScreenOnIdleMinutes,
    keepScreenOnUntil,
    keepScreenOnForAmount,
    keepScreenOnForUnit,
    toggleKeepScreenOn,
    fileSearchSortOrder,
    errorReportSenderEmail,
    booksView,
    catalogRootOrder,
    userSpaceView,
    fileExplorerLastPath,
    fileExplorerTreeWidth,
    fileExplorerTreeOpen,
    fileExplorerView,
    fileExplorerPreviewOpen,
    fileExplorerAsPage,
    fileExplorerPlace,
    fileExplorerColumns,
    fileExplorerSort,
    fileExplorerSearchFolder,
    homeView,
    websitesView,
    init, toggleWordLinkMarkers, toggleWordLinkMarkersForBook,
    setPdfPaper, setPageNumberPlace, setPageNumberHebrew, setPagesNumberPlace, reset, completeSetup, acceptTerms, acceptMidotDisclaimer, completeAddressBarHint,
  }
})
  function normalizeNewTabPage(value: LegacyNewTabPage | null): NewTabPage | null {
    if (value === 'kezayit-search' || value === 'kitveihakodesh-search') return 'search'
    return value
  }

  // A stored value is whatever an older build wrote, not necessarily a BooksView.
  // Reject anything unrecognized, because the title bar indexes a record by this
  // value and would throw on an unknown key.
  function normalizeBooksView(value: string | null): BooksView | null {
    if (value === 'list' || value === 'cards' || value === 'tiles' || value === 'tree') return value
    return null
  }
