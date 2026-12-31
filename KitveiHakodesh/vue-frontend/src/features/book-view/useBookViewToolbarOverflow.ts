import type { ComputedRef, Ref } from 'vue'
import {
  keysToCollapse as keysToCollapseGeneric,
  TOOLBAR_BUTTON_SIZE,
} from '@/composables/useToolbarOverflow'
import { useGroupedToolbar, itemWidth, type GroupedToolbarItem } from '@/composables/useGroupedToolbar'

/* The book-view toolbar's collapsible controls. The fit arithmetic itself is shared
   (composables/useToolbarOverflow.ts); this file names the controls and their widths. */

/**
 * A split button (ToolbarSplitDropdown) takes its main button plus the chevron (14px), its two separator borders (1px each) and
 * their padding (2px each). It is one pair: both halves always stay together.
 */
export const SPLIT_BUTTON_WIDTH_IN_BUTTONS = 1 + (14 + 2 * 1 + 2 * 2) / TOOLBAR_BUTTON_SIZE
/**
 * Every control on the toolbar, in the order it collapses - the FIRST key here is the first
 * to go. No control is pinned: a pane narrow enough loses all of them into the flyout, the
 * most essential last.
 *
 * Worst-first: reference panels about the book (versions, marker filter), then one-off
 * actions and settings (export, scanned editions, related books, clean text,
 * zoom), then the panel toggles, and last what reading itself runs on - bookmarks, search,
 * section navigation and the TOC.
 *
 * Every dropdown among them becomes a row with a submenu arrow in the "more" menu (its
 * moreMenuRow, useToolbarMoreMenu), like the PDF toolbar's.
 *
 * Keys are internal names rather than labels, because none of these are destinations - the
 * flyout renders each one's face and the toolbar dispatches its action.
 */
export const TOOLBAR_OVERFLOW_ORDER = [
  'versions',
  'word-link-markers',
  'book-info',
  'export-to-word',
  'print',
  'read-aloud',
  'hebrewbooks-editions',
  'related-books',
  'clean-text',
  'font-settings',
  'pages-text-layout',
  'pages-paper',
  'pages-fit',
  'lines-layout',
  'pages-view',
  'zoom',
  'page-box',
  'side-commentaries',
  'bottom-commentary',
  'search',
  'section-jump',
  'line-step',
  'toc',
] as const

/**
 * The order for a book with a scan on this computer: its button opens the scan in one click, so
 * it stays on the bar longer - up to the commentary panels, search and navigation.
 */
export const TOOLBAR_OVERFLOW_ORDER_WITH_SCAN: readonly ToolbarOverflowKey[] = TOOLBAR_OVERFLOW_ORDER.flatMap(
  (key): ToolbarOverflowKey[] =>
    key === 'hebrewbooks-editions' ? [] : key === 'side-commentaries' ? ['hebrewbooks-editions', key] : [key],
)

export type ToolbarOverflowKey = (typeof TOOLBAR_OVERFLOW_ORDER)[number]

/**
 * The toolbar's controls in the order it shows them, grouped and placed in zones as the PDF
 * toolbar's (useGroupedToolbar): reading navigation at the start (right, RTL); search, the
 * text's display and the commentary panels in the centre; the book's references and tools at the end (left).
 * The "more" flyout lists its rows in this order, a separator between groups.
 */
export const TOOLBAR_ITEMS: readonly GroupedToolbarItem<ToolbarOverflowKey>[] = [
  // START (as the PDF's): the side panel, the panels around the text, how the text looks.
  { key: 'toc', group: 'panels', zone: 'start' },
  { key: 'side-commentaries', group: 'commentary', zone: 'start', width: 2 },
  { key: 'bottom-commentary', group: 'commentary', zone: 'start' },
  // CENTRE: first / previous / next / last, then search, then zoom.
  { key: 'section-jump', group: 'navigation', zone: 'center', width: 2 },
  { key: 'line-step', group: 'navigation', zone: 'center', width: 2 },
  // the Pages view's page box (as the PDF toolbar's "27 / 112", about 78px)
  { key: 'page-box', group: 'navigation', zone: 'center', width: 78 / TOOLBAR_BUTTON_SIZE },
  { key: 'search', group: 'search', zone: 'center' },
  { key: 'hebrewbooks-editions', group: 'search', zone: 'center' },
  { key: 'related-books', group: 'book', zone: 'center' },
  { key: 'zoom', group: 'display', zone: 'center', width: 2 + 53 / TOOLBAR_BUTTON_SIZE }, // ToolbarZoomBox as drawn: 52.7px (measured live)
  { key: 'pages-fit', group: 'view', zone: 'center' },
  { key: 'versions', group: 'book', zone: 'center' },
  // two buttons plus the percentage box (about 46px, as the PDF toolbar's)
  // END: the reader's own marks, reading aloud, the book's other editions and references, export.
  // how the text looks: fonts, paragraph view, paper, text cleaning (the left group, as the reader asked)
  { key: 'pages-view', group: 'view', zone: 'end' },
  { key: 'pages-text-layout', group: 'view', zone: 'end' },
  { key: 'lines-layout', group: 'view', zone: 'end' },
  { key: 'pages-paper', group: 'view', zone: 'end', width: 2 }, // paper + page number
  { key: 'clean-text', group: 'view', zone: 'end', width: 1 },
  { key: 'font-settings', group: 'view', zone: 'end' },
  { key: 'read-aloud', group: 'tools', zone: 'end' },
  { key: 'word-link-markers', group: 'book', zone: 'end' },
  { key: 'export-to-word', group: 'tools', zone: 'end' },
  { key: 'print', group: 'tools', zone: 'end' },
  { key: 'book-info', group: 'tools', zone: 'end' },
]

/** The controls that live only in the "more" menu; every other control is on the bar (and collapses into the menu when it is too narrow). */
export const MENU_ONLY_KEYS: ReadonlySet<ToolbarOverflowKey> = new Set<ToolbarOverflowKey>(['export-to-word', 'print','book-info', 'read-aloud', 'pages-paper', 'pages-view', 'pages-text-layout', 'versions'])

/** Whether a control is drawn on the bar. */
export function barHasKey(key: ToolbarOverflowKey): boolean {
  return !MENU_ONLY_KEYS.has(key)
}

/**
 * How much toolbar room a key is worth, in button-widths. The pairs - zoom out/in, the two
 * side-panel toggles, previous/next section - collapse as one control into one flyout row,
 * and the clean-text combo is its eraser plus chevron. Counting any of them as one would make
 * the toolbar think collapsing it saved less than it does, and stop collapsing early.
 */
export function widthOf(key: ToolbarOverflowKey): number {
  return itemWidth(TOOLBAR_ITEMS.find((it) => it.key === key))
}

/** Which book-view controls have to collapse - the shared arithmetic over this toolbar's widths. */
export function keysToCollapse(
  availableLengthPx: number,
  pinnedInButtons: number,
  present: readonly ToolbarOverflowKey[],
  currentlyCollapsed: readonly ToolbarOverflowKey[] = [],
): ToolbarOverflowKey[] {
  return keysToCollapseGeneric(availableLengthPx, pinnedInButtons, present, widthOf, currentlyCollapsed)
}

/** The book-view toolbar's fit and groups - see useGroupedToolbar. */
export function useBookViewToolbarOverflow(
  toolbarEl: Ref<HTMLElement | null>,
  isPresent: (key: ToolbarOverflowKey) => boolean,
  isVertical: ComputedRef<boolean>,
  /** Whether a control is rendered at all, on the bar or in the menu: a rendered menu-only control keeps the more button up. */
  isRendered: (key: ToolbarOverflowKey) => boolean,
  /** The book has a scan on this computer: the editions control is a split button, and collapses later. */
  hasLocalScan: () => boolean,
) {
  const items = TOOLBAR_ITEMS.map((it) =>
    it.key === 'hebrewbooks-editions' ? { ...it, width: () => (hasLocalScan() ? SPLIT_BUTTON_WIDTH_IN_BUTTONS : 1) } : it,
  )
  const order = () => (hasLocalScan() ? TOOLBAR_OVERFLOW_ORDER_WITH_SCAN : TOOLBAR_OVERFLOW_ORDER)
  const moreAlwaysShown = () => [...MENU_ONLY_KEYS].some(isRendered)
  return useGroupedToolbar(toolbarEl, items, order, isPresent, isVertical, moreAlwaysShown)
}
