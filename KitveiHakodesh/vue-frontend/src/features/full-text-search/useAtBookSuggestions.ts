/**
 * useAtBookSuggestions - category and book names for the search bar's '@' filter: while the caret
 * sits at the end of an '@...' part ("כה תאמר @בית אה"), the library's categories ("תלמוד בבלי") and
 * then its books whose title STARTS WITH the typed text drop under the field; picking one writes its full title in place of the
 * typed part. Drawn by <RecentSearchesDropdown> (same keys and look as the recent searches),
 * so it implements that dropdown's controller; history members are no-ops.
 */
import { readonly, ref, watch, type Ref } from 'vue'
import { findCatalogBooks, findCatalogCategoryTitles } from '@/webview-host/seforimApi'
import type { RecentSearchesController } from '@/composables/useRecentSearches'

/** Enough to choose from; the user types more letters to narrow. */
const SUGGESTION_LIMIT = 30
/** Categories come first, so only a few: the books stay in reach. */
const CATEGORY_LIMIT = 10
/** One lookup per typing pause, not per keystroke. */
const LOOKUP_DELAY_MS = 120

/** The '@' part the caret is completing: where its text starts and the text; null = none. */
export function atPartAtCaret(query: string, caret: number | null): { start: number; text: string } | null {
  if (caret !== query.length) return null
  const at = query.lastIndexOf('@')
  if (at < 0) return null
  const raw = query.slice(at + 1)
  const text = raw.trimStart()
  if (!text.trim()) return null
  return { start: at + 1 + (raw.length - text.length), text }
}

export interface AtBookSuggestions extends RecentSearchesController {
  /** The caret moved (click, arrows): close when it left the '@' part's end. */
  onCaretMove: () => void
  /** The '@' text the shown titles complete (drawn normal, the rest bold). */
  typed: Readonly<Ref<string>>
  /** The suggestion names a category (drawn with a folder). */
  isCategory: (title: string) => boolean
}

export function useAtBookSuggestions(query: Ref<string>, inputEl: Readonly<Ref<HTMLInputElement | null>>): AtBookSuggestions {
  const titles = ref<string[]>([])
  const categories = ref<ReadonlySet<string>>(new Set())
  const open = ref(false)
  const activeIndex = ref(-1)
  /** The '@' text the shown titles complete. */
  const typed = ref('')
  let lookup = 0
  /** Set by a pick: the text it writes completes nothing more. */
  let picked = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function part() {
    return atPartAtCaret(query.value, inputEl.value?.selectionStart ?? null)
  }

  function close() {
    open.value = false
    activeIndex.value = -1
  }

  function refresh() {
    clearTimeout(timer)
    const p = picked ? null : part()
    picked = false
    const id = ++lookup
    if (!p) { titles.value = []; close(); return }
    timer = setTimeout(async () => {
      const [categoryTitles, rows] = await Promise.all([
        findCatalogCategoryTitles(p.text, CATEGORY_LIMIT).catch(() => []),
        findCatalogBooks(p.text, SUGGESTION_LIMIT, true).catch(() => []),
      ])
      if (id !== lookup) return // the user typed on
      // Distinct titles: a category and books sharing a name complete to the same text.
      categories.value = new Set(categoryTitles)
      titles.value = [...new Set([...categoryTitles, ...rows.map((r) => r.title)])].filter((title) => title !== p.text)
      typed.value = p.text
      activeIndex.value = -1
      open.value = titles.value.length > 0 && inputEl.value?.ownerDocument.activeElement === inputEl.value
    }, LOOKUP_DELAY_MS)
  }
  watch(query, refresh)

  function select(title: string) {
    const p = part()
    if (p && query.value !== query.value.slice(0, p.start) + title) {
      picked = true
      query.value = query.value.slice(0, p.start) + title
    }
    lookup++
    titles.value = []
    close()
    inputEl.value?.focus()
  }

  function onKeydown(e: KeyboardEvent) {
    const items = titles.value
    if (!open.value || !items.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      activeIndex.value = (activeIndex.value + 1) % items.length
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      activeIndex.value = activeIndex.value <= 0 ? items.length - 1 : activeIndex.value - 1
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      // Enter with no highlight runs the search as typed; Tab completes the top match.
      const index = activeIndex.value >= 0 ? activeIndex.value : e.key === 'Tab' && !e.shiftKey ? 0 : -1
      if (index >= 0) { e.preventDefault(); select(items[index]!) } else close()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  return {
    query,
    suggestions: readonly(titles),
    open: readonly(open),
    activeIndex: readonly(activeIndex),
    setInput: () => {},
    focus: () => inputEl.value?.focus(),
    inputEl,
    // Typing alone opens the list (the query watch); a focus - a restored session's too - does not.
    onFocus: () => {},
    onInput: () => {},
    onCaretMove: () => { if (!part()) { lookup++; clearTimeout(timer); close() } },
    onBlur: () => { lookup++; clearTimeout(timer); close() },
    onKeydown,
    select,
    commit: select,
    remove: () => {},
    setActive: (index: number) => { activeIndex.value = index },
    record: () => {},
    typed: readonly(typed),
    isCategory: (title: string) => categories.value.has(title),
  }
}
