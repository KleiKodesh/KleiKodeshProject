// What lays a book out as pages, shared by the Pages view and by printing (which runs its own bare paginator): the page
// source (the book's lines drawn by the lines view's renderer), the layout key, the page index store, the page decorator
// and the stylesheet scope. The caller supplies what differs: how a line's content is drawn, and what to do with each
// fetched window (the Pages view keeps its decorations for reading; printing keeps nothing).
import { computed } from 'vue'
import type { PagedDocumentSource, PagedSection } from '@fast-doc-view-paged'
import { getBookLineWindow } from '@/webview-host/seforimApi'
import { useSettingsStore, type PagesTextLayout } from '@/stores/settingsStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { highlightSearchMatches } from '@/utils/searchMatchHighlight'
import { applyWordLinkTreatments, createWordLinkTreatments } from '../lines/useWordLinkAnchors'
import { injectBookWordLinkTargets } from '../lines/bookWordLinkTargets'
import type { LinesTable } from '../lines/linesTable'
import { standsAsBlock } from '../lines/lineStandsAsBlock'
import { bookPageLayoutStore } from './bookPageLayoutStore'
import { bookPageSections, columnSpanAttribute, createBookPageDecorator, wrapOpeningWord } from './pagesTextLayout'

/** Lines per request (the lines view's own largest window). */
const MAX_PER_CALL = 2000

export type BookLineWindow = Awaited<ReturnType<typeof getBookLineWindow>>

/** What a print changes against the Pages view: the paper and margins, the text size and the text layout. */
export interface BookPagesOverrides {
  textLayout?: PagesTextLayout
  fontPx?: number
  page?: { widthTwips: number; heightTwips: number; marginTwips: number; bindingTwips: number }
}

export interface BookPagesSourceInput {
  /** Print only: set values replace the settings' (null = the Pages view's own). */
  overrides?: () => BookPagesOverrides | null
  /** The tab, for the book's own font size (absent = the global setting). */
  tabId?: string
  bookId: number
  lines: () => LinesTable
  lineCharacterCounts: () => Uint16Array | Int32Array | null
  activeVersionId: () => number | null
  bookHasTeamim: () => boolean | undefined
  headingLines: () => readonly number[] | null | undefined
  /** The alt TOCs' full paths at a line (the page header). */
  getAltTocPaths?: (lineIndex: number) => string[]
  /** Asks the service for the TOC at a line (getAltTocPaths reads its cached answer). */
  ensureTocAtLine?: (lineIndex: number) => Promise<unknown>
  searchQuery: () => string | undefined
  /** The clean-text flags (part of the layout key: another cleaning is another text). */
  cleanTextFlags: () => unknown
  /** One line's finished content (word-link markers, notes, clean text, highlights as the caller wants them). */
  lineContent: (raw: string, lineIndex: number, lineId: number) => string
  /** The document the pages are drawn in (the opening word is wrapped with it). */
  hostDocument: () => Document
  /** A fetched window, before its lines are drawn (the Pages view keeps its decorations here). */
  onWindow?: (window: BookLineWindow) => void
  /** The lines' ids once their HTML is made: the renderer's own cache would only grow with every page read. */
  forgetLines: (lineIds: number[]) => void
}

export function useBookPagesSource(input: BookPagesSourceInput) {
  const settingsStore = useSettingsStore()
  const bookViewStore = useBookViewStore()
  const treatments = createWordLinkTreatments(injectBookWordLinkTargets())
  const isParagraphView = computed(() => settingsStore.linesLayout === 'flow')
  /** The text's size at 100 %: the lines view's font size; the zoom scales the pages, nothing is laid out again. */
  const fontPx = computed(() => input.overrides?.()?.fontPx ?? (bookViewStore.getBookFont(input.tabId ?? '', input.bookId).fontSize / 100) * 15)
  /** How the pages set the text (the page layout dropdown). */
  const textLayout = computed(() => input.overrides?.()?.textLayout ?? settingsStore.pagesTextLayout)
  /** The headings: a page never ends with one - it moves to the next page with the text under it (the engine's keep-with-next). */
  const headingSet = computed(() => new Set(input.headingLines() ?? []))

  /** On the Pages view, on each thumbnail drawing and on the print pages: the page text's size, font and rules. */
  const pageScope = computed(() => ({
    'data-book-pages': '',
    'data-teamim': input.bookHasTeamim() ? 'true' : 'false',
    'data-two-columns': textLayout.value.twoColumns ? 'true' : 'false',
    'data-center-last': textLayout.value.centerLastLine ? 'true' : 'false',
    'data-opening-word': textLayout.value.openingWord ? 'true' : 'false',
    class: 'book-text',
    style: `font-size: ${fontPx.value}px`,
  }))

  /** The text layout's part of the layout key: what changes where lines and pages break (a centred last line does not). */
  const textLayoutKey = computed(() => {
    const layout = textLayout.value
    const columns = !layout.twoColumns ? 1 : layout.headingsSpan ? 'h2' : 2
    return `${columns}${layout.openingWord ? 'w2' : ''}m${layout.margins}hmnos11${input.headingLines()?.length ?? 0}`
  })
  const pageKey = () => { const page = input.overrides?.()?.page; return page ? `${page.widthTwips}x${page.heightTwips}m${page.marginTwips}b${page.bindingTwips}` : '' }
  /** Anything that changes the text or where lines break lays the book out again (a new view). */
  const layoutKey = computed(() => `${input.bookId}|${input.activeVersionId() ?? 0}|${input.cleanTextFlags()}|${settingsStore.censorCacheKey}|${fontPx.value}|${input.bookHasTeamim() ? 1 : 0}|${isParagraphView.value ? 'p' : 'l'}|${textLayoutKey.value}|${pageKey()}`)
  /** The pages wait for the TOC (laid out once, with the headings: kept with the text under them, across two columns). */
  const isReadyToLayOut = computed(() => input.headingLines() != null)
  /**
   * The page index saved per layout key: a reopened book shows its page count and jumps at once. The line count too: a library
   * update that changes the book drops its old index. Two columns too: the measuring pass only finds page starts.
   */
  const layoutStore = computed(() => bookPageLayoutStore(`${layoutKey.value}|${input.lines().length}`))
  // one per layout: it keeps the measuring pass's decisions for the pages drawn after it
  const pageDecorator = computed(() => createBookPageDecorator(layoutKey.value, textLayout.value.openingWord, input.getAltTocPaths, input.ensureTocAtLine))

  async function renderLines(first: number, count: number) {
    const blocks: { index: number; html: string }[] = []
    const hostDocument = input.hostDocument()
    // the opening word marks a paragraph's first line: in paragraph view the line before tells (a line that runs on after a
    // line that runs on continues its paragraph), so the first request starts a line early
    const needsLineBefore = textLayout.value.openingWord && isParagraphView.value && first > 0
    let previousRunsOn = false
    for (let at = needsLineBefore ? first - 1 : first; at < first + count; at += MAX_PER_CALL) {
      const [window] = await Promise.all([
        getBookLineWindow(input.bookId, Math.min(MAX_PER_CALL, first + count - at), at, input.activeVersionId() ?? 0, true),
        treatments(input.bookId),
      ])
      if (window.notes instanceof Error) throw window.notes
      await applyWordLinkTreatments(window.anchors, treatments)
      input.onWindow?.(window)
      for (const row of window.rows) {
        // a heading (a TOC line) stands as a block even without heading markup: kept with the next line, never an opening word
        const isBlock = standsAsBlock(row.content) || headingSet.value.has(row.lineIndex)
        const runsOn = isParagraphView.value && !isBlock
        const startsParagraph = !isBlock && !(runsOn && previousRunsOn)
        previousRunsOn = runsOn
        if (row.lineIndex < first) continue                                    // the line before, read for the paragraph only
        let content = input.lineContent(row.content, row.lineIndex, row.id)
        if (textLayout.value.openingWord && startsParagraph) content = wrapOpeningWord(content, hostDocument)
        // Paragraph view: a line that runs on is an inline block (the paging engine flows a run of them as one paragraph); the
        // space after it parts it from the next line, outside the line's own text
        const keepNext = (headingSet.value.has(row.lineIndex) ? ' data-keep-next' : '') + columnSpanAttribute(textLayout.value, row.content)
        blocks.push({
          index: row.lineIndex,
          html: runsOn
            ? `<span class="book-page-line" data-index="${row.lineIndex}" data-paged-inline="reading-column-line book-page-line"><span class="line">${content}</span> </span>`
            : `<div class="reading-column-line book-page-line" data-index="${row.lineIndex}"${keepNext}><div class="line">${content}</div></div>`,
        })
      }
      input.forgetLines(window.rows.map(row => row.id))
    }
    return blocks
  }

  /** A print's paper and margins on every section (the Pages view keeps the engine's default page). */
  function withPageSetup(sections: PagedSection[]): PagedSection[] {
    const page = input.overrides?.()?.page
    if (!page) return sections
    return sections.map(section => ({
      ...section,
      pageWidthTwips: page.widthTwips, pageHeightTwips: page.heightTwips,
      topMarginTwips: page.marginTwips, bottomMarginTwips: page.marginTwips,
      columnLeftTwips: page.marginTwips, textWidthTwips: page.widthTwips - 2 * page.marginTwips - page.bindingTwips,
      // the binding edge is on the right of an odd page (a right-bound book) and on the left of an even one
      hasMirrorMargins: page.bindingTwips > 0,
    }))
  }

  async function openSource(): Promise<PagedDocumentSource> {
    const counts = input.lineCharacterCounts()
    const lines = input.lines()
    return {
      knownBlockCount: () => lines.length,
      isIndexComplete: () => true,
      scan: async () => lines.length,
      stylesheet: '',
      isRightToLeft: true,
      sections: withPageSetup(bookPageSections(textLayout.value)),
      anchors: [],
      weights: counts ? Int32Array.from(counts) : new Int32Array(0),
      renderBlocks: renderLines,
      markForDisplay: (_block, html) => input.searchQuery()?.trim() ? highlightSearchMatches(html, input.searchQuery()!) : html,
    }
  }

  return { isParagraphView, fontPx, textLayout, pageScope, layoutKey, isReadyToLayOut, layoutStore, pageDecorator, openSource }
}
