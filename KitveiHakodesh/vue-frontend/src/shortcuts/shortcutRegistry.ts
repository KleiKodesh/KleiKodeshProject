/**
 * RULE (user, 2026-12-28): the browsers' keys first. A new or changed shortcut takes the key browsers use for that
 * action, and a browser key is not given another meaning; Chromium's list is chrome/browser/ui/accelerator_table.cc.
 * In the text of an edited document Word's keys win. What WebView2 does with a key is tested, never assumed
 * (browser-keys-check.yml). Differences kept on purpose: Alt+Left / Right are swapped (right to left), Ctrl+J / K / U
 * and F1 open browser pages the app mostly has not, and Ctrl+Shift+W closes all tabs but never the window.
 *
 * Every keyboard shortcut of the app, in one list: id, where it acts, default combination(s),
 * label, and whether the user may change it. Order here is the order in Settings.
 *
 * Changeable rows: the handlers (useAppTitleBarShortcuts, useBookViewKeyboardShortcuts,
 * FastDocViewPage) ask the shortcuts store whether a keydown is that id - they never compare
 * key codes for them.
 *
 * `fixed` rows are listed, never re-bindable, and still matched by their own handlers. They
 * count in conflict checks exactly like changeable rows, so nothing can be put on top of them.
 * Fixed: keys the browser would take over if the app let go (Ctrl+F find bar, Ctrl+U
 * view-source, F7 caret browsing), list navigation (arrows, Enter, Space, F2/Delete), the copy
 * family, zoom, Ctrl+Tab (its hold-to-switch is driven by the native tab strip), and the PDF
 * view's keys (PDF.js's own set).
 */
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import { canSwitchTabMode, hasTabStrip } from '@/webview-host/tabMode'
import type { Combo } from './shortcutCombo'

/**
 * Where a shortcut acts - for conflict checks. `app` and `pane` act everywhere, so they clash
 * with everything; the rest are views never focused at the same moment, so one combination
 * may mean different things in two of them (Ctrl+J: commentaries in a book, notes in a document).
 */
export type ShortcutScope = 'app' | 'pane' | 'bookView' | 'docView' | 'docEditing' | 'pdfView' | 'searchResults' | 'workspaceList'

export type ShortcutGroup = 'tabs' | 'navigation' | 'quickNav' | 'widgets' | 'bookView' | 'documents' | 'textEditing' | 'pdf' | 'searchResults' | 'view'

export interface ShortcutDef {
  id: string
  group: ShortcutGroup
  scope: ShortcutScope
  /** Default combinations. A fixed row may list several, shown joined by "/". */
  defaults: readonly Combo[]
  /** Full i18n key of the row's text. */
  label: string
  fixed?: boolean
  /** False where the action does not exist now (this host, or single tab mode). Such a row is neither
   *  listed, matched nor counted in conflicts. */
  available?: () => boolean
}

const L = 'settings.shortcutsList.'
const P = 'pdfReader.'

/** Group headings in screen order: full i18n keys. */
export const SHORTCUT_GROUPS: ReadonlyArray<{ id: ShortcutGroup; label: string }> = [
  { id: 'tabs', label: L + 'tabManagement' },
  { id: 'navigation', label: L + 'navigation' },
  { id: 'quickNav', label: L + 'quickNavigation' },
  { id: 'widgets', label: 'layout.widgets.title' },
  { id: 'bookView', label: L + 'bookView' },
  { id: 'documents', label: L + 'documents' },
  { id: 'textEditing', label: L + 'textEditing' },
  { id: 'pdf', label: P + 'shortcuts.group' },
  { id: 'searchResults', label: L + 'searchResults' },
  { id: 'view', label: L + 'view' },
]

const native = hasNativeChromeTabs
/** The rows that close tabs where there are tabs, and pages of the one tab where there are not. */
const closeGroup = (): ShortcutGroup => (hasTabStrip() ? 'tabs' : 'navigation')

export const SHORTCUTS: readonly ShortcutDef[] = [
  // ── Tabs ── With a native strip Ctrl+W / Ctrl+Shift+W close tabs and Alt+W/X remove pages from the
  // tab's history; without one there is one tab by construction, so all of them remove pages.
  // Ctrl+Shift+W closes all tabs and leaves the window open; the page gets the key (browser-keys-check.yml, WebView2 158).
  // Without a strip (Word's pane) neither it nor Ctrl+F4 is a default: not tested there, and both are Word's own keys.
  { id: 'tabs.new', group: 'tabs', scope: 'pane', defaults: ['Ctrl+KeyT'], label: L + 'newTab', available: hasTabStrip },
  { id: 'windows.new', group: 'tabs', scope: 'pane', defaults: ['Ctrl+KeyN'], label: L + 'newWindow', available: () => native },
  // Tabs / single tab, in Word's pane and the dev browser. No browser has the action; Chromium's list leaves the key free.
  { id: 'tabs.mode', get group() { return closeGroup() }, scope: 'pane', defaults: ['Ctrl+Shift+KeyE'], label: L + 'toggleTabMode', available: () => canSwitchTabMode },
  // Browser keys: Ctrl+Shift+T reopens a closed tab, Ctrl+Shift+A lists the tabs (Chrome's tab search).
  { id: 'tabs.reopenClosed', group: 'tabs', scope: 'pane', defaults: ['Ctrl+Shift+KeyT'], label: L + 'reopenClosedTab', available: hasTabStrip },
  { id: 'tabs.list', group: 'tabs', scope: 'pane', defaults: ['Ctrl+Shift+KeyA'], label: L + 'openTabList', available: hasTabStrip },
  // Ctrl+1..8 that tab, Ctrl+9 the last, as in browsers (the app's pages are on Alt+1..9).
  { id: 'tabs.goTo', group: 'tabs', scope: 'app', defaults: ['Ctrl+Digit1', 'Ctrl+Digit9'], label: L + 'goToTabN', fixed: true, available: hasTabStrip },
  { id: 'tabs.next', group: 'tabs', scope: 'pane', defaults: ['Ctrl+PageDown'], label: L + 'nextTab', available: hasTabStrip },
  { id: 'tabs.previous', group: 'tabs', scope: 'pane', defaults: ['Ctrl+PageUp'], label: L + 'previousTab', available: hasTabStrip },
  // Chromium's IDC_MOVE_TAB_NEXT / PREVIOUS: one place, no wrapping.
  { id: 'tabs.moveNext', group: 'tabs', scope: 'pane', defaults: ['Ctrl+Shift+PageDown'], label: L + 'moveTabNext', available: hasTabStrip },
  { id: 'tabs.movePrevious', group: 'tabs', scope: 'pane', defaults: ['Ctrl+Shift+PageUp'], label: L + 'moveTabPrevious', available: hasTabStrip },
  { id: 'tabs.cycle', group: 'tabs', scope: 'pane', defaults: ['Ctrl+Tab'], label: L + 'nextTab', fixed: true, available: hasTabStrip },
  { id: 'tabs.cycleBack', group: 'tabs', scope: 'pane', defaults: ['Ctrl+Shift+Tab'], label: L + 'previousTab', fixed: true, available: hasTabStrip },
  { id: 'tabs.close', get group() { return closeGroup() }, scope: 'pane', defaults: native ? ['Ctrl+KeyW', 'Ctrl+F4'] : ['Ctrl+KeyW'], get label() { return L + (hasTabStrip() ? 'closeTab' : 'closeCurrentPage') } },
  { id: 'tabs.closeAll', get group() { return closeGroup() }, scope: 'pane', defaults: native ? ['Ctrl+Shift+KeyW', 'Ctrl+Shift+KeyX'] : ['Ctrl+Shift+KeyX'], get label() { return L + (hasTabStrip() ? 'closeAllTabs' : 'closeAllPages') } },
  { id: 'pages.close', get group() { return closeGroup() }, scope: 'pane', defaults: ['Alt+KeyW'], label: L + 'closeCurrentPage' },
  { id: 'pages.closeAll', get group() { return closeGroup() }, scope: 'pane', defaults: ['Alt+KeyX'], label: L + 'closeAllPages' },

  // ── Navigation ── RTL: back is the RIGHT arrow, matching the title-bar buttons.
  { id: 'nav.addressBar', group: 'navigation', scope: 'pane', defaults: ['Ctrl+KeyL', 'Ctrl+KeyE'], label: L + 'focusTheSearchBar' },
  { id: 'nav.back', group: 'navigation', scope: 'pane', defaults: ['Alt+ArrowRight'], label: L + 'goBackInHistory' },
  { id: 'nav.forward', group: 'navigation', scope: 'pane', defaults: ['Alt+ArrowLeft'], label: L + 'goForwardInHistory' },
  { id: 'nav.historyBack', group: 'navigation', scope: 'pane', defaults: ['Ctrl+Tab'], label: L + 'goBackInHistory', fixed: true, available: () => !hasTabStrip() },
  { id: 'nav.historyForward', group: 'navigation', scope: 'pane', defaults: ['Ctrl+Shift+Tab'], label: L + 'goForwardInHistory', fixed: true, available: () => !hasTabStrip() },
  // Chromium's IDC_SHOW_HISTORY. In a notebook's text the key is Replace (doc.replace), as in Word.
  { id: 'nav.history', group: 'navigation', scope: 'pane', defaults: ['Ctrl+KeyH'], label: L + 'openHistory' },
  { id: 'nav.home', group: 'navigation', scope: 'pane', defaults: ['Alt+Home'], label: L + 'goToHomePage' },
  { id: 'nav.mainMenu', group: 'navigation', scope: 'pane', defaults: ['Ctrl+KeyM'], label: L + 'openMainMenu' },
  { id: 'nav.sidebar', group: 'navigation', scope: 'pane', defaults: ['Ctrl+Shift+KeyM'], label: L + 'showHideSidebar' },
  { id: 'nav.workspaces', group: 'navigation', scope: 'pane', defaults: ['F8'], label: L + 'openWorkspaces' },
  { id: 'workspaces.rename', group: 'navigation', scope: 'workspaceList', defaults: ['F2'], label: L + 'renameWorkspaceInList', fixed: true },
  { id: 'workspaces.delete', group: 'navigation', scope: 'workspaceList', defaults: ['Delete'], label: L + 'deleteWorkspaceInList', fixed: true },
  { id: 'view.theme', group: 'navigation', scope: 'pane', defaults: ['Ctrl+Shift+KeyL'], label: L + 'toggleTheme' },

  // ── Quick navigation (each in a new tab, useAppNavigation) ── Alt+digit: Ctrl+digit is the tabs'.
  { id: 'go.catalog', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit1'], label: L + 'bookCatalog' },
  { id: 'go.search', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit2'], label: L + 'search' },
  { id: 'go.hebrewBooks', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit3'], label: L + 'hebrewbooks' },
  { id: 'go.hebrewBooksSearch', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit8'], label: L + 'hebrewBooksSearch' },
  { id: 'go.openFile', group: 'quickNav', scope: 'pane', defaults: ['Ctrl+KeyO', 'Alt+Digit4'], label: L + 'openFile' },
  { id: 'go.fileSearch', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit5'], label: L + 'fileSearch' },
  { id: 'go.userSpace', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit6'], label: L + 'userSpace' },
  { id: 'go.userSpaceSearch', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit7'], label: L + 'userSpaceSearch' },
  { id: 'go.websites', group: 'quickNav', scope: 'pane', defaults: ['Alt+Digit9'], label: L + 'websites' },
  // Fixed: unbound, Ctrl+U would be view-source.
  { id: 'go.userSpaceU', group: 'quickNav', scope: 'pane', defaults: ['Ctrl+KeyU'], label: L + 'userSpace', fixed: true },
  { id: 'go.settings', group: 'quickNav', scope: 'pane', defaults: ['F1'], label: L + 'settings' },

  // ── Widgets & tools (ids = the widget ids in widgetItems.ts) ──
  { id: 'widget.dict', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit1'], label: 'layout.nav.dict.label' },
  { id: 'widget.calendar', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit2'], label: 'layout.nav.calendar.label' },
  { id: 'widget.ruler', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit3'], label: 'layout.nav.ruler.label' },
  { id: 'widget.worldClock', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit4'], label: 'layout.widgets.worldClock.label' },
  { id: 'widget.zmanim', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit5'], label: 'layout.widgets.zmanim.label' },
  { id: 'widget.learning', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit6'], label: 'layout.widgets.learning.label' },
  { id: 'widget.keepScreenOn', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit7'], label: 'settings.keepScreenOn.label' },
  { id: 'widget.biographies', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit8'], label: 'layout.widgets.biographies.label' },
  { id: 'widget.annotations', group: 'widgets', scope: 'app', defaults: ['Ctrl+Shift+Digit9'], label: 'layout.widgets.annotations.label' },

  // ── Book view ──
  { id: 'book.commentaryBottom', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+KeyJ'], label: L + 'showHideCommentariesBelow' },
  { id: 'book.commentaryRight', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+Shift+KeyJ'], label: L + 'showHideCommentariesOnTheRight' },
  { id: 'book.commentaryLeft', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+Alt+KeyJ'], label: L + 'showHideCommentariesOnTheLeft' },
  { id: 'book.toc', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+KeyK'], label: L + 'showHideTableOfContents' },
  { id: 'book.searchPanel', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+Shift+KeyK'], label: L + 'showSearchResultsPanel' },
  { id: 'book.search', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+KeyF'], label: L + 'search', fixed: true },
  { id: 'book.findNext', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+KeyG', 'F3'], label: L + 'findNextMatch' },
  { id: 'book.findPrevious', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+Shift+KeyG', 'Shift+F3'], label: L + 'findPreviousMatch' },
  // RTL: Left = next.
  { id: 'book.nextSection', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+ArrowLeft'], label: L + 'nextSection', fixed: true },
  { id: 'book.previousSection', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+ArrowRight'], label: L + 'previousSection', fixed: true },
  { id: 'book.nextPage', group: 'bookView', scope: 'bookView', defaults: ['ArrowLeft'], label: L + 'nextPageInPagesView', fixed: true },
  { id: 'book.previousPage', group: 'bookView', scope: 'bookView', defaults: ['ArrowRight'], label: L + 'previousPageInPagesView', fixed: true },
  { id: 'book.nextLine', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+ArrowDown'], label: L + 'nextLine', fixed: true },
  { id: 'book.previousLine', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+ArrowUp'], label: L + 'previousLine', fixed: true },
  { id: 'book.selectLine', group: 'bookView', scope: 'bookView', defaults: ['Enter'], label: L + 'selectLineAtCaret', fixed: true },
  // The panel toolbar's up / down buttons (CommentaryHeaderNav), only while the focus is in that panel. Chromium's list leaves both keys free.
  { id: 'book.nextCommentary', group: 'bookView', scope: 'bookView', defaults: ['Alt+ArrowDown'], label: L + 'nextCommentary' },
  { id: 'book.previousCommentary', group: 'bookView', scope: 'bookView', defaults: ['Alt+ArrowUp'], label: L + 'previousCommentary' },
  { id: 'book.markers', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+Shift+KeyU'], label: L + 'showHideCommentaryMarkers' },
  { id: 'book.cleanText', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+Shift+KeyD'], label: L + 'removeRestoreVowelsAndCantillation' },
  { id: 'book.bookmark', group: 'bookView', scope: 'bookView', defaults: ['Ctrl+KeyD'], label: L + 'createBookmark' },

  // ── Documents (FastDocView: Word, RTF, text and web-archive files) ──
  { id: 'doc.notes', group: 'documents', scope: 'docView', defaults: ['Ctrl+KeyJ'], label: L + 'showHideNotesPane' },
  { id: 'doc.closeNotes', group: 'documents', scope: 'docView', defaults: ['Escape'], label: L + 'closeNotesPane', fixed: true },
  { id: 'doc.toc', group: 'documents', scope: 'docView', defaults: ['Ctrl+KeyK'], label: L + 'showHideTableOfContents' },
  { id: 'doc.searchPanel', group: 'documents', scope: 'docView', defaults: ['Ctrl+Shift+KeyK'], label: L + 'showSearchResultsPanel' },
  { id: 'doc.search', group: 'documents', scope: 'docView', defaults: ['Ctrl+KeyF'], label: L + 'searchInDocument', fixed: true },
  { id: 'doc.findNext', group: 'documents', scope: 'docView', defaults: ['Ctrl+KeyG', 'F3'], label: L + 'findNextMatch' },
  { id: 'doc.findPrevious', group: 'documents', scope: 'docView', defaults: ['Ctrl+Shift+KeyG', 'Shift+F3'], label: L + 'findPreviousMatch' },
  { id: 'doc.nextHeading', group: 'documents', scope: 'docView', defaults: ['Ctrl+ArrowLeft'], label: L + 'nextHeading', fixed: true },
  { id: 'doc.previousHeading', group: 'documents', scope: 'docView', defaults: ['Ctrl+ArrowRight'], label: L + 'previousHeading', fixed: true },
  { id: 'doc.nextPage', group: 'documents', scope: 'docView', defaults: ['ArrowLeft'], label: L + 'nextPageInPagesView', fixed: true },
  { id: 'doc.previousPage', group: 'documents', scope: 'docView', defaults: ['ArrowRight'], label: L + 'previousPageInPagesView', fixed: true },
  { id: 'doc.copyIntoWord', group: 'documents', scope: 'docView', defaults: ['Ctrl+Shift+KeyV'], label: L + 'copyIntoWord', fixed: true },
  { id: 'doc.copyToSearch', group: 'documents', scope: 'docView', defaults: ['Ctrl+Shift+KeyC'], label: L + 'copyToLibrarySearch', fixed: true },
  { id: 'doc.cleanText', group: 'documents', scope: 'docView', defaults: ['Ctrl+Shift+KeyD'], label: L + 'removeRestoreVowelsAndCantillation' },

  // ── Text editing (a notebook, the caret in its text; useFastDocViewFormatting) ── As in Word. Matched on the text
  // only, so while typing they sit on top of the app's keys on the same combination (Ctrl+B toolbar, Ctrl+U user space);
  // those default pairs are meant (reset keeps them), a new binding onto an app key warns in Settings.
  { id: 'doc.format.bold', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyB'], label: L + 'formatBold' },
  { id: 'doc.format.italic', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyI'], label: L + 'formatItalic' },
  { id: 'doc.format.underline', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyU'], label: L + 'formatUnderline' },
  { id: 'doc.format.heading1', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+Digit1'], label: L + 'formatHeading1' },
  { id: 'doc.format.heading2', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+Digit2'], label: L + 'formatHeading2' },
  { id: 'doc.format.heading3', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+Digit3'], label: L + 'formatHeading3' },
  { id: 'doc.format.normal', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+Digit0', 'Ctrl+Shift+KeyN'], label: L + 'formatNormal' },
  // Word's Ctrl+Space: the selection's direct character formatting removed (a caret: what is typed next comes plain)
  { id: 'doc.clearFormatting', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Space'], label: L + 'clearCharacterFormatting' },
  // Home > Font and paragraph (ribbon/groups/TextGroup.vue), Word's keys: grow / shrink font, change case (Shift+F3 cycles), sub / superscript, Font dialog
  { id: 'doc.format.growFont', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+Period'], label: L + 'growFont' },
  { id: 'doc.format.shrinkFont', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+Comma'], label: L + 'shrinkFont' },
  { id: 'doc.format.changeCase', group: 'textEditing', scope: 'docEditing', defaults: ['Shift+F3'], label: L + 'changeCase' },
  { id: 'doc.format.subscript', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Equal'], label: L + 'subscript' },
  { id: 'doc.format.superscript', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+Equal'], label: L + 'superscript' },
  { id: 'doc.format.fontDialog', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyD'], label: L + 'fontDialog' },
  // Find / replace in the notebook (useVsCodeFind): over the reader's Ctrl+F, and over the history's Ctrl+H while editing.
  { id: 'doc.find', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyF'], label: L + 'findInNotebook' },
  { id: 'doc.replace', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyH'], label: L + 'replaceInNotebook' },
  // VS Code's find keys. All but F3 / Ctrl+G / Ctrl+F3 only while the find bar shows: then Shift+F3 is "previous" (else Word's change case), Ctrl+Shift+1 "replace" (else the dictionary)
  { id: 'doc.find.next', group: 'textEditing', scope: 'docEditing', defaults: ['F3', 'Ctrl+KeyG'], label: L + 'findNextMatch' },
  { id: 'doc.find.previous', group: 'textEditing', scope: 'docEditing', defaults: ['Shift+F3', 'Ctrl+Shift+KeyG'], label: L + 'findPreviousMatch' },
  { id: 'doc.find.nextSelection', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+F3'], label: L + 'findNextSelection' },
  { id: 'doc.find.previousSelection', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+F3'], label: L + 'findPreviousSelection' },
  { id: 'doc.find.matchCase', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+KeyC'], label: L + 'findMatchCase' },
  { id: 'doc.find.wholeWord', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+KeyW'], label: L + 'findWholeWord' },
  { id: 'doc.find.regex', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+KeyR'], label: L + 'findRegex' },
  { id: 'doc.find.preserveCase', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+KeyP'], label: L + 'replacePreserveCase' },
  { id: 'doc.find.replaceOne', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+Digit1'], label: L + 'replaceOneMatch' },
  { id: 'doc.find.replaceAll', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+Enter'], label: L + 'replaceAllMatches' },
  // Library-quote autocomplete (useFastDocViewInlineCompletion), VS Code's inline suggestion keys: only while grey text shows
  { id: 'doc.inlineSuggest.accept', group: 'textEditing', scope: 'docEditing', defaults: ['Tab'], label: L + 'inlineSuggestAccept' },
  { id: 'doc.inlineSuggest.acceptWord', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+ArrowRight'], label: L + 'inlineSuggestAcceptWord' },
  { id: 'doc.inlineSuggest.hide', group: 'textEditing', scope: 'docEditing', defaults: ['Escape'], label: L + 'inlineSuggestHide' },
  // More > Clipboard (useFastDocViewClipboard): cut / copy / paste are the browser's events, intercepted (the page never
  // pastes by itself); paste options = VS Code's editor.changePasteType (Ctrl+.) - a lone Ctrl after a paste opens them too, as Word
  { id: 'doc.cut', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyX', 'Shift+Delete'], label: L + 'clipboardCut', fixed: true },
  { id: 'doc.copy', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyC', 'Ctrl+Insert'], label: L + 'clipboardCopy', fixed: true },
  { id: 'doc.paste', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyV', 'Shift+Insert'], label: L + 'clipboardPaste', fixed: true },
  { id: 'doc.pasteOptions', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Period'], label: L + 'pasteOptions' },
  // Word's Format Painter keys: copy the formatting at the selection / apply it to the selection
  { id: 'doc.copyFormat', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+KeyC'], label: L + 'copyFormatting' },
  { id: 'doc.pasteFormat', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+KeyV'], label: L + 'pasteFormatting' },
  // Insert footnote at the caret, Word's key (FastDocViewPage: the typing goes on in the new note).
  { id: 'doc.insertFootnote', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+KeyF'], label: L + 'insertFootnote' },
  // Insert endnote at the caret, Word's key (typed in the same way).
  { id: 'doc.insertEndnote', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Alt+KeyD'], label: L + 'insertEndnote' },
  // In a header or footer typed in, Word's keys: a page number, the date, the time, linked to the section before (FastDocViewPage)
  // LibreOffice's To Header / To Footer (Ctrl+PageUp / PageDown there: the tabs' keys here, so none; the user may set one)
  { id: 'doc.header.toHeader', group: 'textEditing', scope: 'docEditing', defaults: [], label: L + 'toHeader' },
  { id: 'doc.header.toFooter', group: 'textEditing', scope: 'docEditing', defaults: [], label: L + 'toFooter' },
  { id: 'doc.header.pageNumber', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+Shift+KeyP'], label: L + 'headerPageNumber' },
  { id: 'doc.header.date', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+Shift+KeyD'], label: L + 'headerDate' },
  { id: 'doc.header.time', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+Shift+KeyT'], label: L + 'headerTime' },
  { id: 'doc.header.link', group: 'textEditing', scope: 'docEditing', defaults: ['Alt+Shift+KeyR'], label: L + 'headerLink' },
  // The paragraph controls (useFastDocViewParagraph), Word's keys: alignment (visual, as Word's buttons), indent, show / hide marks
  { id: 'doc.para.alignLeft', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyL'], label: L + 'paraAlignLeft' },
  { id: 'doc.para.alignCenter', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyE'], label: L + 'paraAlignCenter' },
  { id: 'doc.para.alignRight', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyR'], label: L + 'paraAlignRight' },
  { id: 'doc.para.justify', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyJ'], label: L + 'paraJustify' },
  { id: 'doc.para.indent', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+KeyM'], label: L + 'paraIndent' },
  { id: 'doc.para.outdent', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+KeyM'], label: L + 'paraOutdent' },
  { id: 'doc.para.showMarks', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+Shift+Digit8'], label: L + 'paraShowMarks' },
  // paragraph direction: Ctrl with one Shift key, released (Word's) - a modifier alone, so fixed (matched in useFastDocViewParagraph)
  { id: 'doc.para.rtl', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+ShiftRight'], label: L + 'paraRtl', fixed: true },
  { id: 'doc.para.ltr', group: 'textEditing', scope: 'docEditing', defaults: ['Ctrl+ShiftLeft'], label: L + 'paraLtr', fixed: true },

  // ── PDF files: PDF.js's own keys plus the app's copy keys (usePdfReaderShortcuts) - fixed ──
  { id: 'pdf.find', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyF'], label: L + 'searchInDocument', fixed: true },
  { id: 'pdf.findNext', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyG', 'F3', 'Ctrl+Shift+KeyG', 'Shift+F3'], label: P + 'shortcuts.findNextPrev', fixed: true },
  { id: 'pdf.history', group: 'pdf', scope: 'pdfView', defaults: ['Alt+ArrowRight', 'Alt+ArrowLeft'], label: P + 'shortcuts.history', fixed: true },
  // Panels: the book view's keys (Ctrl+K contents, Ctrl+Shift+K search results, Ctrl+J comments).
  { id: 'pdf.toc', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyK'], label: L + 'showHideTableOfContents', fixed: true },
  { id: 'pdf.searchPanel', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Shift+KeyK'], label: L + 'showSearchResultsPanel', fixed: true },
  { id: 'pdf.comments', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyJ'], label: P + 'shortcuts.comments', fixed: true },
  { id: 'pdf.nextHeading', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+ArrowLeft'], label: L + 'nextHeading', fixed: true },
  { id: 'pdf.previousHeading', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+ArrowRight'], label: L + 'previousHeading', fixed: true },
  { id: 'pdf.nextPage', group: 'pdf', scope: 'pdfView', defaults: ['KeyN', 'KeyJ', 'ArrowRight'], label: P + 'nextPage', fixed: true },
  { id: 'pdf.prevPage', group: 'pdf', scope: 'pdfView', defaults: ['KeyP', 'KeyK', 'ArrowLeft'], label: P + 'prevPage', fixed: true },
  { id: 'pdf.firstPage', group: 'pdf', scope: 'pdfView', defaults: ['Home', 'Ctrl+ArrowUp'], label: P + 'firstPage', fixed: true },
  { id: 'pdf.lastPage', group: 'pdf', scope: 'pdfView', defaults: ['End', 'Ctrl+ArrowDown'], label: P + 'lastPage', fixed: true },
  { id: 'pdf.goToPage', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Alt+KeyG'], label: P + 'shortcuts.goToPageNumber', fixed: true },
  { id: 'pdf.rotateRight', group: 'pdf', scope: 'pdfView', defaults: ['KeyR'], label: P + 'rotateRight', fixed: true },
  { id: 'pdf.rotateLeft', group: 'pdf', scope: 'pdfView', defaults: ['Shift+KeyR'], label: P + 'rotateLeft', fixed: true },
  { id: 'pdf.hand', group: 'pdf', scope: 'pdfView', defaults: ['KeyH'], label: P + 'handTool', fixed: true },
  { id: 'pdf.select', group: 'pdf', scope: 'pdfView', defaults: ['KeyS'], label: P + 'selectTool', fixed: true },
  { id: 'pdf.presentation', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Alt+KeyP'], label: P + 'presentation', fixed: true },
  { id: 'pdf.print', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyP'], label: P + 'shortcuts.print', fixed: true },
  { id: 'pdf.save', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyS'], label: P + 'shortcuts.save', fixed: true },
  { id: 'pdf.saveAs', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Shift+KeyS'], label: P + 'shortcuts.saveAs', fixed: true },
  { id: 'pdf.zoom', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Equal', 'Ctrl+Minus'], label: P + 'shortcuts.zoom', fixed: true },
  { id: 'pdf.fitWidth', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Digit0'], label: P + 'fitWidth', fixed: true },
  { id: 'pdf.cycleFit', group: 'pdf', scope: 'pdfView', defaults: ['KeyF'], label: P + 'shortcuts.cycleFit', fixed: true },
  { id: 'pdf.cycleScroll', group: 'pdf', scope: 'pdfView', defaults: ['KeyV'], label: P + 'shortcuts.cycleScroll', fixed: true },
  { id: 'pdf.cycleSpread', group: 'pdf', scope: 'pdfView', defaults: ['KeyD'], label: P + 'shortcuts.cycleSpread', fixed: true },
  { id: 'pdf.edit', group: 'pdf', scope: 'pdfView', defaults: ['KeyE'], label: P + 'toggleEdit', fixed: true },
  { id: 'pdf.editTools', group: 'pdf', scope: 'pdfView', defaults: ['Alt+KeyH', 'Alt+KeyT', 'Alt+KeyD', 'Alt+KeyI', 'Alt+KeyG'], label: P + 'shortcuts.editTools', fixed: true },
  { id: 'pdf.undoRedo', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyZ', 'Ctrl+KeyY'], label: P + 'shortcuts.undoRedo', fixed: true },
  { id: 'pdf.note', group: 'pdf', scope: 'pdfView', defaults: ['Alt+KeyN'], label: P + 'notes.tool', fixed: true },
  { id: 'pdf.noteBox', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Enter', 'Escape'], label: P + 'shortcuts.noteBox', fixed: true },
  { id: 'pdf.ocr', group: 'pdf', scope: 'pdfView', defaults: ['KeyO'], label: P + 'ocr', fixed: true },
  { id: 'pdf.ocrScript', group: 'pdf', scope: 'pdfView', defaults: ['Alt+KeyS'], label: P + 'shortcuts.ocrScript', fixed: true },
  { id: 'pdf.ocrForce', group: 'pdf', scope: 'pdfView', defaults: ['Alt+KeyF'], label: 'pdfViewer.ocr.forceTitle', fixed: true },
  { id: 'pdf.closeBar', group: 'pdf', scope: 'pdfView', defaults: ['Escape'], label: P + 'shortcuts.closeBar', fixed: true },
  { id: 'pdf.bookmark', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyD'], label: P + 'panel.addBookmark', fixed: true },
  { id: 'pdf.organizer', group: 'pdf', scope: 'pdfView', defaults: ['KeyG'], label: 'pdfOrganizer.toggle', fixed: true },
  { id: 'pdf.pageManage', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+KeyC', 'Ctrl+KeyX', 'Delete'], label: P + 'shortcuts.pageManage', fixed: true },
  { id: 'pdf.properties', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Shift+KeyD'], label: P + 'properties', fixed: true },
  { id: 'pdf.copyIntoWord', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Shift+KeyV'], label: L + 'copyIntoWord', fixed: true },
  { id: 'pdf.copyToSearch', group: 'pdf', scope: 'pdfView', defaults: ['Ctrl+Shift+KeyC'], label: L + 'copyToLibrarySearch', fixed: true },

  // ── Full-text search results (list navigation) ──
  { id: 'results.move', group: 'searchResults', scope: 'searchResults', defaults: ['ArrowUp', 'ArrowDown'], label: L + 'moveBetweenResults', fixed: true },
  { id: 'results.open', group: 'searchResults', scope: 'searchResults', defaults: ['Enter'], label: L + 'openResult', fixed: true },
  { id: 'results.openInNewTab', group: 'searchResults', scope: 'searchResults', defaults: ['Ctrl+Enter'], label: L + 'openResultInNewTab', fixed: true },
  { id: 'results.preview', group: 'searchResults', scope: 'searchResults', defaults: ['Space'], label: L + 'toggleResultPreview', fixed: true },

  // ── View ──
  // One toolbar toggle for every reader: book view, documents and PDF.
  { id: 'view.toolbar', group: 'view', scope: 'pane', defaults: ['Ctrl+KeyB'], label: L + 'showHideToolbar' },
  { id: 'view.zoomIn', group: 'view', scope: 'pane', defaults: ['Ctrl+Equal'], label: L + 'zoomIn', fixed: true },
  { id: 'view.zoomOut', group: 'view', scope: 'pane', defaults: ['Ctrl+Minus'], label: L + 'zoomOut', fixed: true },
  { id: 'view.zoomReset', group: 'view', scope: 'pane', defaults: ['Ctrl+Digit0'], label: L + 'resetZoom', fixed: true },
  // Beside reading mode's F9 (all bars); Chromium's list leaves the key free. Not Ctrl+Alt: that is AltGr, which types.
  { id: 'view.appBar', group: 'view', scope: 'pane', defaults: ['Shift+F9'], label: L + 'showHideAppBar' },
  { id: 'view.splitView', group: 'view', scope: 'pane', defaults: ['Ctrl+Backslash'], label: L + 'toggleSplitView' },
  { id: 'view.scrollbars', group: 'view', scope: 'app', defaults: ['Ctrl+Shift+KeyH'], label: L + 'showHideScrollbars' },
  { id: 'view.readingMode', group: 'view', scope: 'app', defaults: ['F9'], label: L + 'readingModeHideShowAllBarsAndScrollbars' },
  { id: 'view.keepScreenOn', group: 'view', scope: 'app', defaults: ['F4'], label: L + 'keepScreenOn' },
  { id: 'view.fullscreen', group: 'view', scope: 'app', defaults: ['F11', 'Ctrl+Shift+KeyF'], label: L + 'fullScreen' },
  // Chromium's own caret browsing: the app never sees an action for it.
  { id: 'view.caretBrowsing', group: 'view', scope: 'app', defaults: ['F7'], label: L + 'caretBrowsingForNavigationAndSelection', fixed: true },
]

export const isActiveShortcut = (def: ShortcutDef): boolean => def.available?.() ?? true

/** The rows that exist now: it changes when the reader turns tabs on or off. */
export const activeShortcuts = (): readonly ShortcutDef[] => SHORTCUTS.filter(isActiveShortcut)

/** Every row, the ones that do not exist now too (isActiveShortcut). */
export const SHORTCUTS_BY_ID: ReadonlyMap<string, ShortcutDef> = new Map(SHORTCUTS.map((d) => [d.id, d]))

/** True when a combination in scope `a` and the same one in scope `b` would collide. */
export function scopesOverlap(a: ShortcutScope, b: ShortcutScope): boolean {
  // Text-editing keys win over app keys while the caret is in a notebook's text (as Word's), but Settings still warns
  // when one is put on an app key (saving moves the key, as any conflict); the default pairs are exempt (conflictsFor).
  if (a === 'docEditing' || b === 'docEditing') return a === b || a === 'docView' || b === 'docView' || a === 'app' || a === 'pane' || b === 'app' || b === 'pane'
  return a === b || a === 'app' || a === 'pane' || b === 'app' || b === 'pane'
}
