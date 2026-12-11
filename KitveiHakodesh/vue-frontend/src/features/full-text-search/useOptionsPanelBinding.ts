import { computed, reactive } from 'vue'
import type { Ref } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { semanticStatus } from '@/webview-host/semanticApi'
import type { AllWords, PerWord, WordOption } from './queryWordSyntax'

/** A yes/no option only one page has (shown under the word order row), e.g. the HebrewBooks search's OCR mistakes. */
export interface PageToggle {
  id: string
  label: string
  /** One line under the row: what the option does. */
  hint?: string
  on: boolean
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
  /** The page offers search by meaning: the panel shows the [words | meaning] row; called after the mode changes. */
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
    searchByMeaning: state.onSearchModeChanged ? settings.searchSemantic : undefined,
    pickMeaning: state.onSearchModeChanged ? pickMeaning : undefined,
  }))

  /** Switches to search by meaning when a pack for the library is on disk; false = none (the panel shows the download). */
  async function pickMeaning(): Promise<boolean> {
    try {
      if (!(await semanticStatus()).pack.fits) return false
    } catch (err) {
      console.error('[useOptionsPanelBinding] semantic status failed:', err)
      return false
    }
    setSearchByMeaning(true)
    return true
  }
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
    'update:searchByMeaning': setSearchByMeaning,
  }
  // reactive: the template reads `.props` already unwrapped.
  return reactive({ props, on })
}
