/**
 * The ribbon of a notebook not made yet (NotebookFastDocView's draft): the same ribbon as the editor's, shown at once.
 * Bold / italic / underline are the draft's own (Word's: pressed at the caret, the text typed next has them - `looks`,
 * read by the draft's typing). Every other press is handed to `press` as a command on the editor's own ribbon actions: the
 * notebook is made as the first key makes it, and the command runs once the editor is up (Paste: pasted - the clipboard
 * read at the click; Find: the find bar opens).
 */
import { computed, ref, shallowRef, type Ref } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { logged } from '@/utils/errorLog'
import { lastColor, lastHighlight, type RunLooks } from '@/features/fast-doc-view/useFastDocViewFormatting'
import { readClipboardContent } from '@/features/fast-doc-view/useFastDocViewClipboard'
import type { FastDocViewRibbonContext, RibbonClipboard, RibbonFormatting } from '@/features/fast-doc-view/ribbon/fastDocViewRibbon'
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
    runLooks: shallowRef<RunLooks>({ sizePt: null, color: null, highlight: null, fontName: null, strike: false, superscript: false, subscript: false }),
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
  return {
    formatting,
    clipboard,
    editing: {
      find: () => press((ribbon) => ribbon.editing?.find()),
      replace: () => press((ribbon) => ribbon.editing?.replace()),
      selectAll: () => press((ribbon) => ribbon.editing?.selectAll()),
    },
    // References > Footnotes: made in the editor once the notebook is up (a note at its caret, the dialog on its file)
    notes: {
      insert: (kind) => press((ribbon) => ribbon.notes?.insert(kind)),
      goTo: (kind, forward) => press((ribbon) => ribbon.notes?.goTo(kind, forward)),
      toggleNotes: () => press((ribbon) => ribbon.notes?.toggleNotes()),
      openDialog: () => press((ribbon) => ribbon.notes?.openDialog()),
    },
  }
}
