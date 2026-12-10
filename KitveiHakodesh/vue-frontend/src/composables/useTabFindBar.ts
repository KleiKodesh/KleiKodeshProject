import { onBeforeUnmount, type Ref } from 'vue'

/** One document's find bar as it was left: its text and whether it was open. */
interface SavedFindBar {
  query: string
  visible: boolean
}

// Per tab and document, in memory: a reader page unmounts on every tab switch, and its find bar
// came back empty and closed (issue #416). Not persisted - a reload starts with a closed bar.
const savedFindBars = new Map<string, SavedFindBar>()

/**
 * Keeps a reader page's in-document find bar (text and open state) across a tab switch.
 * Saves on unmount; returns `restore`, which puts the saved bar back - call it once the page can
 * search (FastDocView: after its document opened). Without a tab id it does nothing.
 */
export function useTabFindBar(options: {
  tabId: string | null | undefined
  /** The document shown, so another file opened in the same tab starts with an empty bar. */
  documentKey: string | number | null | undefined
  query?: Ref<string>
  visible: Ref<boolean>
  /** False while the bar searches something else (a notes / commentary panel): such a bar is not kept. */
  isMainSearch?: () => boolean
}) {
  const { tabId, documentKey, query, visible, isMainSearch } = options
  if (!tabId || documentKey == null) return { restore: () => {} }
  const key = `${tabId}|${documentKey}`
  const saved = savedFindBars.get(key)
  onBeforeUnmount(() => {
    // Only an open bar on the main text is kept: a closed bar's text would search unseen on return.
    if (visible.value && (isMainSearch?.() ?? true)) savedFindBars.set(key, { query: query?.value ?? '', visible: true })
    else savedFindBars.delete(key)
  })
  return {
    restore() {
      if (!saved) return
      if (query && saved.query && !query.value) query.value = saved.query
      if (saved.visible) visible.value = true
    },
  }
}
