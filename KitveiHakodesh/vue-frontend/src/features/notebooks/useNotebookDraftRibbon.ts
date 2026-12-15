/**
 * The ribbon of a notebook not made yet (NotebookFastDocView's draft): the same ribbon as the editor's, shown at once.
 * Bold / italic / underline are the draft's own (Word's: pressed at the caret, the text typed next has them - `looks`,
 * read by the draft's typing). Every other press is handed to `press` as a command on the editor's own ribbon actions: the
 * notebook is made as the first key makes it, and the command runs once the editor is up (Paste: pasted - the clipboard
 * read at the click).
 */
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { logged } from '@/utils/errorLog'
import { lastColor, lastHighlight, type RunLooks } from '@/features/fast-doc-view/useFastDocViewFormatting'
import { readClipboardContent } from '@/features/fast-doc-view/useFastDocViewClipboard'
import type { FastDocViewRibbonContext, RibbonClipboard, RibbonFormatting, RibbonParagraph } from '@/features/fast-doc-view/ribbon/fastDocViewRibbon'
import { BULLET_LIBRARY, NUMBER_LIBRARY } from '@/features/fast-doc-view/useFastDocViewParagraph'
import { NOTEBOOK_QUICK_STYLES, type FastDocViewStyles } from '@/features/fast-doc-view/useFastDocViewStyles'
import type { FastDocViewParagraphStyleId } from '@/webview-host/notebooksApi'

/** A ribbon press, run on the editor's ribbon actions once it is up. */
export type NotebookRibbonCommand = (ribbon: FastDocViewRibbonContext) => void

/** The draft's typing look (Word's caret formatting). */
export interface NotebookDraftLooks { bold: boolean; italic: boolean; underline: boolean }

export function useNotebookDraftRibbon(press: (command: NotebookRibbonCommand) => void, looks: Ref<NotebookDraftLooks>): FastDocViewRibbonContext {
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()
  const withKeys = (label: string, id: string) => {
    const keys = shortcuts.textFor(id)
    return keys ? `${label} (${keys})` : label
  }

  const formatting: RibbonFormatting = {
    runLooks: shallowRef<RunLooks>({ sizePt: 12, color: null, highlight: null, fontName: 'Frank Ruehl Libre', // NotebookTemplate's text
      strike: false, superscript: false, subscript: false }),
    captureTarget: () => null,
    looks,
    paragraphStyle: computed<FastDocViewParagraphStyleId>(() => 'Normal'),
    lastColor,
    lastHighlight,
    toggle: (field) => { looks.value = { ...looks.value, [field]: !looks.value[field] } },
    applyColor: (color) => press((ribbon) => ribbon.formatting.applyColor(color)),
    applyHighlight: (highlight) => press((ribbon) => ribbon.formatting.applyHighlight(highlight)),
    // the draft has no selection to keep: the size goes to the editor's caret
    applyFontSize: (points) => press((ribbon) => ribbon.formatting.applyFontSize(points)),
    applyStyle: (style) => press((ribbon) => ribbon.formatting.applyStyle(style)),
    clearFormatting: (all) => press((ribbon) => ribbon.formatting.clearFormatting(all)),
    // the Font group's commands: made in the editor once the notebook is up, like the rest
    toggleStrike: () => press((ribbon) => ribbon.formatting.toggleStrike()),
    toggleVertAlign: (kind) => press((ribbon) => ribbon.formatting.toggleVertAlign(kind)),
    applyUnderlineStyle: (style) => press((ribbon) => ribbon.formatting.applyUnderlineStyle(style)),
    applyFontName: (name) => press((ribbon) => ribbon.formatting.applyFontName(name)),
    growFont: (steps) => press((ribbon) => ribbon.formatting.growFont(steps)),
    changeCase: (mode) => press((ribbon) => ribbon.formatting.changeCase(mode)),
    openFontDialog: () => press((ribbon) => ribbon.formatting.openFontDialog()),
    withKeys,
  }
  const clipboard: RibbonClipboard = {
    // read at the click (the press's focus and gesture), pasted by the editor once it is up; an empty clipboard makes nothing
    pasteFromClipboard: async (option) => {
      const content = await readClipboardContent(hostWindow)
      if (!content.text && !content.html) return
      press((ribbon) => { void ribbon.clipboard?.pasteFromClipboard(option, content).catch(logged('notebook draft ribbon: paste')) })
    },
    cut: () => press((ribbon) => { void ribbon.clipboard?.cut() }),
    copy: () => press((ribbon) => ribbon.clipboard?.copy()),
    painter: ref(null),
    togglePainter: (sticky) => press((ribbon) => ribbon.clipboard?.togglePainter(sticky)),
    withKeys,
  }
  // Home > Paragraph: every press made in the editor once the notebook is up (its first paragraph); the draft shows Word's
  // Normal look (no list, the draft's right-to-left direction), the last library picks kept here as the editor's are
  const paragraph: RibbonParagraph = {
    looks: shallowRef(null),
    showMarks: ref(false),
    visualAlignment: () => null,
    align: (visual) => press((ribbon) => ribbon.paragraph?.align(visual)),
    setDirection: (rtl) => press((ribbon) => ribbon.paragraph?.setDirection(rtl)),
    toggleBullets: () => press((ribbon) => ribbon.paragraph?.toggleBullets()),
    toggleNumbering: () => press((ribbon) => ribbon.paragraph?.toggleNumbering()),
    applyBullet: (bullet) => press((ribbon) => ribbon.paragraph?.applyBullet(bullet)),
    applyNumbering: (choice) => press((ribbon) => ribbon.paragraph?.applyNumbering(choice)),
    applyMultilevel: (scheme) => press((ribbon) => ribbon.paragraph?.applyMultilevel(scheme)),
    lastBullet: ref<string>(BULLET_LIBRARY[0]),
    lastNumber: ref<{ format: string; text: string }>({ format: NUMBER_LIBRARY[0].format, text: NUMBER_LIBRARY[0].text }),
    indent: (steps) => press((ribbon) => ribbon.paragraph?.indent(steps)),
    sort: (descending) => press((ribbon) => ribbon.paragraph?.sort(descending)),
    lineSpacing: (multiple) => press((ribbon) => ribbon.paragraph?.lineSpacing(multiple)),
    toggleSpace: (side) => press((ribbon) => ribbon.paragraph?.toggleSpace(side)),
    lastShading: ref('FFFF00'),
    shade: (fill) => press((ribbon) => ribbon.paragraph?.shade(fill)),
    lastBorder: ref('bottom'),
    border: (choice) => press((ribbon) => ribbon.paragraph?.border(choice)),
    borderLit: () => false,
    openDialog: async () => press((ribbon) => { void ribbon.paragraph?.openDialog() }),
    withKeys: (label, id) => withKeys(label, id),
  }
  // Home > Styles: the notebook's own styles (Normal lit), a pick made in the editor once the notebook is up
  const styles: FastDocViewStyles = {
    gallery: shallowRef(NOTEBOOK_QUICK_STYLES),
    current: computed(() => NOTEBOOK_QUICK_STYLES[0] ?? null),
    apply: (style) => press((ribbon) => ribbon.styles?.apply(style)),
    captureTarget: () => null,
    restore: () => {},
    create: (name) => press((ribbon) => ribbon.styles?.create(name, ribbon.styles.captureTarget())),
    update: (style) => press((ribbon) => ribbon.styles?.update(style, ribbon.styles.captureTarget())),
    // the notebook's own styles are Word's: none to rename or delete
    rename: () => {},
    remove: () => {},
  }
  // Show / Hide ¶ pressed on the draft: the editor's marks shown once it is up
  watch(paragraph.showMarks, (shown) => press((ribbon) => { if (ribbon.paragraph) ribbon.paragraph.showMarks.value = shown }))
  return {
    formatting,
    clipboard,
    paragraph,
    styles,
    editing: {
      selectAll: () => press((ribbon) => ribbon.editing?.selectAll()),
    },
    // Home's note buttons: made in the editor once the notebook is up (a note at its caret)
    notes: {
      insert: (kind) => press((ribbon) => ribbon.notes?.insert(kind)),
    },
    // Insert > Table: in the editor once the notebook is up, at its caret
    table: {
      insert: (rows, columns) => press((ribbon) => ribbon.table?.insert(rows, columns)),
      command: (command) => press((ribbon) => ribbon.table?.command(command)),
      insertColumn: (side) => press((ribbon) => ribbon.table?.insertColumn(side)),
      split: (rows, columns) => press((ribbon) => ribbon.table?.split(rows, columns)),
      isInTable: ref(false),
      isOverCells: ref(false),
    },
  }
}
