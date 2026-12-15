/**
 * The ribbon of a notebook not made yet (NotebookFastDocView's draft): the same ribbon as the editor's, shown at once.
 * Its state is the empty notebook's (nothing pressed, Normal style); every press is handed to `press` as a command on
 * the editor's own ribbon actions: the notebook is made as the first key makes it, and the command runs once the
 * editor is up (Bold pressed: the caret's typing is bold; Paste: pasted; Find: the find bar opens).
 */
import { computed, ref, shallowRef } from 'vue'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { logged } from '@/utils/errorLog'
import { lastColor, lastHighlight } from '@/features/fast-doc-view/useFastDocViewFormatting'
import type { FastDocViewRibbonContext, RibbonClipboard, RibbonFormatting } from '@/features/fast-doc-view/ribbon/fastDocViewRibbon'
import type { FastDocViewParagraphStyleId } from '@/webview-host/notebooksApi'

/** A ribbon press, run on the editor's ribbon actions once it is up. */
export type NotebookRibbonCommand = (ribbon: FastDocViewRibbonContext) => void

export function useNotebookDraftRibbon(press: (command: NotebookRibbonCommand) => void): FastDocViewRibbonContext {
  const shortcuts = useShortcutsStore()
  const withKeys = (label: string, id: string) => {
    const keys = shortcuts.textFor(id)
    return keys ? `${label} (${keys})` : label
  }

  const formatting: RibbonFormatting = {
    runLooks: shallowRef<{ sizePt: number | null; color: string | null; highlight: string | null }>({ sizePt: null, color: null, highlight: null }),
    captureTarget: () => null,
    looks: ref({ bold: false, italic: false, underline: false }),
    paragraphStyle: computed<FastDocViewParagraphStyleId>(() => 'Normal'),
    lastColor,
    lastHighlight,
    toggle: (field) => press((ribbon) => ribbon.formatting.toggle(field)),
    applyColor: (color) => press((ribbon) => ribbon.formatting.applyColor(color)),
    applyHighlight: (highlight) => press((ribbon) => ribbon.formatting.applyHighlight(highlight)),
    // the draft has no selection to keep: the size goes to the editor's caret
    applyFontSize: (points) => press((ribbon) => ribbon.formatting.applyFontSize(points)),
    applyStyle: (style) => press((ribbon) => ribbon.formatting.applyStyle(style)),
    clearFormatting: (all) => press((ribbon) => ribbon.formatting.clearFormatting(all)),
    withKeys,
  }
  const clipboard: RibbonClipboard = {
    pasteFromClipboard: (option) => {
      press((ribbon) => { void ribbon.clipboard?.pasteFromClipboard(option).catch(logged('notebook draft ribbon: paste')) })
      return Promise.resolve()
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
  }
}
