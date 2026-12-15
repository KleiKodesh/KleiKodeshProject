/**
 * Editing mode's formatting state and actions, shared by the formatting bar and the keyboard: what the selection looks
 * like now (bold / italic / underline at the caret, the paragraph's style), the last colour and highlight used (the
 * split buttons' main halves apply them), and the editing shortcuts (doc.format.*), matched on the editing host only
 * (the focus in the text, as in Word), so they win over the app's keys on the same combination while typing.
 */
import { computed, nextTick, ref, shallowRef, watch, type Ref } from 'vue'
import { useEventListener, useThrottleFn } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import type { FastDocViewHighlight, FastDocViewParagraphStyleId, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import type { FastDocViewHeading } from '@/webview-host/fastDocViewApi'
import type { useFastDocViewEditor } from './useFastDocViewEditor'

export type FastDocViewFormatEditor = Pick<ReturnType<typeof useFastDocViewEditor>,
  'captureFormatTarget' | 'caretFormatHere' | 'firstTextInSelection' | 'selectionLooks' | 'applyRunFormat' | 'applyParagraphStyle' | 'clearFormatting' | 'caretBlock'>

/** The last colour / highlight used, for every notebook of the session (as Word's split buttons). */
export const lastColor = ref('C00000')
export const lastHighlight = ref<Exclude<FastDocViewHighlight, 'none'>>('yellow')

/** The highlights the bar offers, as drawn (Word's palette). */
export const HIGHLIGHT_CSS: Partial<Record<FastDocViewHighlight, string>> = {
  yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000',
  darkYellow: '#808000', lightGray: '#C0C0C0',
}

export const FORMAT_SHORTCUT_IDS = [
  'doc.format.bold', 'doc.format.italic', 'doc.format.underline',
  'doc.format.heading1', 'doc.format.heading2', 'doc.format.heading3', 'doc.format.normal', 'doc.clearFormatting',
] as const
export type FormatShortcutId = typeof FORMAT_SHORTCUT_IDS[number]

export function useFastDocViewFormatting(options: {
  editor: FastDocViewFormatEditor
  /** The editing host (the scroller's viewport). */
  host: Ref<HTMLElement | null>
  headings: Ref<readonly FastDocViewHeading[]>
  /** Changes when the drawn content changes (a format edit redrawn): the looks are read again. */
  contentVersion: () => number
  /** The bar is on screen: the selection's looks are read only then (the keys work either way). */
  barShown: () => boolean
}) {
  const { editor, host, headings } = options
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()

  /** The paragraph the selection starts in (the caret's when collapsed). */
  const selectionBlock = ref<number | null>(null)
  const looks = ref({ bold: false, italic: false, underline: false })
  function refreshLooks() {
    if (!options.barShown()) return
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!anchor || !host.value?.contains(anchor)) return
    looks.value = editor.selectionLooks()
    selectionBlock.value = editor.captureFormatTarget()?.places?.[0].block ?? editor.caretBlock.value
    const drawn = readRunLooks(selection!)
    // a caret format (a size or colour set with nothing selected): shown as the text typed next will look
    const pending = editor.caretFormatHere()?.format
    runLooks.value = !pending ? drawn : {
      sizePt: pending.fontSizeHalfPoints ? pending.fontSizeHalfPoints / 2 : drawn.sizePt,
      color: pending.color === undefined ? drawn.color : pending.color && pending.color !== 'auto' ? pending.color.toUpperCase() : null,
      highlight: pending.highlight === undefined ? drawn.highlight
        : pending.highlight === 'none' ? null : HIGHLIGHT_CSS[pending.highlight]?.slice(1).toUpperCase() ?? drawn.highlight,
    }
  }

  /** Text nodes compared for a mixed size, at most (a long selection is not walked whole). */
  const SIZE_SAMPLE = 64
  /**
   * Size, colour and highlight of the run at the selection's start, from computed styles (style reads only, no layout).
   * The size is blank when the sampled runs of a range differ.
   */
  function readRunLooks(selection: Selection): { sizePt: number | null; color: string | null; highlight: string | null } {
    const none = { sizePt: null, color: null, highlight: null }
    if (selection.rangeCount === 0 || !host.value) return none
    const range = selection.getRangeAt(0)
    // the same run B/I/U are read from (the first character inside the selection, the caret's when collapsed)
    const element = editor.firstTextInSelection()
    if (!element || !host.value.contains(element)) return none
    const style = hostWindow.getComputedStyle(element)
    const px = parseFloat(style.fontSize)
    let sizePt: number | null = Number.isFinite(px) ? Math.round(px * 0.75 * 2) / 2 : null
    if (!range.collapsed && sizePt != null) {
      const walker = hostWindow.document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
      const start = range.startContainer
      walker.currentNode = start
      let seen = 0
      for (let node: Node | null = start.nodeType === Node.TEXT_NODE ? start : walker.nextNode(); node && seen < SIZE_SAMPLE; node = walker.nextNode()) {
        if (range.comparePoint(node, 0) > 0) break      // past the range's end: the rows after it are not walked
        if (!(node as Text).data.trim() || !range.intersectsNode(node) || !node.parentElement) continue
        seen++
        if (hostWindow.getComputedStyle(node.parentElement).fontSize !== style.fontSize) { sizePt = null; break }
      }
    }
    let highlight: string | null = null
    // the run's own highlight: opaque backgrounds inside the paragraph's text only (not cell shading, not marks)
    const textRoot = element.closest('.fast-doc-view-block-text')
    for (let at: Element | null = element; at && at !== textRoot && at !== host.value; at = at.parentElement) {
      // search hits and other marks the page draws are not the document's highlight
      if (at.tagName === 'MARK' || /(^|\s)(search|spell|note-reference)/.test(at.getAttribute('class') ?? '')) continue
      const background = hostWindow.getComputedStyle(at).backgroundColor
      if (background.startsWith('rgb(')) { highlight = cssToHex(background); break }
    }
    return { sizePt, color: cssToHex(style.color), highlight }
  }
  const runLooks = shallowRef<{ sizePt: number | null; color: string | null; highlight: string | null }>({ sizePt: null, color: null, highlight: null })
  const refreshLooksSoon = useThrottleFn(refreshLooks, 80, true)
  useEventListener(hostWindow.document, 'selectionchange', refreshLooksSoon)
  watch(options.contentVersion, () => nextTick(refreshLooks))
  watch(options.barShown, (shown) => { if (shown) void nextTick(refreshLooks) })

  /** A style just applied, shown until the outline (asked again a moment after edits) catches up. */
  const appliedStyle = shallowRef<{ block: number; style: FastDocViewParagraphStyleId } | null>(null)
  watch(headings, () => { appliedStyle.value = null })

  /** The caret paragraph's style, from the outline (Heading N = outline level N). */
  const paragraphStyle = computed<FastDocViewParagraphStyleId>(() => {
    const block = selectionBlock.value ?? editor.caretBlock.value
    if (block == null) return 'Normal'
    if (appliedStyle.value?.block === block) return appliedStyle.value.style
    const list = headings.value
    let low = 0
    let high = list.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      const at = list[middle]!
      if (at.blockIndex === block) return at.level >= 1 && at.level <= 3 ? `Heading${at.level}` as FastDocViewParagraphStyleId : 'Normal'
      if (at.blockIndex < block) low = middle + 1
      else high = middle - 1
    }
    return 'Normal'
  })

  function toggle(field: 'bold' | 'italic' | 'underline') {
    const now = editor.selectionLooks()
    editor.applyRunFormat(editor.captureFormatTarget(), { [field]: !now[field] })
    refreshLooks()          // a caret format (nothing selected) shows pressed at once
  }
  function format(value: FastDocViewRunFormat) {
    editor.applyRunFormat(editor.captureFormatTarget(), value)
    refreshLooks()
  }
  function applyColor(color: string) {
    if (color !== 'auto') lastColor.value = color
    format({ color })
  }
  function applyHighlight(highlight: FastDocViewHighlight) {
    if (highlight !== 'none') lastHighlight.value = highlight
    format({ highlight })
  }
  /** `target`: the selection taken before a field took the focus (the size box). */
  function applyFontSize(points: number, target = editor.captureFormatTarget()) {
    editor.applyRunFormat(target, { fontSizeHalfPoints: Math.round(points * 2) })
    refreshLooks()
  }
  function applyStyle(style: FastDocViewParagraphStyleId) {
    const target = editor.captureFormatTarget()
    editor.applyParagraphStyle(target, style === 'Normal' ? null : style)
    // shown at once (the outline catches up a moment later and replaces it, a refused edit included)
    const block = target?.places?.[0].block ?? selectionBlock.value
    if (block != null && target) appliedStyle.value = { block, style }
  }

  /** Word's Ctrl+Space (character formatting) or Home > Font eraser (`all`: the paragraphs reset to Normal too). */
  function clearFormatting(all: boolean) {
    const target = editor.captureFormatTarget()
    editor.clearFormatting(target, all)
    refreshLooks()
    // the paragraph shown as Normal at once (the outline catches up, as applyStyle)
    const block = target?.places?.[0].block ?? selectionBlock.value
    if (all && block != null && target) appliedStyle.value = { block, style: 'Normal' }
  }

  const ACTIONS: Record<FormatShortcutId, () => void> = {
    'doc.format.bold': () => toggle('bold'),
    'doc.format.italic': () => toggle('italic'),
    'doc.format.underline': () => toggle('underline'),
    'doc.format.heading1': () => applyStyle('Heading1'),
    'doc.format.heading2': () => applyStyle('Heading2'),
    'doc.format.heading3': () => applyStyle('Heading3'),
    'doc.format.normal': () => applyStyle('Normal'),
    'doc.clearFormatting': () => clearFormatting(false),
  }
  // On the editing host, before the window's app keys (Ctrl+B toolbar, Ctrl+U user space) and the browser's own
  // contenteditable bold / italic / underline.
  useEventListener(host, 'keydown', (event: KeyboardEvent) => {
    const id = shortcuts.which(event, FORMAT_SHORTCUT_IDS)
    if (!id) return
    event.preventDefault()
    event.stopPropagation()
    ACTIONS[id]()
  }, { capture: true })

  /** "Bold (Ctrl+B)" for a tooltip. */
  function withKeys(label: string, id: FormatShortcutId): string {
    const keys = shortcuts.textFor(id)
    return keys ? `${label} (${keys})` : label
  }

  return { runLooks, captureTarget: () => editor.captureFormatTarget(), looks, paragraphStyle, lastColor, lastHighlight, toggle, applyColor, applyHighlight, applyFontSize, applyStyle, clearFormatting, withKeys }
}

/** 'rgb(r, g, b)' as 'RRGGBB' (upper case), null when not a plain rgb colour. */
function cssToHex(css: string): string | null {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css)
  return match ? match.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase() : null
}

export type FastDocViewFormatting = ReturnType<typeof useFastDocViewFormatting>
