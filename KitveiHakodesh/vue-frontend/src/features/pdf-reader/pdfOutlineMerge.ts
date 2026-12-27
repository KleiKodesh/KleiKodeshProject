import type { PdfOutlineEntry } from './usePdfOutline'

/** A contents list as it was at one moment: each entry's title and the page it leads to, by the page's own number (usePdfSave `pageIds`), when that is known. */
export interface OutlinePlace { title: string; page?: number; children: OutlinePlace[] }
export const outlinePlaces = (entries: readonly PdfOutlineEntry[], pageIds: readonly number[]): OutlinePlace[] =>
  entries.map((entry) => ({ title: entry.title, page: entry.pageIndex === undefined ? undefined : pageIds[entry.pageIndex], children: outlinePlaces(entry.children, pageIds) }))

/**
 * One contents list of the two halves a page edit made of it: the open document's, `own`, and that of the pages taken out, `side` (`isSide`: of these pages). PDF.js puts the
 * lists of a new document's sources one after the other (pdf.worker.mjs PDFEditor #buildOutline), and an entry that has something in both is in both; its own Undo never
 * parts them (pdf_thumbnail_viewer.js #undo). `own` keeps its order, changed since or not; each entry of `side` goes back after the nearest one before it in `before`.
 */
export function mergeOutline(before: readonly OutlinePlace[], own: readonly PdfOutlineEntry[], side: readonly PdfOutlineEntry[], isSide: (page: number) => boolean): PdfOutlineEntry[] {
  const mayBeSide = (place: OutlinePlace): boolean => place.page === undefined || isSide(place.page) || place.children.some(mayBeSide)
  const mayBeOwn = (place: OutlinePlace): boolean => place.page === undefined || !isSide(place.page) || place.children.some(mayBeOwn)
  /** Which entry of `before` each one is: by its title, those with the same one in their order. */
  const placesOf = (entries: readonly PdfOutlineEntry[], order: (indices: number[]) => number[]) => {
    const byTitle = new Map<string, number[]>()
    before.forEach(({ title }, i) => { const same = byTitle.get(title); if (same) same.push(i); else byTitle.set(title, [i]) })
    for (const [title, indices] of byTitle) byTitle.set(title, order(indices).reverse())
    return entries.map((entry) => byTitle.get(entry.title)?.pop())
  }
  const ownAt = new Map<number, PdfOutlineEntry>()
  // (copied pages are the open document's too: then all of `before` is)
  placesOf(own, (indices) => [...indices.filter((i) => mayBeOwn(before[i]!)), ...indices.filter((i) => !mayBeOwn(before[i]!))]).forEach((i, k) => { if (i !== undefined) ownAt.set(i, own[k]!) })

  const after = new Map<PdfOutlineEntry | null, PdfOutlineEntry[]>(), last: PdfOutlineEntry[] = []
  const sidePlaces = placesOf(side, (indices) => indices.filter((i) => mayBeSide(before[i]!)))
  const sideAt = new Map<number, PdfOutlineEntry>()
  side.forEach((entry, k) => { const i = sidePlaces[k]; if (i === undefined) last.push(entry); else sideAt.set(i, entry) })
  let anchor: PdfOutlineEntry | null = null
  before.forEach((place, i) => {
    const mine = ownAt.get(i), theirs = sideAt.get(i)
    if (mine) anchor = mine
    if (!theirs) return
    if (!mine) {
      const group = after.get(anchor)
      if (group) group.push(theirs)
      else after.set(anchor, [theirs])
      return
    }
    // in both: one entry, which leads where it did
    if (mine.dest === null && mine.url === null) { mine.dest = theirs.dest; mine.url = theirs.url; if (theirs.dest !== null || theirs.url !== null) mine.src = theirs.src }
    mine.children = mergeOutline(place.children, mine.children, theirs.children, isSide)
  })
  return [...(after.get(null) ?? []), ...own.flatMap((entry) => [entry, ...(after.get(entry) ?? [])]), ...last]
}
