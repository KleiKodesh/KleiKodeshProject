import { computed } from 'vue'
import { useBookCleanTextSwitches } from './useBookCleanTextOptions'
import { CLEAN_TEXT } from '@/utils/hebrewTextProcessing'
import { ALL_PUNCTUATION, MODERN_PUNCTUATION, PUNCTUATION_MASK, QUOTES_MASK, QUOTES_REMOVED } from '@/utils/punctuationModes'

/**
 * The five clean-text choices of the book view - nikkud, teamim, all punctuation, modern punctuation
 * only (with the dibbur hamatchil dash), quotes - as state and toggles over the book's own options
 * (useBookCleanTextOptions). The two punctuation choices exclude each other; "all" already removes
 * quotes. Shared by the toolbar's clean-text combo and the display-settings bar. Call it in setup.
 */
export function useCleanTextChoices() {
  // The switches show the saved choice even while the cleaning is paused (Ctrl+Shift+D).
  const { savedOptions: cleanTextOptions, paused } = useBookCleanTextSwitches()

  /** Punctuation bits other than quotes - what picks "all" vs "modern only". */
  const punctuation = computed(() => cleanTextOptions.value & PUNCTUATION_MASK & ~QUOTES_MASK)
  const removeAll = computed(() => punctuation.value === (ALL_PUNCTUATION & ~QUOTES_MASK))
  const removeModern = computed(() => punctuation.value === MODERN_PUNCTUATION)
  const removeQuotes = computed(() => (cleanTextOptions.value & QUOTES_MASK) === QUOTES_REMOVED)

  function toggleFlag(flag: number) {
    cleanTextOptions.value ^= flag
  }
  /** Sets the punctuation preset (or none), keeping nikkud/teamim and the quotes toggle. */
  function setPunctuation(preset: number, dibburHamatchil: boolean) {
    const kept = cleanTextOptions.value & ~PUNCTUATION_MASK & ~CLEAN_TEXT.DIBBUR_HAMATCHIL_DASH
    // Quotes removed only because "all" was on go with it.
    const quotes = removeQuotes.value && !removeAll.value ? QUOTES_REMOVED : 0
    cleanTextOptions.value = kept | preset | quotes | (dibburHamatchil ? CLEAN_TEXT.DIBBUR_HAMATCHIL_DASH : 0)
  }
  const toggleAll = () => setPunctuation(removeAll.value ? 0 : ALL_PUNCTUATION, false)
  const toggleModern = () => setPunctuation(removeModern.value ? 0 : MODERN_PUNCTUATION, !removeModern.value)
  const toggleQuotes = () => { cleanTextOptions.value ^= QUOTES_REMOVED }

  return { cleanTextOptions, paused, removeAll, removeModern, removeQuotes, toggleFlag, toggleAll, toggleModern, toggleQuotes }
}
