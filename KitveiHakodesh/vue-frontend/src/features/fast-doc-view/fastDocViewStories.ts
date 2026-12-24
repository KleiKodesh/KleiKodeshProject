/**
 * A header or footer (a story) typed in where a page draws it. One story is drawn on every page of its sections: the page it was clicked on is the
 * one it is typed on, the others follow. LibreOffice does the same with one text and a frame of it on each page: SwCursorShell::GotoHeaderText /
 * SetCursorInHdFt take the header of the page the cursor is on (crstrvl.cxx); the paragraph's changes go to all its frames.
 */
import type { NoteContent } from './useFastDocViewNoteField'
import type { FastDocViewHeaderFooterState } from '@/webview-host/notebooksApi'

export interface EditedStory {
  kind: 'header' | 'footer'
  /** The section's story id, and the part it was then: ids may change places when a command makes or drops a part. */
  noteId: number; partName: string
  /** Not told by a paragraph's references, as notes are. */
  ordinal: 0
  /** A block of the page's section. */
  block: number
  content: NoteContent
  clickedAt: { x: number; y: number } | null
  /** The page it is typed on: its element, its printed number and its first block when it was last drawn. */
  page: HTMLElement | null; number: number; pageBlock: number
  /** Its key among fastDocView.headerFooterGroup's names. */
  label: string
}
export const isStory = (one: { kind: string }): one is EditedStory => one.kind === 'header' || one.kind === 'footer'

const STORY = ':scope > .paged-story[data-story]'
const numberOf = (page: HTMLElement) => parseInt(page.dataset.number ?? '', 10)
const isShown = (page: HTMLElement) => page.isConnected && page.style.visibility !== 'hidden' && !page.dataset.retiring && !page.classList.contains('paged-page-loading')

/** The story's drawing on the page it is typed on; the page is drawn again as pages are laid out, and found by its number. Null while it is not drawn. */
export function drawnStory(view: HTMLElement, one: EditedStory): HTMLElement | null {
  const of = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>(STORY)].find((story) => story.dataset.story === String(one.noteId) && story.matches(`.paged-page-${one.kind}`)) ?? null
  const take = (page: HTMLElement, story: HTMLElement) => {
    one.page = page
    one.number = numberOf(page)
    if (page.dataset.block !== undefined) one.pageBlock = Number(page.dataset.block)
    return story
  }
  if (one.page && isShown(one.page)) {
    const story = of(one.page)
    if (story) return take(one.page, story)
  }
  const pages = [...view.querySelectorAll<HTMLElement>('.paged-page')].filter(isShown)
  const distance = (page: HTMLElement) => Math.abs(Number(page.dataset.block ?? one.pageBlock) - one.pageBlock)
  const nearest = (among: HTMLElement[]) => among.filter((page) => of(page)).sort((a, b) => distance(a) - distance(b))[0]
  const same = pages.filter((page) => numberOf(page) === one.number)
  // the page is there and shows another story by now (a page put in before it): the nearest one that shows this one
  const page = nearest(same) ?? (same.length > 0 || !one.page ? nearest(pages) : undefined)
  return page ? take(page, of(page)!) : null
}

/** The slot of FastDocViewHeaderFooterState a story is shown in: 0-2 the default, first and even header, 3-5 the footers. */
export function storySlot(kind: 'header' | 'footer', id: number, state: FastDocViewHeaderFooterState): number {
  const from = kind === 'header' ? 0 : 3
  if (state.hasDifferentFirstPage && state.shown[from + 1] === id) return from + 1
  if (state.hasDifferentOddAndEven && state.shown[from + 2] === id) return from + 2
  return from
}
export const STORY_KINDS = ['default', 'first', 'even'] as const

/** Which one a story is: LibreOffice's names (HeaderFooterWin.cxx SwHeaderFooterWin::SetOffset: Header, First Page Header, Left / Right Page Header), odd and even as Word's. */
export function storyLabel(kind: 'header' | 'footer', id: number, state: FastDocViewHeaderFooterState): string {
  const slot = storySlot(kind, id, state) % 3
  return slot === 1 ? `${kind}First` : slot === 2 ? `${kind}Even` : state.hasDifferentOddAndEven ? `${kind}Odd` : kind
}

/** The caret at the start of the page's text (leaving a header) or at its end (a footer): SwEditWin::KeyInput, Esc - SttPg / EndPg. Null when that is out of view. */
export function pageTextEdge(view: HTMLElement, page: HTMLElement, isEnd: boolean): Range | null {
  const rows = [...page.querySelectorAll<HTMLElement>(':scope > .paged-page-body .paged-block[data-block]')]
  const body = page.querySelector<HTMLElement>(':scope > .paged-page-body')?.getBoundingClientRect(), seen = view.getBoundingClientRect()
  if (!body || rows.length === 0) return null
  // the lines of the page's own part of a paragraph cut between two pages
  const lines = rows.flatMap((row) => [...rowLines(row)]).filter((line) => line.height > 0 && line.top < body.bottom - 1 && line.bottom > body.top + 1 && line.right > body.left && line.left < body.right)
  const line = isEnd ? lines.at(-1) : lines[0]
  if (!line || line.top < seen.top || line.bottom > seen.bottom) return null
  const isRightToLeft = page.ownerDocument.defaultView!.getComputedStyle(isEnd ? rows.at(-1)! : rows[0]!).direction === 'rtl'
  const x = isEnd === isRightToLeft ? line.left + 1 : line.right - 1
  return page.ownerDocument.caretRangeFromPoint?.(x, (line.top + line.bottom) / 2) ?? null
}
function rowLines(row: HTMLElement): DOMRectList {
  const range = row.ownerDocument.createRange()
  range.selectNodeContents(row)
  return range.getClientRects()
}
