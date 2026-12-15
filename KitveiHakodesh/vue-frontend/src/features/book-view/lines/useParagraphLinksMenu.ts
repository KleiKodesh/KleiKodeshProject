/**
 * The book text's context menu: "commentaries on this paragraph" and "links" submenus.
 *
 * Both lists come from ONE query when the menu opens: the commentary panel's group
 * details for the pressed line alone (Core groups the line's links by book and type).
 * A book whose links are text-dependent (commentary, targum and their kin) is a
 * commentator: picking it shows it in the commentary panel on this line. Every other
 * link (sources, references, ein mishpat, mesorat hashas...) is listed under "links":
 * picking one opens that book at the linked place.
 */
import { computed, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { IconBook20Regular, IconLink20Regular, IconPanelBottom20Regular } from '@iconify-prerendered/vue-fluent'
import type { ContextMenuLeafItem, ContextMenuSubmenuItem } from '@/components/ContextMenu.vue'
import { getCommentaryGroupDetails } from '@/webview-host/seforimApi'
import type { CommentaryGroupDetails } from '@/webview-host/queries.types'
import { logged } from '@/utils/errorLog'
import type { Ref } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { LinesTable } from './linesTable'

/** Canonical types (Core's) of text that depends on the line: shown as commentators. */
const DEPENDENT_TYPES = new Set(['COMMENTARY', 'TARGUM'])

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

  function load() {
    const line = menuLine()
    if (!line || line.id <= 0) {
      groups.value = []
      loadedLineId = null
      return
    }
    if (line.id === loadedLineId) return
    loadedLineId = line.id
    const mine = ++token
    groups.value = null
    loading.value = true
    getCommentaryGroupDetails({
      lineIds: [line.id], bookId: options.bookId, fromIndex: line.lineIndex, toIndex: line.lineIndex,
      pinned: null, filter: null, scannedDafBookTitle: null,
    })
      .then((details) => { if (mine === token) groups.value = details.filter((g) => !g.placeholder) })
      .catch((error) => {
        if (mine === token) { groups.value = []; loadedLineId = null }
        logged('useParagraphLinksMenu: group details')(error)
      })
      .finally(() => { if (mine === token) loading.value = false })
  }

  // ONE query as the menu opens (right-click; a long-press ends in contextmenu too), so the rows know
  // whether they have anything before they are hovered. A menu opened another way (the selection
  // toolbar) loads on the submenu's onOpen. Only the current line's list is held.
  useEventListener(options.scrollerEl, 'contextmenu', (event: MouseEvent) => {
    clickedNode = event.target as Node | null
    loadedLineId = null
    groups.value = null
    load()
  })

  const commentators = computed(() => (groups.value ?? []).filter((g) => DEPENDENT_TYPES.has(g.type)))
  const links = computed(() => (groups.value ?? []).filter((g) => !DEPENDENT_TYPES.has(g.type)))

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
      return withHeadings(links.value, (g) => g.sectionLabel, (g) => ({
        label: g.bookTitle,
        title: g.tocPath ? `${g.fullTitle ?? g.bookTitle} - ${g.tocPath}` : g.fullTitle,
        action: () => options.onOpenLink?.(g.bookId, g.firstLineIndex >= 0 ? g.firstLineIndex : undefined, g.bookTitle),
      }))
    },
  }

  return { commentatorsItem, linksItem }
}
