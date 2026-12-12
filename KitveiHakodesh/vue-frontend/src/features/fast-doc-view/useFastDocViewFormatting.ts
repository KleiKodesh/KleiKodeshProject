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
  'captureFormatTarget' | 'selectionLooks' | 'applyRunFormat' | 'applyParagraphStyle' | 'caretBlock'>

/** The last colour / highlight used, for every notebook of the session (as Word's split buttons). */
const lastColor = ref('C00000')
const lastHighlight = ref<Exclude<FastDocViewHighlight, 'none'>>('yellow')

export const FORMAT_SHORTCUT_IDS = [
  'doc.format.bold', 'doc.format.italic', 'doc.format.underline',
  'doc.format.heading1', 'doc.format.heading2', 'doc.format.heading3', 'doc.format.normal',
] as const
export type FormatShortcutId = typeof FORMAT_SHORTCUT_IDS[number]

export function useFastDocViewFormatting(options: {
  editor: FastDocViewFormatEditor
  /** The editing host (the scroller's viewport). */
  host: Ref<HTMLElement | null>
  headings: Ref<readonly FastDocViewHeading[]>
  /** Changes when the drawn content changes (a format edit redrawn): the looks are read again. */
  contentVersion: () => number
}) {
  const { editor, host, headings } = options
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()

  /** The paragraph the selection starts in (the caret's when collapsed). */
  const selectionBlock = ref<number | null>(null)
  const looks = ref({ bold: false, italic: false, underline: false })
  function refreshLooks() {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!anchor || !host.value?.contains(anchor)) return
    looks.value = editor.selectionLooks()
    selectionBlock.value = editor.captureFormatTarget()?.places?.[0].block ?? editor.caretBlock.value
  }
  const refreshLooksSoon = useThrottleFn(refreshLooks, 80, true)
  useEventListener(hostWindow.document, 'selectionchange', refreshLooksSoon)
  watch(options.contentVersion, () => nextTick(refreshLooks))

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
  }
  function format(value: FastDocViewRunFormat) {
    editor.applyRunFormat(editor.captureFormatTarget(), value)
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
  }
  function applyStyle(style: FastDocViewParagraphStyleId) {
    const target = editor.captureFormatTarget()
    editor.applyParagraphStyle(target, style === 'Normal' ? null : style)
    // shown at once (the outline catches up a moment later and replaces it, a refused edit included)
    const block = target?.places?.[0].block ?? selectionBlock.value
    if (block != null && target) appliedStyle.value = { block, style }
  }

  const ACTIONS: Record<FormatShortcutId, () => void> = {
    'doc.format.bold': () => toggle('bold'),
    'doc.format.italic': () => toggle('italic'),
    'doc.format.underline': () => toggle('underline'),
    'doc.format.heading1': () => applyStyle('Heading1'),
    'doc.format.heading2': () => applyStyle('Heading2'),
    'doc.format.heading3': () => applyStyle('Heading3'),
    'doc.format.normal': () => applyStyle('Normal'),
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

  return { captureTarget: () => editor.captureFormatTarget(), looks, paragraphStyle, lastColor, lastHighlight, toggle, applyColor, applyHighlight, applyFontSize, applyStyle, withKeys }
}

export type FastDocViewFormatting = ReturnType<typeof useFastDocViewFormatting>
