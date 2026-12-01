import { computed, reactive } from 'vue'
import type { Ref } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import type { AllWords, PerWord, WordOption } from './queryWordSyntax'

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
}) {
  const settings = useSettingsStore()
  const props = computed(() => ({
    maxWordDistance: state.maxWordDistance.value,
    requireOrdered: state.requireOrdered.value,
    contextWords: settings.searchContextMarginWords,
    allWords: state.allWords.value,
    perWord: state.perWord.value,
    query: state.query.value,
  }))
  const on = {
    'update:maxWordDistance': (value: number) => { state.maxWordDistance.value = value },
    'update:requireOrdered': (value: boolean) => { state.requireOrdered.value = value },
    'update:contextWords': (value: number) => { settings.searchContextMarginWords = value },
    setAllWords: state.setAllWords,
    'update:perWord': (value: PerWord) => { state.perWord.value = value },
  }
  // reactive: the template reads `.props` already unwrapped.
  return reactive({ props, on })
}
