import { onBeforeUnmount, type Ref } from 'vue'

/** One document's find bar as it was left: its text and whether it was open. */
interface SavedFindBar {
  query: string
  visible: boolean
  mode?: unknown
  panelQuery?: string
  language?: unknown
}

// Per tab and document, in memory: a reader page unmounts on every tab switch, and its find bar
// came back empty and closed (issue #416). Not persisted - a reload starts with a closed bar.
const savedFindBars = new Map<string, SavedFindBar>()

/**
 * Keeps a reader page's in-document find bar (text and open state) across a tab switch.
 * Saves on unmount; returns `restore`, which puts the saved bar back - call it once the page can
 * search (FastDocView: after its document opened). Without a tab id it does nothing.
 */
export function useTabFindBar<Mode extends string = string, Language = unknown>(options: {
  tabId: string | null | undefined
  /** The document shown, so another file opened in the same tab starts with an empty bar. */
  documentKey: string | number | null | undefined
  query?: Ref<string>
  visible: Ref<boolean>
  /** What the bar searches (the text, or a notes / commentary panel). */
  mode?: Ref<Mode>
  /** The panel search's own text, when the page holds it (FastDocView's notes search). */
  panelQuery?: Ref<string>
  /** How the text is read when not as usual (a search result's query language). */
  language?: Ref<Language | null>
  /** Whether a saved panel mode can come back (its panel is open); otherwise the bar returns on the text. */
  canRestoreMode?: (mode: Mode) => boolean
}) {
  const { tabId, documentKey, query, visible, mode, panelQuery, language, canRestoreMode } = options
  if (!tabId || documentKey == null) return { restore: () => {} }
  const key = `${tabId}|${documentKey}`
  const saved = savedFindBars.get(key)
  onBeforeUnmount(() => {
    // Only an open bar is kept: a closed bar's text would search unseen on return.
    if (visible.value) savedFindBars.set(key, { query: query?.value ?? '', visible: true, mode: mode?.value, panelQuery: panelQuery?.value, language: language?.value })
    else savedFindBars.delete(key)
  })
  return {
    restore() {
      if (!saved) return
      const bringsQuery = !!query && !!saved.query && !query.value
      const savedMode = saved.mode as Mode | undefined
      const bringsMode = !!mode && !!savedMode && (canRestoreMode?.(savedMode) ?? true)
      // the panel's text only with its mode: a closed panel would search unseen
      const bringsPanelQuery = bringsMode && !!panelQuery && !!saved.panelQuery && !panelQuery.value
      // before the text (it is searched as it was), and only with it
      if (language && saved.language && (bringsQuery || bringsPanelQuery)) language.value = saved.language as Language
      if (bringsQuery) query.value = saved.query
      if (bringsMode) mode.value = savedMode
      if (bringsPanelQuery) panelQuery.value = saved.panelQuery!
      if (saved.visible) visible.value = true
    },
  }
}
