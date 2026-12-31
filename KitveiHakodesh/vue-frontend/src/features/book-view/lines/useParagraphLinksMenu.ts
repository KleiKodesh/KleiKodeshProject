/**
 * The book text's context menu: "commentaries on this paragraph" and "links" submenus, and in a
 * commentary "open the source" and "more commentaries" (issue #431).
 *
 * Both lists come from ONE query when the menu opens: the commentary panel's group
 * details for the pressed line alone (Core groups the line's links by book and type).
 * A book whose links are text-dependent (commentary, targum and their kin) is a
 * commentator: picking it shows it in the commentary panel on this line. Every other
 * link (sources, references, ein mishpat, mesorat hashas...) is listed under "links":
 * picking one opens that book at the linked place.
 *
 * The source is the text the line comments on (the first SOURCE group; any other is under "links").
 * "More commentaries" are the source's other commentators on the same section of it (a daf's side),
 * read when that submenu opens; picking one opens it at the reader's place.
 */
import { computed, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { IconBook20Regular, IconBookOpen20Regular, IconLibrary20Regular, IconLink20Regular, IconPanelBottom20Regular } from '@iconify-prerendered/vue-fluent'
import type { ContextMenuLeafItem, ContextMenuSubmenuItem, ContextMenuTextItem } from '@/components/ContextMenu.vue'
import { getCommentaryGroupDetails, getCommentaryRows, resolveParallelPlace } from '@/webview-host/seforimApi'
import type { CommentaryGroupDetails, CommentaryPanelListArgs } from '@/webview-host/queries.types'
import { logged } from '@/utils/errorLog'
import type { Ref } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { LinesTable } from './linesTable'

/** Canonical types (Core's) of text that depends on the line: shown as commentators. */
const DEPENDENT_TYPES = new Set(['COMMENTARY', 'TARGUM'])
/** The parallel-place command takes the main library's line ids only (an int); an extra library's are above it. */
const MAX_MAIN_LINE_ID = 0x7fffffff

const listArgs = (bookId: number, lineIds: number[], fromIndex: number, toIndex: number): CommentaryPanelListArgs =>
  ({ lineIds, bookId, fromIndex, toIndex, pinned: null, filter: null, scannedDafBookTitle: null })

/** A group's first line in its list, read when it is needed: the groups' details do not carry it. */
async function firstLineOf(list: CommentaryPanelListArgs, group: CommentaryGroupDetails) {
  const { rows } = await getCommentaryRows(list, [{
    groupIndex: group.groupIndex, bookId: group.bookId, type: group.type, placeholder: false,
    fromPos: 0, toPos: 1, withDetails: false, bookTypes: group.connectionTypes,
  }])
  return rows.find((row) => row.position === 0)
}

export interface ParagraphLinksMenuOptions {
  bookId: number
  scrollerEl: Ref<HTMLElement | null>
  lines: () => LinesTable
  /** Show this commentator in the commentary panel, on this line. */
  onShowCommentator?: (lineId: number, commentaryBookId: number) => void
  /** Show every commentary of this line in the commentary panel. */
  onShowAllCommentaries?: (lineId: number) => void
  /** Open a linked book at a line. */
  onOpenLink?: (bookId: number, lineIndex: number | undefined, title: string) => void
}

export function useParagraphLinksMenu(options: ParagraphLinksMenuOptions): {
  commentatorsItem: ContextMenuSubmenuItem
  linksItem: ContextMenuSubmenuItem
  sourceItem: ContextMenuTextItem
  moreCommentariesItem: ContextMenuSubmenuItem
} {
  const { t } = useI18n()
  const hostWindow = useHostWindow()
  /** The row the last right-click / long-press landed on. */
  let clickedNode: Node | null = null

  function lineOf(node: Node | null): { id: number; lineIndex: number } | null {
    const element = node instanceof Element ? node : (node?.parentElement ?? null)
    const row = element?.closest<HTMLElement>('[data-index]')
    if (!row || !options.scrollerEl.value?.contains(row)) return null
    const line = options.lines().at(parseInt(row.dataset['index'] ?? '', 10))
    return line ? { id: line.id, lineIndex: line.lineIndex } : null
  }

  /** The menu's line: where the selection starts when there is one in the text, else the clicked line. */
  function menuLine() {
    const selection = hostWindow.getSelection()
    if (selection && !selection.isCollapsed && selection.rangeCount) {
      const fromSelection = lineOf(selection.getRangeAt(0).startContainer)
      if (fromSelection) return fromSelection
    }
    return lineOf(clickedNode)
  }
  const groups = ref<CommentaryGroupDetails[] | null>(null)
  const loading = ref(false)
  let loadedLineId: number | null = null
  let token = 0
  /** The source's other commentators; null until its submenu opened for this line. */
  const moreGroups = ref<CommentaryGroupDetails[] | null>(null)
  let moreLoading = false
  /** What `groups` and `moreGroups` were read for, and the source line the latter starts from. */
  let lineList: CommentaryPanelListArgs | null = null
  let moreList: CommentaryPanelListArgs | null = null
  let sourceLine: { bookId: number; lineId: number } | null = null
  /** The line's own query, for what waits for its answer. */
  let loaded: Promise<void> = Promise.resolve()

  function resetMore() {
    moreGroups.value = null
    moreLoading = false
    moreList = null
    sourceLine = null
  }

  function load() {
    const line = menuLine()
    if (!line || line.id <= 0) {
      token++
      groups.value = []
      loadedLineId = null
      loaded = Promise.resolve()
      resetMore()
      return
    }
    if (line.id === loadedLineId) return
    loadedLineId = line.id
    const mine = ++token
    groups.value = null
    resetMore()
    loading.value = true
    lineList = listArgs(options.bookId, [line.id], line.lineIndex, line.lineIndex)
    loaded = getCommentaryGroupDetails(lineList)
      .then((details) => { if (mine === token) groups.value = details.filter((g) => !g.placeholder) })
      .catch((error) => {
        if (mine === token) { groups.value = []; loadedLineId = null }
        logged('useParagraphLinksMenu: group details')(error)
      })
      .finally(() => { if (mine === token) loading.value = false })
  }

  // ONE query as the menu opens (right-click; a long-press ends in contextmenu too), so the rows know
  // whether they have anything before they are hovered. A menu opened another way (the selection
  // toolbar) loads on onMenuOpen; after a right-click that finds this line's load (captured, so it is
  // first). Only the current line's list is held.
  useEventListener(options.scrollerEl, 'contextmenu', (event: MouseEvent) => {
    clickedNode = event.target as Node | null
    loadedLineId = null
    groups.value = null
    load()
  }, { capture: true })

  const commentators = computed(() => (groups.value ?? []).filter((g) => DEPENDENT_TYPES.has(g.type)))
  const links = computed(() => (groups.value ?? []).filter((g) => !DEPENDENT_TYPES.has(g.type)))

  const source = computed(() => links.value.find((g) => g.type === 'SOURCE'))

  /** Opens a group's book at its first line in the list it came from (at its start when that read fails). */
  async function openGroup(list: CommentaryPanelListArgs | null, group: CommentaryGroupDetails) {
    const row = list ? await firstLineOf(list, group).catch(logged('useParagraphLinksMenu: linked line', undefined)) : undefined
    options.onOpenLink?.(group.bookId, row?.lineIndex, group.bookTitle)
  }

  /** The place of a source line in a book: its section when the book is the source itself. */
  const placeOf = async (from: { bookId: number; lineId: number }, bookId: number) =>
    from.lineId > 0 && from.lineId <= MAX_MAIN_LINE_ID
      ? resolveParallelPlace({ readerBookId: from.bookId, readerLineId: from.lineId }, bookId).catch(logged('useParagraphLinksMenu: place', null))
      : null

  /** The source's other commentators, on the section of it that holds the line's place. */
  async function loadMore() {
    load()
    const mine = token
    if (moreLoading || moreGroups.value) return
    moreLoading = true
    await loaded
    // The menu opened again meanwhile: its own load reset this one.
    if (mine !== token) return
    try {
      const from = source.value
      const row = from && lineList ? await firstLineOf(lineList, from) : undefined
      if (mine !== token) return
      if (!from || !row) {
        moreGroups.value = []
        return
      }
      const start = { bookId: from.bookId, lineId: row.lineId }
      const section = (await placeOf(start, from.bookId))?.section
      if (mine !== token) return
      // No section known (a book with no TOC): the source line alone.
      const list = listArgs(from.bookId, [], section?.lineIndex ?? row.lineIndex, section?.endIndex ?? row.lineIndex + 1)
      const details = await getCommentaryGroupDetails(list)
      if (mine !== token) return
      sourceLine = start
      moreList = list
      moreGroups.value = details.filter((g) => DEPENDENT_TYPES.has(g.type) && !g.placeholder && g.bookId !== options.bookId)
    } catch (error) {
      if (mine === token) moreGroups.value = []
      logged('useParagraphLinksMenu: more commentaries')(error)
    } finally {
      if (mine === token) moreLoading = false
    }
  }

  /** Opens another commentator where it is linked to the source line, else at its first line on the section. */
  async function openCommentator(group: CommentaryGroupDetails) {
    const list = moreList
    const place = sourceLine ? await placeOf(sourceLine, group.bookId) : null
    if (place?.method === 'link' && place.targetLineIndex != null) options.onOpenLink?.(group.bookId, place.targetLineIndex, group.bookTitle)
    else await openGroup(list, group)
  }

  const loadingRow = (): ContextMenuLeafItem => ({ label: t('bookView.paragraphLinks.loading'), disabled: true, action: () => {} })

  /** Rows under a heading per section, in Core's display order. */
  function withHeadings(list: CommentaryGroupDetails[], headingOf: (g: CommentaryGroupDetails) => string, row: (g: CommentaryGroupDetails) => ContextMenuLeafItem): ContextMenuLeafItem[] {
    const items: ContextMenuLeafItem[] = []
    let heading: string | null = null
    for (const group of list) {
      const next = headingOf(group)
      if (next && next !== heading) {
        if (items.length) items.push({ type: 'separator' })
        items.push({ type: 'heading', label: next })
      }
      heading = next
      items.push(row(group))
    }
    return items
  }

  const commentatorsItem: ContextMenuSubmenuItem = {
    type: 'submenu',
    label: t('bookView.paragraphLinks.commentators'),
    icon: IconBook20Regular,
    compact: true,
    get disabled() { return !options.onShowCommentator || (groups.value !== null && commentators.value.length === 0) },
    onMenuOpen: load,
    onOpen: load,
    get items(): ContextMenuLeafItem[] {
      if (!groups.value) return [loadingRow()]
      const lineId = loadedLineId
      if (lineId == null) return []
      return [
        {
          label: t('bookView.paragraphLinks.showAll'), icon: IconPanelBottom20Regular,
          action: () => options.onShowAllCommentaries?.(lineId),
        },
        { type: 'separator' },
        ...withHeadings(commentators.value, (g) => g.category, (g) => ({
          label: g.bookTitle,
          title: g.fullTitle,
          action: () => options.onShowCommentator?.(lineId, g.bookId),
        })),
      ]
    },
  }

  const linksItem: ContextMenuSubmenuItem = {
    type: 'submenu',
    label: t('bookView.paragraphLinks.links'),
    icon: IconLink20Regular,
    compact: true,
    get disabled() { return !options.onOpenLink || (groups.value !== null && links.value.length === 0) },
    onOpen: load,
    get items(): ContextMenuLeafItem[] {
      if (!groups.value) return [loadingRow()]
      const list = lineList
      return withHeadings(links.value, (g) => g.sectionLabel, (g) => ({
        label: g.bookTitle,
        title: g.tocPath ? `${g.fullTitle ?? g.bookTitle} - ${g.tocPath}` : g.fullTitle,
        action: () => void openGroup(list, g),
      }))
    },
  }

  const sourceItem: ContextMenuTextItem = {
    get label() {
      return source.value ? t('bookView.paragraphLinks.openSourceOf', { title: source.value.bookTitle }) : t('bookView.paragraphLinks.openSource')
    },
    icon: IconBookOpen20Regular,
    get disabled() { return !options.onOpenLink || (groups.value !== null && !source.value) },
    action: async () => {
      await loaded
      if (source.value) await openGroup(lineList, source.value)
    },
  }

  const moreCommentariesItem: ContextMenuSubmenuItem = {
    type: 'submenu',
    label: t('bookView.paragraphLinks.moreCommentaries'),
    icon: IconLibrary20Regular,
    compact: true,
    get disabled() { return !options.onOpenLink || (groups.value !== null && !source.value) },
    onOpen: () => void loadMore(),
    get items(): ContextMenuLeafItem[] {
      if (!moreGroups.value) return [loadingRow()]
      if (moreGroups.value.length === 0) return [{ label: t('bookView.paragraphLinks.noMore'), disabled: true, action: () => {} }]
      return withHeadings(moreGroups.value, (g) => g.category, (g) => ({
        label: g.bookTitle,
        title: g.fullTitle,
        action: () => void openCommentator(g),
      }))
    },
  }

  return { commentatorsItem, linksItem, sourceItem, moreCommentariesItem }
}
