/**
 * TOC-driven navigation for the book view.
 *
 * Owns:
 * - onTocSelect / onAltTocSelect — jump to a TOC entry
 * - navigateToAdjacentTocSection — Ctrl+Arrow keyboard section navigation
 *   with a lag-window guard so rapid consecutive presses use the just-navigated
 *   entry id rather than the stale activeTocEntryId (which the scroll sync
 *   updates asynchronously).
 */
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import type { TocEntry } from '@/webview-host/queries.types'
import type { BookViewToc } from './toc/useBookViewToc'
import type { ScrollToLineOptions } from './lines/useBookViewLinesNavigation'
type LinesContentInstance = {
  scrollToLine: (lineIndex: number, options?: ScrollToLineOptions) => void
  scrollToLineId: (lineId: number, lineIndex?: number, options?: ScrollToLineOptions) => void
  readCurrentPosition: () => { lineIndex: number; fullLineIndex: number } | null
}

const SECTION_NAVIGATION_LAG_WINDOW_MS = 500

export function useBookViewTocNavigation(
  toc: Pick<BookViewToc, 'entryById' | 'ensureAtLine' | 'ensureTocPath' | 'adjacent'>,
  activeTocEntryId: import('vue').Ref<number | undefined>,
  activeAltTocEntryId: import('vue').Ref<number | undefined>,
  linesContentRef: () => LinesContentInstance | null,
  openTocEntryId: number | undefined,
) {
  const paneNavigation = usePaneNavigation()

  /** Marks an entry as the active one and puts its path in the breadcrumb (the path when it arrives). */
  function activate(entry: TocEntry) {
    activeTocEntryId.value = entry.id
    void toc.ensureTocPath(entry).then((tocPath) => {
      if (activeTocEntryId.value === entry.id) paneNavigation.updateActiveTab({ tocPath })
    })
  }

  // Restore initial TOC entry when opening a book via a deep link (openTocEntryId is set).
  if (openTocEntryId != null) {
    void toc.entryById(openTocEntryId).then((entry) => { if (entry) activate(entry) }).catch(() => undefined)
  }

  let lastSectionNavigationEntryId: number | null = null
  let lastSectionNavigationTimestamp = 0

  function onTocSelect(entry: TocEntry) {
    if (entry.lineId == null) return
    activate(entry)
    linesContentRef()?.scrollToLineId(entry.lineId, entry.lineIndex ?? undefined, { force: true })
    // Both trees show the same position, so a main click moves the alt highlight too.
    if (entry.lineIndex != null) {
      void toc.ensureAtLine(entry.lineIndex).then((at) => {
        if (activeTocEntryId.value === entry.id) activeAltTocEntryId.value = at.alt?.id
      })
    }
  }

  function onAltTocSelect(entry: TocEntry) {
    if (entry.lineId == null) return
    activeAltTocEntryId.value = entry.id
    linesContentRef()?.scrollToLineId(entry.lineId, entry.lineIndex ?? undefined, { force: true })
    if (entry.lineIndex != null) {
      void toc.ensureAtLine(entry.lineIndex).then((at) => {
        if (at.main && activeAltTocEntryId.value === entry.id) activate(at.main)
      })
    }
  }

  function goTo(entry: TocEntry & { lineIndex: number }) {
    lastSectionNavigationEntryId = entry.id
    lastSectionNavigationTimestamp = Date.now()
    activate(entry)
    linesContentRef()?.scrollToLine(entry.lineIndex, { force: true })
  }

  async function navigateToAdjacentTocSection(direction: 'next' | 'previous') {
    const lagWindowActive =
      Date.now() - lastSectionNavigationTimestamp < SECTION_NAVIGATION_LAG_WINDOW_MS
    const effectiveEntryId =
      lagWindowActive && lastSectionNavigationEntryId != null
        ? lastSectionNavigationEntryId
        : activeTocEntryId.value ?? null

    if (direction === 'previous' && effectiveEntryId != null) {
      // Mid-section with its heading scrolled out of view: go back to the section's start first.
      const topLineIndex = lagWindowActive ? null : linesContentRef()?.readCurrentPosition()?.lineIndex
      if (topLineIndex != null) {
        const activeEntry = await toc.entryById(effectiveEntryId)
        if (activeEntry?.lineIndex != null && topLineIndex > activeEntry.lineIndex) {
          lastSectionNavigationEntryId = activeEntry.id
          lastSectionNavigationTimestamp = Date.now()
          linesContentRef()?.scrollToLine(activeEntry.lineIndex, { force: true })
          return
        }
      }
    }
    const candidate = await toc.adjacent(effectiveEntryId, direction)
    if (candidate?.lineId != null && candidate.lineIndex != null) goTo(candidate as TocEntry & { lineIndex: number })
  }

  return { onTocSelect, onAltTocSelect, navigateToAdjacentTocSection }
}
