import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { WORD_OPTIONS, applyWordOptions } from '@/features/full-text-search/queryWordSyntax'
import type { AllWords, PerWord, WordOption } from '@/features/full-text-search/queryWordSyntax'
import { useSettingsStore } from '@/stores/settingsStore'
import { TYPED_SEARCH_LANGUAGE, hasSearchOperators, needsSearchLanguage } from '@/utils/searchLanguage'

/** The rules a search was read by when it opened a document with its query (until the reader edits the query). */
export interface OpenedSearch {
  query: string
  maxWordDistance: number
  requireOrdered: boolean
  /** Options the reader added to it here; the query's own signs are in its text. */
  allWords?: AllWords
  perWord?: PerWord
}

/** A typed text as the service gets it: the text to send, and the query language's rules (null: matched as it stands). */
export interface ReadQuery {
  text: string
  language: { maxWordDistance: number; requireOrdered: boolean } | null
}

const NO_WORD_OPTIONS = Object.fromEntries(WORD_OPTIONS.map((option) => [option, false])) as AllWords

/** The typed words with only letters, quotes and search signs, so an option's sign is written on the word and not on its punctuation. */
export function readerQueryWords(text: string): string {
  return text
    .replace(/\|/g, ' | ')
    .replace(/\?(?!\p{L})/gu, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s*%~?^+=|"'\u05F3\u05F4\u2018-\u201F]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Per-word choices by tab and document, in memory: a reader page unmounts on every tab switch (as useTabFindBar's text).
const keptPerWord = new Map<string, PerWord>()

/**
 * The search options of a reading view (book, PDF, document) and its panels: the library search's options, with settings of
 * their own shared by all the readers. With every option at its default a text is read as before (searchLanguage.ts).
 * A search that opened the document keeps its own rules until its query is edited; an option changed meanwhile changes them only.
 */
export function useReaderSearchOptions(options: {
  opened?: Ref<OpenedSearch | null>
  stateKey?: string | null
  /** Another reader's own per-word choices (its `ownPerWord`), shared: the book's panels, which the opened search is not about. */
  ownPerWord?: Ref<PerWord>
} = {}) {
  const settings = useSettingsStore()
  const opened = options.opened ?? shallowRef<OpenedSearch | null>(null)
  const { stateKey } = options
  const ownPerWord = options.ownPerWord ?? shallowRef<PerWord>((stateKey && keptPerWord.get(stateKey)) || {})
  /** Bumped when an option changes: the searches run again. Not when the opened search ends (its query was edited: that searches). */
  const version = ref(0)

  const saved = computed(() => ({
    maxWordDistance: settings.readerSearchOptions.maxWordDistance,
    requireOrdered: settings.readerSearchOptions.requireOrdered,
    allWords: { ...NO_WORD_OPTIONS, ...settings.readerSearchOptions.allWords },
    perWord: ownPerWord.value,
  }))
  const current = computed(() => opened.value
    ? { maxWordDistance: opened.value.maxWordDistance, requireOrdered: opened.value.requireOrdered, allWords: opened.value.allWords ?? NO_WORD_OPTIONS, perWord: opened.value.perWord ?? {} }
    : saved.value)

  const hasWordOptions = (allWords: AllWords, perWord: PerWord) =>
    WORD_OPTIONS.some((option) => allWords[option] || perWord[option]?.length)
  /** What changes a search (a per-word row opened with no word chosen changes nothing). */
  const keyOf = ({ maxWordDistance, requireOrdered, allWords, perWord }: typeof saved.value) =>
    JSON.stringify([maxWordDistance, requireOrdered, WORD_OPTIONS.map((option) => [allWords[option], perWord[option] ?? []])])

  // the readers beside this one share the saved options
  watch(() => keyOf(saved.value), () => { if (!opened.value) version.value++ })

  function change(next: Partial<typeof saved.value>) {
    if (opened.value) {
      const before = keyOf(current.value)
      opened.value = { ...opened.value, ...next }
      if (keyOf(current.value) !== before) version.value++
      return
    }
    const { perWord, ...shared } = next
    if (perWord) {
      ownPerWord.value = perWord
      if (stateKey) {
        if (Object.keys(perWord).length) keptPerWord.set(stateKey, perWord)
        else keptPerWord.delete(stateKey)
      }
    }
    if (Object.keys(shared).length) settings.readerSearchOptions = { ...settings.readerSearchOptions, ...shared }
  }

  /** How `text` is searched. */
  function read(text: string): ReadQuery {
    const isOpened = !!opened.value && opened.value.query.trim() === text.trim()
    const { maxWordDistance, requireOrdered, allWords, perWord } = isOpened ? current.value : saved.value
    const sent = hasWordOptions(allWords, perWord) ? applyWordOptions(readerQueryWords(text), allWords, perWord) : text
    const isDefault = !isOpened && maxWordDistance === TYPED_SEARCH_LANGUAGE.maxWordDistance && requireOrdered === TYPED_SEARCH_LANGUAGE.requireOrdered
    const usesLanguage = isDefault ? hasSearchOperators(sent) : needsSearchLanguage(sent)
    return usesLanguage ? { text: sent, language: { maxWordDistance, requireOrdered } } : { text, language: null }
  }

  return {
    version,
    ownPerWord,
    read,
    /** Any option away from its default: the bar marks its options button. */
    isActive: computed(() => current.value.maxWordDistance !== TYPED_SEARCH_LANGUAGE.maxWordDistance
      || current.value.requireOrdered !== TYPED_SEARCH_LANGUAGE.requireOrdered || hasWordOptions(current.value.allWords, current.value.perWord)),
    maxWordDistance: computed({ get: () => current.value.maxWordDistance, set: (value: number) => change({ maxWordDistance: value }) }),
    requireOrdered: computed({ get: () => current.value.requireOrdered, set: (value: boolean) => change({ requireOrdered: value }) }),
    allWords: computed(() => current.value.allWords),
    setAllWords: (option: WordOption, on: boolean) => change({ allWords: { ...current.value.allWords, [option]: on } }),
    perWord: computed({ get: () => current.value.perWord, set: (value: PerWord) => change({ perWord: value }) }),
  }
}

export type ReaderSearchOptions = ReturnType<typeof useReaderSearchOptions>
