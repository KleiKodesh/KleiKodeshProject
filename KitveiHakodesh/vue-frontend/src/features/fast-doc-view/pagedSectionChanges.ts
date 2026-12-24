import type { PagedSection } from '@fast-doc-view-paged'

/** What places a section's pages: the blocks of a section whose page setup differs from the one they were laid out with are laid out again.
 *  (Not its headers, nor whether its first page has its own: they move only the pages they leave another body, PagedView.headersChanged.) */
const pageSetupKey = (section: PagedSection) => [section.pageWidthTwips, section.pageHeightTwips, section.textWidthTwips, section.columnLeftTwips,
  section.topMarginTwips, section.bottomMarginTwips, section.headerDistanceTwips, section.footerDistanceTwips, section.columnCount,
  section.columnSpacingTwips, section.hasColumnSeparator, section.start, section.isRightToLeft].join(',')

interface SectionsSource {
  sections: readonly PagedSection[]
  knownBlockCount(): number
  /** Reads the sections and the block count again, together; again when an edit renumbers the blocks meanwhile. */
  refresh(): Promise<void>
}

/**
 * The page setup the Pages view's blocks are laid out with, beside the one the document has now. Layout > Margins / Orientation / Size / Columns
 * and their undo change a section's w:sectPr: once the edit's own layout is done, the sections are read again (index data, a few numbers each), and
 * the blocks of each section whose setup or extent is another than when laid out are laid out again (PagedView.sectionsChanged: the shown pages now,
 * the rest when idle).
 *
 * The layout calls themselves never wait here: the source and the view take an edit's new numbering at the same moment (PagedView.layOutBlocks), or a
 * layout under way would read blocks under numbers it does not know yet. Work: the sections' count for each edit that renumbers and each change of setup.
 */
export class PagedSectionChanges {
  private laidOut: { first: number; key: string }[] = []
  private layouts: Promise<unknown> = Promise.resolve()
  private isWaiting = false

  constructor(private readonly source: SectionsSource, private readonly sectionsChanged: (pairs: number[]) => Promise<unknown> | undefined,
              private readonly failed: (error: unknown) => void,
              private readonly headersChanged: (stories: readonly number[] | null, refresh: (() => Promise<void>) | null) => Promise<unknown> | undefined = () => undefined) {}

  /** The index was read again; it held `known` blocks before: the sections past them are laid out as they are now. One among them may have changed: left for `follow`. */
  grown(known: number): void {
    for (const section of this.source.sections) if (section.firstBlockIndex >= known) this.laidOut.push({ first: section.firstBlockIndex, key: pageSetupKey(section) })
  }

  /** An edit replaced blocks [first, oldLast] by [first, newLast]: the sections after them move, as the source's do. */
  renumber(first: number, oldLast: number, newLast: number): void {
    const delta = newLast - oldLast
    if (delta === 0) return
    for (const section of this.laidOut) if (section.first > first) section.first = section.first > oldLast ? section.first + delta : Math.min(section.first, Math.max(first, newLast))
  }

  /** A layout under way: the sections are followed after it. */
  laysOut<T>(layout: Promise<T>): Promise<T> {
    this.layouts = Promise.allSettled([this.layouts, layout])
    return layout
  }

  /** An edit may have changed a page setup: followed after the layouts under way, once for all the edits until then. */
  follow(): void {
    if (this.isWaiting) return
    this.isWaiting = true
    this.layouts = this.layouts.then(async () => {
      this.isWaiting = false
      await this.source.refresh()
      const pairs = this.takeChanged()
      if (pairs.length > 0) await this.sectionsChanged(pairs)
    }).catch(this.failed)
  }

  /** The headers and footers waiting for their turn: the stories whose text changed, or 'all'. */
  private headers: Set<number> | 'all' | null = null

  /** Headers or footers changed (`stories`: only the text of these): followed after the layouts under way, once for all the changes until then. */
  followHeaders(stories: readonly number[] | null): void {
    const isWaiting = this.headers !== null
    if (stories === null || this.headers === 'all') this.headers = 'all'
    else this.headers = new Set([...this.headers ?? [], ...stories])
    if (isWaiting) return
    this.layouts = this.layouts.then(async () => {
      const changed = this.headers
      this.headers = null
      if (changed === 'all') await this.headersChanged(null, () => this.source.refresh())
      else if (changed) await this.headersChanged([...changed], null)
    }).catch(this.failed)
  }

  /** The blocks ([first, last] pairs) of the sections not laid out as they are now; from here on they count as laid out so. */
  private takeChanged(): number[] {
    const { sections } = this.source, blocks = this.source.knownBlockCount(), known = new Map<string, true>(), pairs: number[] = []
    const place = (first: number, next: number | undefined, key: string) => `${first}-${next ?? 'end'} ${key}`
    this.laidOut.forEach(({ first, key }, i) => known.set(place(first, this.laidOut[i + 1]?.first, key), true))
    this.laidOut = sections.map(section => ({ first: section.firstBlockIndex, key: pageSetupKey(section) }))
    this.laidOut.forEach(({ first, key }, i) => {
      const next = this.laidOut[i + 1]?.first, last = (next ?? blocks) - 1
      if (last < first || known.has(place(first, next, key))) return
      if (pairs.length > 0 && pairs[pairs.length - 1]! + 1 >= first) pairs[pairs.length - 1] = last
      else pairs.push(first, last)
    })
    return pairs
  }
}
