import { computed, reactive } from 'vue'
import type { Ref } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AllWords, PerWord, WordOption } from './queryWordSyntax'

/** A yes/no option only one page has (shown under the word order row), e.g. the HebrewBooks search's OCR mistakes. */
export interface PageToggle {
  id: string
  label: string
  /** One line under the row: what the option does. */
  hint?: string
  on: boolean
}

/** A page whose searches run in another engine: the options that engine has, in its words. */
export interface OptionsDialect {
  /** The word options it has, in the order shown. */
  wordOptions: WordOption[]
  /** Names that differ from ours. */
  labels: Partial<Record<WordOption, string>>
  /** The words of a query a per-word option can be chosen for. */
  wordsOf: (query: string) => string[]
  /** Its query signs, for the syntax help. */
  syntax: { text: string; examples: string[] }[]
  /** How many letters may differ in a fuzzy word (1-10). */
  fuzzyLevel: number
}

/**
 * What a search page hands FullTextSearchOptionsPanel, as `v-bind="panel.props" v-on="panel.on"`: the
 * panel is shown twice per page (popup and card) and both pages wire it to the same state.
 */
export function useOptionsPanelBinding(state: {
  maxWordDistance: Ref<number>
  requireOrdered: Ref<boolean>
  allWords: Ref<AllWords>
  setAllWords: (option: WordOption, on: boolean) => void
  perWord: Ref<PerWord>
  query: Ref<string>
  pageToggles?: Ref<PageToggle[]>
  setPageToggle?: (id: string, on: boolean) => void
  /** Set (its value not undefined): the panel shows this engine's options instead of ours. */
  dialect?: Ref<OptionsDialect | undefined>
  setFuzzyLevel?: (level: number) => void
  /** The page offers search by meaning (the panel's extra tab); called after the mode changes. */
  onSearchModeChanged?: () => void
}) {
  const settings = useSettingsStore()
  const props = computed(() => ({
    maxWordDistance: state.maxWordDistance.value,
    requireOrdered: state.requireOrdered.value,
    contextWords: settings.searchContextMarginWords,
    allWords: state.allWords.value,
    perWord: state.perWord.value,
    query: state.query.value,
    pageToggles: state.pageToggles?.value ?? [],
    dialect: state.dialect?.value,
    searchByMeaning: state.onSearchModeChanged ? settings.searchSemantic : undefined,
  }))

  function setSearchByMeaning(value: boolean) {
    if (settings.searchSemantic === value) return
    settings.searchSemantic = value
    state.onSearchModeChanged?.()
  }
  const on = {
    'update:maxWordDistance': (value: number) => { state.maxWordDistance.value = value },
    'update:requireOrdered': (value: boolean) => { state.requireOrdered.value = value },
    'update:contextWords': (value: number) => { settings.searchContextMarginWords = value },
    setAllWords: state.setAllWords,
    'update:perWord': (value: PerWord) => { state.perWord.value = value },
    setPageToggle: (id: string, on: boolean) => state.setPageToggle?.(id, on),
    'update:fuzzyLevel': (level: number) => state.setFuzzyLevel?.(level),
    'update:searchByMeaning': setSearchByMeaning,
  }
  // reactive: the template reads `.props` already unwrapped.
  return reactive({ props, on })
}
