/**
 * The book view's side panel (the readers' shared side bar): the table of contents and the
 * in-book search results, one tab at a time.
 *
 * It used to host the commentary filter trees too, which forced two compromises -
 * only one panel's tree could be open at a time, and opening a tree closed the
 * TOC. Each commentary panel now renders its own tree (see useCommentaryPanelSlot),
 * so this owns nothing but the TOC.
 */
import { ref, computed } from 'vue'
import { useWorkspaceDisplayRef } from '@/composables/useWorkspaceDisplayRef'

export type BookViewSideMode = 'toc' | 'bookmarks' | 'notes' | 'search' | 'thumbnails'

type ToolbarInstance = { tocBtnRef: HTMLElement | null }

export function useBookViewSidePanel(toolbarRef: () => ToolbarInstance | null) {
  const tocVisible = ref(false)

  // The element useDropdownClose must ignore, so that clicking the button which
  // opened the panel closes it instead of being swallowed as a click-outside.
  const sidePanelToggleButtonEl = computed(() => toolbarRef()?.tocBtnRef ?? null)

  function toggleTocPanel() {
    tocVisible.value = !tocVisible.value
  }

  // The tab shown: the last one used, shared by every book (and window) of the workspace, as the PDF view's.
  const mode = useWorkspaceDisplayRef<BookViewSideMode>('bookView.sidePanelMode', 'toc')

  /** Ctrl+Shift+K: the panel on its search tab; again (already there) closes it. */
  function toggleSearchPanel() {
    if (tocVisible.value && mode.value === 'search') {
      tocVisible.value = false
      return
    }
    mode.value = 'search'
    tocVisible.value = true
  }

  function closeSidePanel() {
    tocVisible.value = false
  }

  return {
    tocVisible,
    sidePanelVisible: tocVisible,
    mode,
    toggleSearchPanel,
    sidePanelToggleButtonEl,
    toggleTocPanel,
    closeSidePanel,
  }
}
