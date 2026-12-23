/**
 * Home's paragraph controls, as Word's Paragraph group: the paragraph's look at the selection's start (asked from the service: style + its own
 * properties), and the group's actions - bullets / numbering / multilevel lists, indent, sort, show marks, alignment, direction,
 * line and paragraph spacing, shading, borders, the Paragraph dialog - each one edit (one undo step) over the paragraphs the
 * selection touches (a caret: its paragraph). The keys (Ctrl+L/E/R/J, Ctrl+M / Ctrl+Shift+M, Ctrl+Shift+8, Ctrl+Right / Left
 * Shift) are matched on the editing host, as the Font group's.
 *
 * Alignment: Word's buttons are visual (Align Left draws the text at the left); w:jc is logical as the renderer reads it (left =
 * the paragraph's start), so a right-to-left paragraph's Align Right writes 'left'. Borders' left / right are the physical sides
 * in a right-to-left paragraph too (measured in Word, FastDocView NOTES "Home > Paragraph").
 */
import { ref, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { logged } from '@/utils/errorLog'
import type { FastDocViewNoteKind, FastDocViewNoteKindProperties, FastDocViewParagraphFormat, FastDocViewParagraphLooks, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import { t } from '@/i18n'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import { useFastDocViewSpaceMarks } from './useFastDocViewSpaceMarks'
import './fastDocViewMarks.css'

export type FastDocViewParagraphEditor = Pick<ReturnType<typeof useFastDocViewEditor>,
  'captureFormatTarget' | 'placeToLookAt' | 'caretBlock' | 'isInTable' | 'applyParagraphFormat' | 'applyRunFormat' | 'sortParagraphs' | 'setNoteProperties' | 'selectionOrCaret' | 'selectionTo'>

export type VisualAlignment = 'left' | 'center' | 'right' | 'justify'
export type BorderChoice = 'bottom' | 'top' | 'left' | 'right' | 'none' | 'all' | 'outside' | 'inside'

export const PARAGRAPH_SHORTCUT_IDS = [
  'doc.para.alignLeft', 'doc.para.alignCenter', 'doc.para.alignRight', 'doc.para.justify',
  'doc.para.indent', 'doc.para.outdent', 'doc.para.showMarks',
] as const
export type ParagraphShortcutId = typeof PARAGRAPH_SHORTCUT_IDS[number]

/** Word's Bullet Library (the characters; drawn in the text's font). */
export const BULLET_LIBRARY = ['•', '○', '▪', '❖', '➢', '✓', '♦'] as const
/** Word's Numbering Library, Hebrew first (ST_NumberFormat + lvlText). */
export const NUMBER_LIBRARY = [
  { format: 'hebrew1', text: '%1.', sample: ['א.', 'ב.', 'ג.'] },
  { format: 'hebrew2', text: '%1.', sample: ['א.', 'ב.', 'ג.'] },
  { format: 'decimal', text: '%1.', sample: ['1.', '2.', '3.'] },
  { format: 'decimal', text: '%1)', sample: ['1)', '2)', '3)'] },
  { format: 'upperRoman', text: '%1.', sample: ['I.', 'II.', 'III.'] },
  { format: 'upperLetter', text: '%1.', sample: ['A.', 'B.', 'C.'] },
  { format: 'lowerLetter', text: '%1)', sample: ['a)', 'b)', 'c)'] },
  { format: 'lowerLetter', text: '%1.', sample: ['a.', 'b.', 'c.'] },
  { format: 'lowerRoman', text: '%1.', sample: ['i.', 'ii.', 'iii.'] },
] as const
/** Word's List Library of multilevel lists. */
export const MULTILEVEL_LIBRARY = [
  { scheme: 'decimal', sample: ['1.', '1.1.', '1.1.1.'] },
  { scheme: 'outline', sample: ['1)', 'a)', 'i)'] },
  { scheme: 'hebrew', sample: ['א.', 'א.1.', 'א.1.א.'] },
] as const
/** Word's Line and Paragraph Spacing menu. */
export const LINE_SPACINGS = [1, 1.15, 1.5, 2, 2.5, 3] as const

/** The tabs of the merged dialog (FastDocViewTextDialog), and what its OK applies: only what was changed. */
export type TextDialogTab = 'font' | 'paragraph' | 'breaks' | 'tabs' | 'borders' | 'notes'
export interface FastDocViewNoteChange { kind: FastDocViewNoteKind; value: FastDocViewNoteKindProperties }
export interface TextDialogChanges { run: FastDocViewRunFormat; paragraph: FastDocViewParagraphFormat; notes: FastDocViewNoteChange[] }

export function useFastDocViewParagraph(options: {
  editor: FastDocViewParagraphEditor
  host: Ref<HTMLElement | null>
  /** The text the marks are drawn in (the host, also while a note is typed in). */
  marksHost: Ref<HTMLElement | null>
  /** The look of paragraph `block` (the session's; in a table its cell paragraph at `offset`), null when unknown. */
  looksOf: ((block: number, offset: number) => Promise<FastDocViewParagraphLooks | null>) | undefined
  /** Changes when the drawn content changes (an edit redrawn): the look is read again. */
  contentVersion: () => number
}) {
  const { editor, host } = options
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()

  /** The look of the paragraph the selection starts in. */
  const looks = shallowRef<FastDocViewParagraphLooks | null>(null)
  /** Show / hide ¶ (Ctrl+Shift+8): the paragraph marks, spaces and tabs drawn. */
  const showMarks = ref(false)
  watch([showMarks, options.marksHost], ([shown, element]) => element?.classList.toggle('fdv-show-marks', shown), { immediate: true })
  useFastDocViewSpaceMarks(options.marksHost, showMarks)

  let asked = 0
  /** `looks` is of a place the selection left, or from before an edit: a new one is not read yet. */
  let isLookOld = false
  async function readLook(target = editor.captureFormatTarget()) {
    if (!options.looksOf) return
    const at = target?.places?.[0]
    const block = at?.block ?? editor.caretBlock.value ?? 0 // not pressed in the text yet: its start
    const ask = ++asked
    try {
      const read = await options.looksOf(block, at ? (await editor.placeToLookAt(at)).offset : 0)
      if (ask === asked) { looks.value = read; isLookOld = false }
    } catch (error) {
      // a failed read: no look shown (a block that is no paragraph reads as null)
      if (ask === asked) { looks.value = null; isLookOld = false }
      logged('fast doc view: paragraph look')(error)
    }
  }
  const readLookSoon = useDebounceFn(() => readLook(), 60)
  function refresh() { isLookOld = true; return readLookSoon() }
  /**
   * A command that turns something the paragraph has off, and on when it lacks it: decided by the look it has now, read first when the shown one
   * is old (a key or a press right after the caret moved took the paragraph before's: its border was "removed" from one that had none).
   */
  function toggle(formatFor: () => FastDocViewParagraphFormat) {
    if (!isLookOld && !togglesWaiting) return apply(formatFor())
    const target = editor.captureFormatTarget()
    togglesWaiting++
    // one after the other: the second of two quick presses reads what the first one made
    toggles = toggles.then(async () => {
      try {
        await readLook(target)
        apply(formatFor(), target)
      } finally { togglesWaiting-- }
    }).catch(logged('fast doc view: paragraph command'))
  }
  let toggles = Promise.resolve(), togglesWaiting = 0
  useEventListener(() => hostWindow.document, 'selectionchange', () => {
    const anchor = hostWindow.getSelection()?.anchorNode
    if (anchor && host.value?.contains(anchor)) void refresh()
  })
  watch(options.contentVersion, () => void refresh())

  const rightToLeft = () => looks.value?.rightToLeft ?? true

  function apply(format: FastDocViewParagraphFormat, target = editor.captureFormatTarget()) {
    editor.applyParagraphFormat(target, format)
    void refresh()
  }

  /** The visual alignment shown (lit button) from the logical w:jc. */
  function visualAlignment(): VisualAlignment | null {
    const look = looks.value
    if (!look) return null
    if (look.alignment === 'center') return 'center'
    if (look.alignment === 'both') return 'justify'
    const start = look.alignment === 'left'
    return start === !look.rightToLeft ? 'left' : 'right'
  }
  function align(visual: VisualAlignment) {
    if (visual === 'center') return apply({ alignment: 'center' })
    if (visual === 'justify') return apply({ alignment: 'both' })
    // left / right visual: the start side is left in a left-to-right paragraph, right in a right-to-left one
    toggle(() => ({ alignment: (visual === 'left') !== rightToLeft() ? 'left' : 'right' }))
  }

  function setDirection(rtl: boolean) { apply({ rightToLeft: rtl }) }

  /** Bullets / Numbering pressed: a list item of that kind loses it, any other paragraph gets the last list used, or goes on with the
   *  one of that kind just above (LibreOffice wrtsh1.cxx NumOrBulletOn). */
  const lastBullet = ref<string>(BULLET_LIBRARY[0])
  const lastNumber = ref<{ format: string; text: string }>({ format: NUMBER_LIBRARY[0].format, text: NUMBER_LIBRARY[0].text })
  function toggleBullets() {
    toggle(() => ({ list: looks.value?.listKind === 'bullet' ? 'none' : `continue:bullet:${lastBullet.value}` }))
  }
  function toggleNumbering() {
    toggle(() => ({ list: looks.value?.listKind === 'number' ? 'none' : `continue:number:${lastNumber.value.format}:${lastNumber.value.text}` }))
  }
  function applyBullet(bullet: string | null) {
    if (bullet) lastBullet.value = bullet
    apply({ list: bullet ? `bullet:${bullet}` : 'none' })
  }
  function applyNumbering(choice: { format: string; text: string } | null) {
    if (choice) lastNumber.value = { format: choice.format, text: choice.text }
    apply({ list: choice ? `number:${choice.format}:${choice.text}` : 'none' })
  }
  function applyMultilevel(scheme: string) { apply({ list: `multilevel:${scheme}` }) }

  /** Restart Numbering (at the level's own start) / Continue Numbering, and Set Numbering Value (its dialog open: the selection it is for). */
  const listValue = shallowRef<{ target: ReturnType<typeof editor.captureFormatTarget>; back: ReturnType<typeof editor.selectionOrCaret> } | null>(null)
  function openListValue() { listValue.value = { target: editor.captureFormatTarget(), back: editor.selectionOrCaret() } }
  function closeListValue(value?: number) {
    const open = listValue.value
    listValue.value = null
    host.value?.focus({ preventScroll: true })
    if (open?.back) editor.selectionTo(open.back)
    if (open && value !== undefined) editor.applyParagraphFormat(open.target, { list: `restart=${value}` })
    void refresh()
  }
  /** On a numbered item (Word: its right-click menu, and Set Numbering Value at the end of the Numbering menu); none elsewhere. */
  function numberingItems(): ContextMenuItem[] {
    if (looks.value?.listKind !== 'number') return []
    // a note's paragraph and a table's cell: their numbers are not drawn, so the service refuses to change them
    const block = editor.captureFormatTarget()?.places?.[0]?.block ?? editor.caretBlock.value ?? 0
    const refused = block < 0 ? 'numberingNotInNotes' : editor.isInTable.value ? 'numberingNotInTables' : null
    const state = refused ? { disabled: true, title: t(`fastDocView.paragraphGroup.${refused}`) } : {}
    return [
      { label: t('fastDocView.paragraphGroup.restartNumbering'), action: () => apply({ list: 'restart' }), ...state },
      { label: t('fastDocView.paragraphGroup.continueNumbering'), action: () => apply({ list: 'previous' }), ...state },
      { label: t('fastDocView.paragraphGroup.setNumberingValue'), action: openListValue, ...state },
    ]
  }

  function indent(steps: number) { apply({ indentSteps: steps }) }

  function sort(descending: boolean) {
    editor.sortParagraphs(editor.captureFormatTarget(), descending)
  }

  function lineSpacing(multiple: number) { apply({ line: Math.round(240 * multiple), lineRule: 'auto' }) }
  /** Add / Remove Space Before / After Paragraph: 12 pt added, or the space taken away (before: Word's
   *  OpenOrCloseUp, measured; after: no source found for Word's amount). */
  function toggleSpace(side: 'before' | 'after') {
    toggle(() => side === 'before' ? { spaceBefore: (looks.value?.spaceBefore ?? 0) > 0 ? 0 : 240 } : { spaceAfter: (looks.value?.spaceAfter ?? 0) > 0 ? 0 : 240 })
  }

  const lastShading = ref('FFFF00')
  function shade(fill: string) {
    if (fill) lastShading.value = fill
    apply({ shading: fill })
  }

  /** A border choice, toggled from the paragraph's sides. */
  const lastBorder = ref<BorderChoice>('bottom')
  function border(choice: BorderChoice) {
    lastBorder.value = choice
    const has = (side: string) => looks.value?.borders?.some((one) => one === side) ?? false
    const sides = (names: string[], on: boolean) => names.map((name) => `${name}${on ? '+' : '-'}`).join(',')
    switch (choice) {
      case 'none': return apply({ borders: 'none' })
      case 'all': return apply({ borders: sides(['top', 'bottom', 'left', 'right', 'between'], true) })
      case 'outside': {
        const outside = ['top', 'bottom', 'left', 'right']
        return toggle(() => ({ borders: sides(outside, !outside.every(has)) }))
      }
      case 'inside': return toggle(() => ({ borders: sides(['between'], !has('between')) }))
      default: return toggle(() => ({ borders: sides([choice], !has(choice)) }))
    }
  }
  function borderLit(choice: BorderChoice): boolean {
    const has = new Set(looks.value?.borders ?? [])
    switch (choice) {
      case 'none': return has.size === 0
      case 'all': return ['top', 'bottom', 'left', 'right', 'between'].every((side) => has.has(side))
      case 'outside': return ['top', 'bottom', 'left', 'right'].every((side) => has.has(side))
      case 'inside': return has.has('between')
      default: return has.has(choice)
    }
  }

  /**
   * The Font, Paragraph and Notes dialog: opens at once on the look known, read again for the selection it was opened on. OK:
   * each tab's changes are one edit (one undo step), as Word's separate dialogs.
   */
  const dialog = shallowRef<{
    tab: TextDialogTab
    looks: FastDocViewParagraphLooks
    target: ReturnType<typeof editor.captureFormatTarget>
    /** The selection put back when it closes: focusing the text alone puts the caret at its start. */
    back: ReturnType<typeof editor.selectionOrCaret>
  } | null>(null)
  async function openDialog(tab: TextDialogTab = 'paragraph') {
    const target = editor.captureFormatTarget()
    const opened = { tab, looks: looks.value ?? DEFAULT_LOOKS, target, back: editor.selectionOrCaret() }
    dialog.value = opened
    const block = target?.places?.[0].block ?? editor.caretBlock.value
    if (block == null || !options.looksOf) return
    const at = target?.places?.[0]
    try {
      const read = await options.looksOf(block, at ? (await editor.placeToLookAt(at)).offset : 0)
      if (read && dialog.value === opened) dialog.value = { ...opened, looks: read }
    } catch (error) { logged('fast doc view: paragraph look for the dialog')(error) }
  }
  function closeDialog() {
    const open = dialog.value
    dialog.value = null
    host.value?.focus({ preventScroll: true })
    if (open?.back) editor.selectionTo(open.back)
  }
  function applyDialog(changes: TextDialogChanges) {
    const target = dialog.value?.target ?? null
    closeDialog()
    for (const { kind, value } of changes.notes) editor.setNoteProperties(kind, value)
    if (Object.keys(changes.paragraph).length) editor.applyParagraphFormat(target, changes.paragraph)
    // last: with nothing selected it is kept for the text typed next, which an edit after it would drop
    if (Object.keys(changes.run).length) editor.applyRunFormat(target, changes.run)
    void refresh()
  }

  const ACTIONS: Record<ParagraphShortcutId, () => void> = {
    'doc.para.alignLeft': () => align('left'),
    'doc.para.alignCenter': () => align('center'),
    'doc.para.alignRight': () => align('right'),
    'doc.para.justify': () => align('justify'),
    'doc.para.indent': () => indent(1),
    'doc.para.outdent': () => indent(-1),
    'doc.para.showMarks': () => { showMarks.value = !showMarks.value },
  }
  // Ctrl + Right Shift / Ctrl + Left Shift (Word: right-to-left / left-to-right paragraph): on the Shift's release with no
  // other key between; the browser's own direction switch of a contenteditable (Chromium on Windows) is kept out
  let directionShift: 'ShiftRight' | 'ShiftLeft' | null = null
  useEventListener(host, 'keydown', (event: KeyboardEvent) => {
    if ((event.code === 'ShiftRight' || event.code === 'ShiftLeft') && event.ctrlKey && !event.altKey && !event.metaKey) {
      directionShift = event.code
      event.preventDefault()
      return
    }
    directionShift = null
    const id = shortcuts.which(event, PARAGRAPH_SHORTCUT_IDS)
    if (!id) return
    event.preventDefault()
    event.stopPropagation()
    ACTIONS[id]()
  }, { capture: true })
  // any other key forgets the Shift, seen on the window first: a handler that stops a key there (Ctrl+Shift+V pastes
  // the copied format) would otherwise hide it from the host, and the Shift's release would turn the paragraph
  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (event.code !== 'ShiftRight' && event.code !== 'ShiftLeft') directionShift = null
  }, { capture: true })
  useEventListener(host, 'keyup', (event: KeyboardEvent) => {
    if (event.code !== directionShift) return
    directionShift = null
    event.preventDefault()
    event.stopPropagation()
    setDirection(event.code === 'ShiftRight')
  }, { capture: true })

  function withKeys(label: string, id: ParagraphShortcutId | 'doc.para.rtl' | 'doc.para.ltr'): string {
    const keys = shortcuts.textFor(id)
    return keys ? `${label} (${keys})` : label
  }

  void refresh()
  return {
    looks, showMarks, visualAlignment, align, setDirection, toggleBullets, toggleNumbering, applyBullet, applyNumbering, applyMultilevel,
    lastBullet, lastNumber, indent, sort, lineSpacing, toggleSpace, lastShading, shade, lastBorder, border, borderLit,
    listValue, closeListValue, numberingItems,
    dialog, openDialog, applyDialog, closeDialog, withKeys, refresh,
  }
}

/** Word's Normal look (a notebook not made yet). */
export const DEFAULT_LOOKS: FastDocViewParagraphLooks = {
  alignment: 'left', rightToLeft: true, indentStart: 0, indentEnd: 0, firstLine: 0, spaceBefore: 0, spaceAfter: 0, line: 240,
  lineRule: 'auto', shading: null, borders: [], listKind: null, listFormat: null, listText: null, listLevel: 0,
  switches: ['widowControl'], outlineLevel: 9, isHeadingStyle: false,
  tabStops: [], defaultTabStop: 720, borderLines: [],
}

export type FastDocViewParagraph = ReturnType<typeof useFastDocViewParagraph>
