/**
 * Editing mode's More > Clipboard group: paste (the page never pastes by itself), the paste options, and the Format Painter.
 *
 * Paste, as VS Code: the editing host's `paste` event is handled and stopped (clipboardUtils.ts createClipboardPasteEvent ->
 * setHandled: preventDefault + stopImmediatePropagation), its text/plain and text/html read, and the editor makes one edit of
 * its own (one undo step, local: only the paste's range is sent; the blocks between need not be drawn). HTML from Word, a web
 * page or our own copy becomes docx paragraphs and runs (fastDocViewPasteHtml.ts).
 *
 * Paste options, as VS Code's post-paste widget (dropOrPasteInto/browser/postEditWidget.ts PostEditWidgetManager
 * applyEditAndShowIfNeeded / show: a button at the pasted range after the paste; picking another option runs
 * `model.undo()` and applies that edit instead; any caret move disposes it - onDidChangeCursorPosition) and Word's paste
 * options button (Keep Source Formatting / Merge Formatting / Keep Text Only; a lone Ctrl after a paste opens it, then K / M /
 * T pick). VS Code's key for it, editor.changePasteType (copyPasteController.ts changePasteTypeCommandId), is Ctrl+. here.
 *
 * Format Painter, as LibreOffice's format paintbrush (sw/source/uibase/uiview/formatclipboard.cxx SwFormatClipboard::Copy /
 * Paste / Erase; sw/source/uibase/docvw/edtwin.cxx: Esc erases it, KeyInput; a click or selection applies it, MouseButtonUp)
 * and Word's button: one click = applied once (m_bPersistentCopy false: Paste erases it), a double click = kept until Esc or the
 * button again (m_bPersistentCopy true). Copied from the character at the selection's end (SwFormatClipboard::Copy moves the
 * cursor one character back from a forward selection's point; a caret: the character after it) - the run looks are read where
 * the formatting bar reads them (the selection's first text), which is that character for a caret, not checked for a
 * selection. Paragraph formatting (the style) is applied unless the selection lies inside one paragraph
 * (edtwin.cxx MouseButtonUp: bNoParagraphFormats = HasSelection && IsSelOnePara && !IsSelFullPara). Ctrl+Shift+C / Ctrl+Shift+V
 * copy / apply the formatting without the brush, as Word.
 */
import { elementOfNode, ROW_ELSEWHERE } from './fastDocViewEditorParts'
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { logged } from '@/utils/errorLog'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import type { FastDocViewHighlight, FastDocViewParagraphStyleId, FastDocViewPastedParagraph, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import { htmlToPasteBlocks, htmlToPasteParagraphs, nearestHighlight, pastedParagraphs, pastedBlocks, pastedTable, pasteParagraphLines, pasteTableOf, type FastDocViewPasteOption } from './fastDocViewPasteHtml'
import { pastedTextLines } from './fastDocViewPasteText'
import { COPY_ID_TYPE, copyUnderWay } from './fastDocViewClipboardWriting'
import type { FastDocViewPasteBuilt } from './fastDocViewEditing'
import type { FastDocViewFormatting } from './useFastDocViewFormatting'
import type { useFastDocViewEditor } from './useFastDocViewEditor'

type Editor = Pick<ReturnType<typeof useFastDocViewEditor>, 'pasteContent' | 'undo' | 'captureFormatTarget' | 'commandInTurn' | 'selectionLooks' | 'applyRunFormat' | 'applyParagraphStyle' | 'cutSelection' | 'copySelection'>
type Place = { block: number; offset: number }

export const CLIPBOARD_SHORTCUT_IDS = ['doc.pasteOptions', 'doc.copyFormat', 'doc.pasteFormat'] as const

/** The formatting the painter carries (LibreOffice's SwFormatClipboard item sets, for what a notebook formats). */
export interface FastDocViewCopiedFormat {
  run: FastDocViewRunFormat
  style: FastDocViewParagraphStyleId
}

/** What a paste reads: the clipboard's HTML (a rich paste) and its plain text; `picture`: it holds a picture's own data. */
export interface ClipboardContent { html: string | null; text: string; picture?: boolean }

/** The system clipboard's content, read in `hostWindow` (at the press that asked, while the click's focus holds). */
async function readClipboardContent(hostWindow: Window): Promise<ClipboardContent> {
  const clipboard = hostWindow.navigator.clipboard
  try {
    const content: ClipboardContent = { html: null, text: '' }
    // unsanitized: Chromium's cleaned HTML has lost Word's style sheet (this HTML is only parsed, never put in the page)
    const read = clipboard.read.bind(clipboard) as (options?: { unsanitized: string[] }) => Promise<ClipboardItems>
    for (const item of await read({ unsanitized: ['text/html'] }).catch(() => read())) {
      if (item.types.includes('text/html')) content.html = await (await item.getType('text/html')).text()
      if (item.types.some((type) => type.startsWith('image/'))) content.picture = true
      if (item.types.includes('text/plain')) content.text = await (await item.getType('text/plain')).text()
    }
    return content
  } catch {
    return { html: null, text: await clipboard.readText() }
  }
}

export function useFastDocViewClipboard(options: {
  editor: Editor
  formatting: FastDocViewFormatting
  /** The editing host (the scroller's viewport). */
  host: Ref<HTMLElement | null>
  /** Has `listener` told of every edit made, an undo too, whoever made it, when it is drawn; not of letters drawn in their key. */
  onEdited: (listener: () => void) => void
}) {
  const { editor, formatting, host } = options
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()

  // ── Paste ──

  /** The last paste, while its options can still change it (VS Code's PostEditWidget: until the caret moves). */
  interface LastPaste { content: ClipboardContent; option: FastDocViewPasteOption; /** What it was put over. */ over: [Place, Place] }
  const lastPaste = shallowRef<LastPaste | null>(null)
  /** Where the options button shows (window coordinates of the paste's end), live with scrolling. */
  const optionsAnchor = ref<{ x: number; y: number } | null>(null)
  const optionsMenuOpen = ref(false)
  /** Pastes waiting or running (the live test's settle flag; a second paste waits for the first). */
  const pasting = ref(0)
  /** Counts dismissals (a key, a click): a paste that finishes after one shows no options (its undo would take back that key). */
  let dismissals = 0

  /** What a paste of `content` sends as `option`: its lines, for a rich paste the paragraphs' runs and styles, and one with a table in it, with the table it begins with (`isAll`: with nothing after it; `isTooBig`: too big a one, its text alone). */
  function buildPaste(content: ClipboardContent, option: FastDocViewPasteOption): FastDocViewPasteBuilt & { isAll?: boolean; isTooBig?: boolean } {
    if (option === 'textOnly' || !content.html) return { lines: pastedTextLines(content.text) }
    const copied = new hostWindow.DOMParser().parseFromString(content.html, 'text/html')
    const read = htmlToPasteBlocks(copied), isTooBig = read === 'tooBig'
    const parsed = htmlToPasteParagraphs(copied), blocks = isTooBig ? null : read, cells = blocks && pasteTableOf(copied, blocks)
    const tables = blocks ? { tables: { blocks: () => pastedBlocks(blocks, option), ...(cells && { cells: () => pastedTable(cells.table, option) }) }, isAll: cells?.isAll } : {}
    if (parsed.length === 0) return { lines: pastedTextLines(content.text), ...tables }
    return { lines: pasteParagraphLines(parsed), paragraphs: pastedParagraphs(parsed, option), ...tables, isTooBig }
  }

  /**
   * Pastes `content` as `asked` over the selection (or over `at`: an option changed); the options button follows it. A copy of ours still being made: over what is selected now, in its turn among the
   * keys, once that is known (`content` awaited there).
   */
  async function paste(content: ClipboardContent | Promise<ClipboardContent>, asked?: FastDocViewPasteOption, at?: [Place, Place]): Promise<void> {
    pasting.value++
    const dismissedBefore = dismissals
    const read: { content: ClipboardContent; option: FastDocViewPasteOption; isAll?: boolean; isTooBig?: boolean }[] = []
    const build = (content: ClipboardContent): FastDocViewPasteBuilt | null => {
      if (!content.text && !content.html && !content.picture) return null
      // Word's default for content from another document or the web: Keep Source Formatting
      const option = asked ?? (content.html ? 'keepSource' : 'textOnly')
      const { isAll, isTooBig, ...built } = buildPaste(content, option)
      read.push({ content, option, isAll, isTooBig })
      // STOPGAP, goes when pictures can be pasted: LibreOffice then deletes the selection and puts the picture in its place,
      // one undo step (swdtflvr.cxx SwTransferable::PasteData bDelSel, wrtsh1.cxx SwWrtShell::InsertGraphic). Without a
      // picture to put there, a clipboard holding nothing else leaves the text and the selection as they are.
      const pictureInHtml = /<(img|svg)\b/i.test(content.html ?? '')
      const holdsText = built.lines.some((line) => line.trim() !== '')
      if (pictureInHtml || (content.picture && !holdsText)) {
        if (!at) showToast(t('fastDocView.clipboard.picturesNotPasted'))
        if (!holdsText) return null
      }
      return built
    }
    try {
      let made: Awaited<ReturnType<Editor['pasteContent']>>
      if (content instanceof Promise) made = await editor.pasteContent(async () => build(await content), undefined, at)
      else {
        const built = build(content)
        if (!built) return
        made = await editor.pasteContent(built.lines, built.paragraphs, at, built.tables)
      }
      if (!made) { lastPaste.value = null; return }
      const { content: pasted, option, isAll, isTooBig } = read[0]!
      // ours, not LibreOffice's, which leaves them out without a word (tblcpy.cxx SwTable::InsNewTable; fecopy.cxx SwFEShell::Paste: the first table alone)
      if (isTooBig) showToast(t('fastDocView.clipboard.tableTooBig'))
      else if (made.cellsLeftOut) showToast(t('fastDocView.clipboard.cellsLeftOut'))
      else if (made.isOfCells && !isAll) showToast(t('fastDocView.clipboard.onlyTablePasted'))
      // options only where they differ (HTML on the clipboard), as Word shows them for formatted content
      lastPaste.value = pasted.html && dismissals === dismissedBefore ? { content: pasted, option, over: made.over } : null
      placeOptionsSoon()
    } finally {
      pasting.value--
    }
  }

  /** Another option for the last paste: taken back (one undo step) and made again (VS Code postEditWidget onDidSelectEdit). */
  function changeOption(option: FastDocViewPasteOption): void {
    const last = lastPaste.value
    optionsMenuOpen.value = false
    if (!last || last.option === option) return
    lastPaste.value = null
    editor.undo()
    void paste(last.content, option, [{ ...last.over[0] }, { ...last.over[1] }]).catch(logged('useFastDocViewClipboard: paste option'))
  }

  /**
   * The options over, their button still drawn till the undo asked for is: a button taken away in the key asks for a frame, and until that is drawn
   * Chromium holds the undo's answer back (serviceReplyBuffer.ts), so the undo came a frame late. VS Code's goes with the edit too
   * (postEditWidget.ts PostEditWidgetManager: onDidChangeModelContent -> clear).
   */
  const isLeaving = ref(false)
  function dismissOptions(withUndo = false): void {
    dismissals++
    lastPaste.value = null
    optionsMenuOpen.value = false
    isLeaving.value = withUndo && !!optionsAnchor.value
    if (!isLeaving.value) optionsAnchor.value = null
  }
  // (an undo from the ribbon, another window's edit: an option chosen after it would undo that, not the paste. The paste's own edits are told before it is the last paste)
  options.onEdited(() => { if (lastPaste.value || isLeaving.value) dismissOptions() })

  /** The caret after the paste (the editor puts it at the paste's end once drawn): the button is placed there. */
  let placing = 0
  function placeOptionsSoon(): void {
    const token = ++placing
    let frames = 0
    const tick = () => {
      if (token !== placing || !lastPaste.value) return
      if (placeOptions() || ++frames > 60) return
      hostWindow.requestAnimationFrame(tick)
    }
    hostWindow.requestAnimationFrame(tick)
  }
  /** The options button at the caret (the paste's end); false while the caret is not in the text yet. */
  function placeOptions(): boolean {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || !host.value?.contains(selection.anchorNode)) return false
    // (in a row of a long table whose page is not drawn: no box)
    if (elementOfNode(selection.anchorNode!)?.closest(ROW_ELSEWHERE)) { optionsAnchor.value = null; return true }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0) return false
    // the caret scrolled out of the text's view: the button hides until it is back
    const view = host.value.getBoundingClientRect()
    if (rect.bottom < view.top || rect.top > view.bottom || rect.right < view.left || rect.left > view.right) { optionsAnchor.value = null; return true }
    optionsAnchor.value = { x: rect.left, y: rect.bottom }
    return true
  }
  // the button follows the text while it scrolls (dropdowns follow their button), and goes when the caret moves away
  useEventListener(host, 'scroll', () => { if (lastPaste.value) placeOptions() }, { capture: true, passive: true })
  useEventListener(hostWindow, 'resize', () => { if (lastPaste.value) placeOptions() })

  useEventListener(host, 'paste', (event: ClipboardEvent) => {
    const data = event.clipboardData
    // never the browser's own paste (it would put HTML into the page): VS Code's setHandled
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!data) return
    const html = data.types.includes('text/html') ? data.getData('text/html') : ''
    const content: ClipboardContent = { html: html || null, text: data.getData('text/plain'), picture: [...data.files].some((file) => file.type.startsWith('image/')) }
    const copied = copyUnderWay({ ...content, id: data.getData(COPY_ID_TYPE) })
    if (!copied && !content.text && !content.html && !content.picture) return
    dismissOptions()
    void paste(copied ? copied.then((own) => own ?? content) : content).catch(logged('useFastDocViewClipboard: paste'))
  }, { capture: true })

  /** The right-click menu's paste: the window's clipboard read (no paste event), HTML included where it has it. */
  async function pasteFromClipboard(option?: FastDocViewPasteOption): Promise<void> {
    const held = await readClipboardContent(hostWindow), copied = copyUnderWay({ ...held, id: null })
    const content = copied ? copied.then((own) => own ?? held) : held
    if (!copied && !held.text && !held.html && !held.picture) return
    dismissOptions()
    await paste(content, option)
  }

  // ── Format Painter ──

  const copiedFormat = shallowRef<FastDocViewCopiedFormat | null>(null)
  /** The brush is on: 'once' (one click on the button) or 'sticky' (a double click), null when off. */
  const painter = ref<'once' | 'sticky' | null>(null)

  /** The formatting at the selection now (B / I / U, colour, highlight, size, paragraph style). */
  function readFormat(): FastDocViewCopiedFormat {
    const looks = editor.selectionLooks()
    const runLooks = formatting.runLooksNow()
    const run: FastDocViewRunFormat = { bold: looks.bold, italic: looks.italic, underline: looks.underline }
    // black text is the automatic colour (the page draws auto text black)
    run.color = runLooks.color && runLooks.color !== '000000' ? runLooks.color : 'auto'
    run.highlight = runLooks.highlight ? nearestHighlight(runLooks.highlight) as Exclude<FastDocViewHighlight, 'none'> : 'none'
    if (runLooks.sizePt != null) run.fontSizeHalfPoints = Math.round(runLooks.sizePt * 2)
    return { run, style: formatting.paragraphStyle.value }
  }

  function copyFormat(): void {
    editor.commandInTurn(() => { copiedFormat.value = readFormat() })
  }

  /** The copied formatting onto the selection (LibreOffice SwFormatClipboard::Paste); a once-brush ends (Erase). */
  const pasteFormat = () => editor.commandInTurn(pasteFormatNow)
  function pasteFormatNow(): void {
    const format = copiedFormat.value
    if (!format) { showToast(t('fastDocView.clipboard.noFormatCopied')); return }
    const target = editor.captureFormatTarget()
    if (!target) return
    const places = target.places
    const caret = !!places && places[0].block === places[1].block && places[0].offset === places[1].offset
    const insideOne = !!places && places[0].block === places[1].block && !caret
    // edtwin.cxx MouseButtonUp: character formats on a selection; paragraph formats unless it lies inside one paragraph
    // (a caret, "no selection at all", takes the paragraph formats only)
    if (!caret) editor.applyRunFormat(target, { ...format.run })
    if (!insideOne) editor.applyParagraphStyle(target, format.style === 'Normal' ? null : format.style)
    if (painter.value === 'once') painter.value = null
  }

  /** The button: a click copies and paints once, a double click paints until Esc; pressed while on, it goes off. */
  function togglePainter(sticky: boolean): void {
    if (painter.value && !sticky) { painter.value = null; return }
    copyFormat()
    painter.value = sticky ? 'sticky' : 'once'
  }

  // the brush paints the selection a press in the text made (LibreOffice: MouseButtonUp)
  useEventListener(host, 'pointerup', (event: PointerEvent) => {
    // a press on the scroller itself (its scrollbar) selects nothing
    if (!painter.value || event.button !== 0 || event.target === host.value) return
    // the selection is the one this press made once the browser has updated it
    hostWindow.setTimeout(() => { if (painter.value) pasteFormat() }, 0)
  })

  // by the key's place, not its letter: K / M / T on a Hebrew layout too (as the editor's own keys, event.code)
  const optionKeys: Record<string, FastDocViewPasteOption> = { KeyK: 'keepSource', KeyM: 'merge', KeyT: 'textOnly' }
  /** Keys in the editing host. Listened on the window in capture: before the editor's own key handler (on the scroller,
   *  which stops Ctrl+Z / Ctrl+A / Ctrl+S...), so every key after a paste dismisses its options (an undo above all). */
  const inHost = (event: Event) => !!host.value && host.value.contains(event.target as Node | null)
  /** Ctrl went down and up alone after a paste: Word opens the paste options. */
  let lonelyControl = false
  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (!inHost(event)) return
    if (event.key === 'Escape' && painter.value) {
      // edtwin.cxx KeyInput: Esc erases the format paintbrush
      event.preventDefault()
      event.stopPropagation()
      painter.value = null
      return
    }
    if (optionsMenuOpen.value && !event.ctrlKey && !event.altKey && optionKeys[event.code]) {
      event.preventDefault()
      event.stopPropagation()
      changeOption(optionKeys[event.code]!)
      return
    }
    if (optionsMenuOpen.value && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      optionsMenuOpen.value = false
      return
    }
    lonelyControl = event.key === 'Control' && !event.repeat && !!lastPaste.value
    const id = shortcuts.which(event, CLIPBOARD_SHORTCUT_IDS)
    if (id) {
      event.preventDefault()
      event.stopPropagation()
      if (id === 'doc.pasteOptions') { if (lastPaste.value) optionsMenuOpen.value = !optionsMenuOpen.value }
      else if (id === 'doc.copyFormat') copyFormat()
      else pasteFormat()
      return
    }
    // VS Code's PostEditWidget goes with the next caret move or edit; modifier keys alone keep it
    // (Ctrl+S saves: neither caret nor text moves, as VS Code's widget stays on a save)
    const save = (event.ctrlKey || event.metaKey) && event.code === 'KeyS'
    const isUndo = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyZ'
    if ((lastPaste.value || isLeaving.value) && !save && !['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) dismissOptions(isUndo && !!lastPaste.value)
  }, { capture: true })
  useEventListener(hostWindow, 'keyup', (event: KeyboardEvent) => {
    if (!inHost(event)) return
    if (event.key === 'Control' && lonelyControl && lastPaste.value) optionsMenuOpen.value = !optionsMenuOpen.value
    lonelyControl = false
  }, { capture: true })
  useEventListener(host, 'pointerdown', () => { if (lastPaste.value || isLeaving.value) dismissOptions() })
  watch(host, () => { if (lastPaste.value || isLeaving.value) dismissOptions() })      // a note opened or left: its paste is not the text's

  const optionsShown = computed(() => (!!lastPaste.value || isLeaving.value) && !!optionsAnchor.value)

  return {
    pasteFromClipboard,
    cut: () => editor.cutSelection(),
    copy: () => {
      // (what is no text of the document is the browser's)
      void editor.copySelection().then((written) => { if (written === null) hostWindow.document.execCommand('copy') })
    },
    lastPaste,
    optionsShown,
    optionsAnchor,
    optionsMenuOpen,
    changeOption,
    dismissOptions,
    pasting,
    painter,
    copiedFormat,
    togglePainter,
    copyFormat,
    pasteFormat,
    /** "Paste (Ctrl+V)" for a tooltip. */
    withKeys: (label: string, id: 'doc.paste' | 'doc.cut' | 'doc.copy' | 'doc.copyFormat' | 'doc.pasteFormat' | 'doc.pasteOptions') => {
      const keys = shortcuts.textFor(id)
      return keys ? `${label} (${keys})` : label
    },
  }
}

export type FastDocViewClipboard = ReturnType<typeof useFastDocViewClipboard>
