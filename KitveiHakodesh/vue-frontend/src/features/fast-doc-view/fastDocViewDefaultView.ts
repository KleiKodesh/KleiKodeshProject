import type { PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import type { TabState } from '@/stores/tabStatePersistence'
import { ZOOM_CONFIG } from '@/composables/useZoom'

/** How a document is shown: what "set as default" in the view menu takes from the document shown and gives the next ones. */
export interface FastDocViewLook {
  pagesView: boolean
  zoom: number
  notesZoom: number
  /** null: the reader's own zoom. */
  pagesFit: PagedFit | null
  pagesScroll: PagedScrollMode
  pagesSpread: PagedSpreadMode
}

/** Until the reader sets a default: pages, their zoom following the window. */
const BUILT_IN_LOOK: FastDocViewLook = {
  pagesView: true, zoom: ZOOM_CONFIG.DEFAULT, notesZoom: ZOOM_CONFIG.DEFAULT, pagesFit: 'auto', pagesScroll: 'vertical', pagesSpread: 'none',
}

/** The look a document opens in: what the tab kept, else the reader's default. */
export function openingLook(saved: TabState | null | undefined, chosen: FastDocViewLook | null): FastDocViewLook {
  const base = { ...BUILT_IN_LOOK, ...chosen }
  const fit = saved?.fastDocViewPagesFit
  return {
    pagesView: saved?.fastDocViewPagesView ?? base.pagesView,
    zoom: saved?.fastDocViewZoom ?? base.zoom,
    notesZoom: saved?.fastDocViewNotesZoom ?? base.notesZoom,
    // 'actual' (100 %) is no longer offered: a tab that had it fits like 'auto'; a tab with a zoom and no fit is from before fits: its own zoom
    pagesFit: fit ? (fit === 'manual' ? null : fit === 'actual' ? 'auto' : fit) : saved?.fastDocViewZoom != null ? null : base.pagesFit,
    pagesScroll: saved?.fastDocViewPagesScroll ?? base.pagesScroll,
    pagesSpread: saved?.fastDocViewPagesSpread ?? base.pagesSpread,
  }
}

/** The look as the tab keeps it. */
export function lookAsTabState(look: FastDocViewLook): Partial<TabState> {
  return {
    fastDocViewPagesView: look.pagesView, fastDocViewZoom: look.zoom, fastDocViewNotesZoom: look.notesZoom,
    fastDocViewPagesFit: look.pagesFit ?? 'manual', fastDocViewPagesScroll: look.pagesScroll, fastDocViewPagesSpread: look.pagesSpread,
  }
}

/** Whether the look shown is the default already (what the view shown does not use is not compared). */
export function isDefaultLook(look: FastDocViewLook, chosen: FastDocViewLook | null): boolean {
  const base = { ...BUILT_IN_LOOK, ...chosen }
  if (look.pagesView !== base.pagesView || look.notesZoom !== base.notesZoom) return false
  if (!look.pagesView) return look.zoom === base.zoom
  return look.pagesFit === base.pagesFit && look.pagesScroll === base.pagesScroll && look.pagesSpread === base.pagesSpread
    && (look.pagesFit !== null || look.zoom === base.zoom)     // a fitted zoom is the window's
}
