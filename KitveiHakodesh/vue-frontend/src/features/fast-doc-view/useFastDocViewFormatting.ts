/**
 * Editing mode's formatting state and actions, shared by the formatting bar and the keyboard: what the selection looks
 * like now (bold / italic / underline at the caret, the paragraph's style), the last colour and highlight used (the
 * split buttons' main halves apply them), and the editing shortcuts (doc.format.*), matched on the editing host only
 * (the focus in the text, as in Word), so they win over the app's keys on the same combination while typing.
 */
import { computed, nextTick, ref, shallowRef, watch, type Ref } from 'vue'
import { useEventListener, useMutationObserver } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import type { FastDocViewCaseChange, FastDocViewHighlight, FastDocViewParagraphStyleId, FastDocViewRunFormat, FastDocViewUnderlineStyle } from '@/webview-host/notebooksApi'
import type { FastDocViewHeading } from '@/webview-host/fastDocViewApi'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import { grownFontSize } from './fastDocViewFontChoices'
import { useWhenInputRests } from './useWhenInputRests'
import { selectedText } from './fastDocViewSelectedDrawing'

export type FastDocViewFormatEditor = Pick<ReturnType<typeof useFastDocViewEditor>,
  'captureFormatTarget' | 'commandInTurn' | 'pendingFormatHere' | 'caretFormatVersion' | 'firstTextInSelection' | 'selectionLooks' | 'applyRunFormat' | 'applyParagraphStyle' | 'clearFormatting' | 'caretBlock'>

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
  'doc.format.growFont', 'doc.format.shrinkFont', 'doc.format.changeCase', 'doc.format.subscript', 'doc.format.superscript', 'doc.format.fontDialog',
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
  openFontDialog: () => void
}) {
  const { editor, host, headings } = options
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()

  /** The paragraph the selection starts in (the caret's when collapsed). */
  const selectionBlock = ref<number | null>(null)
  const looks = ref({ bold: false, italic: false, underline: false })
  function refreshLooks(always = false) {
    if (!always && !options.barShown()) return
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!anchor || !host.value?.contains(anchor)) {
      // not pressed in the text yet: the document's start, where Word's caret is when a file opens
      const first = runLooks.value.fontName === null ? host.value?.querySelector('.fast-doc-view-block-text') : null
      if (first) runLooks.value = looksOfRun(firstRunOf(first), null)
      return
    }
    looks.value = editor.selectionLooks()
    selectionBlock.value = editor.captureFormatTarget(false)?.places?.[0].block ?? editor.caretBlock.value
    const drawn = readRunLooks(selection!)
    // a format sent and not drawn yet, or a caret format (a size or colour set with nothing selected): shown as the text will look
    const pending = editor.pendingFormatHere()
    runLooks.value = pending ? withFormat(pending.clear ? CLEARED : drawn, pending.format) : drawn
  }
  /** Text whose formatting is being cleared, until it is drawn: what its paragraph's style gives is not known here, and stays blank. */
  const CLEARED: RunLooks = { sizePt: null, color: null, highlight: null, fontName: '', strike: false, superscript: false, subscript: false }
  const sizeWith = (now: number | null, format: FastDocViewRunFormat) => {
    const size = format.fontSizeHalfPoints ? format.fontSizeHalfPoints / 2 : now
    return size !== null && format.growSteps ? grownFontSize(size, format.growSteps) : size
  }
  /** `look` with run format `format` on it. */
  const withFormat = (look: RunLooks, format: FastDocViewRunFormat): RunLooks => ({
    ...look,
    sizePt: sizeWith(look.sizePt, format),
    color: format.color === undefined ? look.color : format.color && format.color !== 'auto' ? format.color.toUpperCase() : null,
    highlight: format.highlight === undefined ? look.highlight
      : format.highlight === 'none' ? null : HIGHLIGHT_CSS[format.highlight]?.slice(1).toUpperCase() ?? look.highlight,
    // the Font group's: pressed / shown as pending, so a second press turns it off
    fontName: format.fontName === undefined ? look.fontName : format.fontName || null,
    strike: format.strike ?? look.strike,
    superscript: format.vertAlign === undefined ? look.superscript : format.vertAlign === 'superscript',
    subscript: format.vertAlign === undefined ? look.subscript : format.vertAlign === 'subscript',
  })
  /**
   * A command just sent shows its state at once; what the edit really gave (a refused one: nothing) is read after. (LibreOffice
   * sets one button's state by hand, superscript's off with subscript and the other way: SfxBindings::SetState in txtattr.cxx
   * SwTextShell::ExecCharAttr.)
   */
  function showSent(format: FastDocViewRunFormat) {
    // (later: as it is where the selection is by then, the formats on their way with it; another key may have come, or the caret gone elsewhere)
    if (isInKey()) setTimeout(() => refreshLooks(), KEY_SHOWN_AFTER_MS)
    else showSentNow(format)
  }
  /**
   * What the ribbon shows of a command, a key's 50 ms later, as VS Code's (menuService.ts MenuImpl: a context key's change is told after `eventDebounceDelay`, 50; LibreOffice 300,
   * bindings.cxx SfxBindings::Invalidate, TIMEOUT_FIRST). Sooner it asks for a frame, and till that one is drawn Chromium holds the service's answer back (serviceReplyBuffer.ts): bold by
   * Ctrl+B was drawn a frame late for its button's sake.
   */
  const isInKey = () => isKeysCommand || hostWindow.event?.type === 'keydown'
  /** A key's command runs, maybe in its turn after the key (commandInTurn). */
  let isKeysCommand = false
  const KEY_SHOWN_AFTER_MS = 50
  function showSentNow(format: FastDocViewRunFormat) {
    refreshLooks()
    if (!options.barShown()) return
    runLooks.value = withFormat(runLooks.value, { ...format, growSteps: undefined })      // its steps are counted: refreshLooks has the formats sent
    const { bold, italic, underline } = looks.value
    looks.value = { bold: format.bold ?? bold, italic: format.italic ?? italic, underline: format.underline ?? (format.underlineStyle ? format.underlineStyle !== 'none' : underline) }
    refreshLooksSoon()
  }

  /** Text nodes compared for a mixed size, at most (a long selection is not walked whole). */
  const SIZE_SAMPLE = 64
  /**
   * Size, colour and highlight of the run at the selection's start, from computed styles (style reads only, no layout).
   * The size is blank when the sampled runs of a range differ.
   */
  /** The element of the first text in `root` (an empty paragraph: its own). */
  function firstRunOf(root: Element): Element {
    const walker = hostWindow.document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data.trim() && node.parentElement) return node.parentElement
    return root
  }
  function readRunLooks(selection: Selection): RunLooks {
    const none: RunLooks = { sizePt: null, color: null, highlight: null, fontName: null, strike: false, superscript: false, subscript: false }
    if (selection.rangeCount === 0 || !host.value) return none
    const range = selection.getRangeAt(0)
    // the same run B/I/U are read from (the first character inside the selection, the caret's when collapsed)
    const element = editor.firstTextInSelection()
    if (!element || !host.value.contains(element)) return none
    return looksOfRun(element, range)
  }
  /** The look of the run `element` is in; `range`: the selection whose runs' sizes are compared (null: none). */
  function looksOfRun(element: Element, range: Range | null): RunLooks {
    const style = hostWindow.getComputedStyle(element)
    const px = parseFloat(style.fontSize)
    let sizePt: number | null = Number.isFinite(px) ? Math.round(px * 0.75 * 2) / 2 : null
    if (range && !range.collapsed && sizePt != null) {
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
    // strike / sub / superscript: on the run or a span around it inside the paragraph's text
    let strike = false, superscript = false, subscript = false
    const paragraphText = element.closest('.fast-doc-view-block-text')
    for (let at: Element | null = element; at && at !== paragraphText && at !== host.value; at = at.parentElement) {
      const own = hostWindow.getComputedStyle(at)
      if (own.textDecorationLine.includes('line-through') || /linear-gradient/.test(own.backgroundImage)) strike = true
      if (own.verticalAlign === 'super') superscript = true
      else if (own.verticalAlign === 'sub') subscript = true
    }
    const fontName = style.fontFamily.split(',')[0]?.trim().replace(/^["']|["']$/g, '') || null
    let highlight: string | null = null
    // the run's own highlight: opaque backgrounds inside the paragraph's text only (not cell shading, not marks)
    const textRoot = element.closest('.fast-doc-view-block-text')
    for (let at: Element | null = element; at && at !== textRoot && at !== host.value; at = at.parentElement) {
      // search hits and other marks the page draws are not the document's highlight
      if (at.tagName === 'MARK' || /(^|\s)(search|spell|note-reference)/.test(at.getAttribute('class') ?? '')) continue
      const background = hostWindow.getComputedStyle(at).backgroundColor
      if (background.startsWith('rgb(')) { highlight = cssToHex(background); break }
    }
    return { sizePt, color: cssToHex(style.color), highlight, fontName, strike, superscript, subscript }
  }
  const runLooks = shallowRef<RunLooks>({ sizePt: null, color: null, highlight: null, fontName: null, strike: false, superscript: false, subscript: false })
  // while keys or caret moves go on nothing is read (style reads of the run and its parents, up to 64 runs of a selection)
  const refreshLooksSoon = useWhenInputRests(() => refreshLooks())
  useEventListener(hostWindow.document, 'selectionchange', refreshLooksSoon)
  watch(options.contentVersion, refreshLooksSoon)
  // the first rows drawn after the ribbon (the file just opened): its start's look, read once
  const { stop: stopFirstLook } = useMutationObserver(host, () => {
    if (runLooks.value.fontName === null) refreshLooksSoon()
    else stopFirstLook()
  }, { childList: true, subtree: true })
  watch(editor.caretFormatVersion, () => nextTick(() => refreshLooks()))
  watch(options.barShown, (shown) => { if (shown) void nextTick(() => refreshLooks()) })

  /** A style just applied, shown until the outline (asked again a moment after edits) catches up. */
  const appliedStyle = shallowRef<{ block: number; style: FastDocViewParagraphStyleId } | null>(null)
  watch(headings, () => { appliedStyle.value = null })

  /** Not over an outline read since the command: that one is newer. */
  function showStyle(block: number, style: FastDocViewParagraphStyleId): void {
    const read = headings.value, show = () => { if (headings.value === read) appliedStyle.value = { block, style } }
    if (isInKey()) setTimeout(show, KEY_SHOWN_AFTER_MS)
    else show()
  }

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
    format({ [field]: !now[field] })
  }
  function format(value: FastDocViewRunFormat) {
    editor.applyRunFormat(editor.captureFormatTarget(), value)
    showSent(value)
  }
  function applyColor(color: string) {
    if (color !== 'auto') lastColor.value = color
    format({ color })
  }
  function applyHighlight(highlight: FastDocViewHighlight) {
    if (highlight !== 'none') lastHighlight.value = highlight
    format({ highlight })
  }
  /**
   * The run's look at the selection as it is this moment, for a command that acts by it: the look shown comes later than the
   * caret, and not at all while the ribbon is hidden. LibreOffice: txtattr.cxx SwTextShell::ExecCharAttr (super / subscript,
   * small caps, underline) and ExecCharAttrArgs (grow / shrink) read GetCurAttr in the command itself.
   */
  function runLooksNow(): RunLooks {
    refreshLooks(true)
    return runLooks.value
  }
  /** Strikethrough on / off from what the selection is now. */
  function toggleStrike() {
    format({ strike: !runLooksNow().strike })
  }
  /** Word's Ctrl+Shift+= / Ctrl+=: superscript / subscript, again back to the baseline. */
  function toggleVertAlign(kind: 'superscript' | 'subscript') {
    format({ vertAlign: runLooksNow()[kind] ? 'baseline' : kind })
  }
  function applyUnderlineStyle(style: FastDocViewUnderlineStyle) {
    format({ underlineStyle: style })
  }
  function applyFontName(name: string, target = editor.captureFormatTarget()) {
    editor.applyRunFormat(target, { fontName: name })
    showSent({ fontName: name })
  }
  /** Grow / Shrink Font (Ctrl+Shift+> / <): each run 2 pt from its own size, as LibreOffice; runs without one from the size shown. */
  function growFont(steps: number) {
    const element = editor.firstTextInSelection()
    // not known (being cleared, several sizes): as its first text is drawn
    const size = runLooksNow().sizePt ?? (element && host.value?.contains(element) ? looksOfRun(element, null).sizePt : null) ?? 11
    // a caret: the size the text typed next gets (the step from the size now, a pending one included)
    if (hostWindow.getSelection()?.isCollapsed) { applyFontSize(grownFontSize(size, steps)); return }
    format({ growSteps: steps, growBaseHalfPoints: Math.round(size * 2) })
  }
  /** Word's Change Case (the Aa menu, Shift+F3); at a caret, the word around it. */
  function changeCase(mode: FastDocViewCaseChange) {
    const selection = hostWindow.getSelection()
    if (selection?.isCollapsed) selectWordAtCaret(selection)
    format({ changeCase: mode })
  }
  /**
   * Word's Shift+F3: lowercase -> UPPERCASE -> Capitalize Each Word -> lowercase, from what the selection's text is now
   * (its drawn start, at most a few thousand characters, is read). Mixed text goes to lowercase.
   */
  function cycleCase() {
    const selection = hostWindow.getSelection()
    if (selection?.isCollapsed) selectWordAtCaret(selection)
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const text = (range ? selectedText(range) : '').slice(0, 4000)
    const letters = text.replace(/[^\p{L}]/gu, '')
    // all lowercase (or no cased letters) -> upper; all uppercase -> Capitalize Each Word, or lower when that changes
    // nothing ("A B": the cycle never sticks); anything else -> lower
    const titled = text.toLowerCase().replace(/(^|[^\p{L}'])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
    const mode: FastDocViewCaseChange = letters === letters.toLowerCase() ? 'upper'
      : letters === letters.toUpperCase() && titled !== text ? 'title' : 'lower'
    changeCase(mode)
  }
  /** Word's Change Case at a caret: the word around it (letters and digits of the caret's text node). */
  function selectWordAtCaret(selection: Selection) {
    const node = selection.anchorNode
    if (!node || node.nodeType !== Node.TEXT_NODE) return
    const data = (node as Text).data
    const isWord = (ch: string | undefined) => !!ch && /[\p{L}\p{N}'\u05f3\u05f4]/u.test(ch)
    let from = selection.anchorOffset, to = from
    while (from > 0 && isWord(data[from - 1])) from--
    while (to < data.length && isWord(data[to])) to++
    if (from < to) selection.setBaseAndExtent(node, from, node, to)
  }
  /** Ctrl+D, the ribbon's launcher: the merged dialog on its Font tab (the page draws it: FastDocViewTextDialog). */
  const openFontDialog = () => {
    refreshLooks(true)      // the looks are not followed while the ribbon is hidden
    options.openFontDialog()
  }

  /** `target`: the selection taken before a field took the focus (the size box). */
  function applyFontSize(points: number, target = editor.captureFormatTarget()) {
    const size = { fontSizeHalfPoints: Math.round(points * 2) }
    editor.applyRunFormat(target, size)
    showSent(size)
  }
  function applyStyle(style: FastDocViewParagraphStyleId) {
    const target = editor.captureFormatTarget()
    editor.applyParagraphStyle(target, style === 'Normal' ? null : style)
    // shown at once (the outline catches up a moment later and replaces it, a refused edit included)
    const block = target?.places?.[0].block ?? selectionBlock.value
    if (block != null && block >= 0 && target) showStyle(block, style)
  }

  /** Word's Ctrl+Space (character formatting) or Home > Font eraser (`all`: the paragraphs reset to Normal too). */
  function clearFormatting(all: boolean) {
    const target = editor.captureFormatTarget()
    editor.clearFormatting(target, all)
    refreshLooks()
    // the paragraph shown as Normal at once (the outline catches up, as applyStyle)
    const block = target?.places?.[0].block ?? selectionBlock.value
    if (all && block != null && block >= 0 && target) showStyle(block, 'Normal')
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
    'doc.format.growFont': () => growFont(1),
    'doc.format.shrinkFont': () => growFont(-1),
    'doc.format.changeCase': cycleCase,
    'doc.format.subscript': () => toggleVertAlign('subscript'),
    'doc.format.superscript': () => toggleVertAlign('superscript'),
    'doc.format.fontDialog': openFontDialog,
  }
  // On the editing host, before the window's app keys (Ctrl+B toolbar, Ctrl+U user space) and the browser's own
  // contenteditable bold / italic / underline.
  useEventListener(host, 'keydown', (event: KeyboardEvent) => {
    const id = shortcuts.which(event, FORMAT_SHORTCUT_IDS)
    if (!id) return
    event.preventDefault()
    event.stopPropagation()
    editor.commandInTurn(() => {
      isKeysCommand = true
      try { ACTIONS[id]() } finally { isKeysCommand = false }
    })
  }, { capture: true })

  /** "Bold (Ctrl+B)" for a tooltip. */
  function withKeys(label: string, id: FormatShortcutId): string {
    const keys = shortcuts.textFor(id)
    return keys ? `${label} (${keys})` : label
  }

  /** The ribbon's button, as its key (VS Code: a menu, a button and a key run one command, editorExtensions.ts Command.runCommand). */
  const inTurn = <A extends unknown[]>(command: (...args: A) => void) => (...args: A) => editor.commandInTurn(() => command(...args))
  return {
    runLooks, runLooksNow, captureTarget: () => editor.captureFormatTarget(), looks, paragraphStyle, lastColor, lastHighlight, withKeys,
    toggle: inTurn(toggle), applyColor: inTurn(applyColor), applyHighlight: inTurn(applyHighlight), applyFontSize: inTurn(applyFontSize), applyStyle: inTurn(applyStyle),
    clearFormatting: inTurn(clearFormatting), toggleStrike: inTurn(toggleStrike), toggleVertAlign: inTurn(toggleVertAlign), applyUnderlineStyle: inTurn(applyUnderlineStyle),
    applyFontName: inTurn(applyFontName), growFont: inTurn(growFont), changeCase: inTurn(changeCase), cycleCase: inTurn(cycleCase), openFontDialog: inTurn(openFontDialog),
  }
}

/** What the run at the selection's start looks like (size blank when the sampled runs differ). */
export interface RunLooks {
  sizePt: number | null
  color: string | null
  highlight: string | null
  fontName: string | null
  strike: boolean
  superscript: boolean
  subscript: boolean
}

/** 'rgb(r, g, b)' as 'RRGGBB' (upper case), null when not a plain rgb colour. */
function cssToHex(css: string): string | null {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css)
  return match ? match.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase() : null
}

export type FastDocViewFormatting = ReturnType<typeof useFastDocViewFormatting>
