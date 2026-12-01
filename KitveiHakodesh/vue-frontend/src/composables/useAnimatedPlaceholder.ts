import { ref, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'

/**
 * A search field's placeholder, typed out character by character and cycling through `phrases`
 * (the field advertises its query syntax). It rests while `isFieldBusy()` is truthy (the user typed
 * something): the placeholder is hidden then anyway.
 */
export function useAnimatedPlaceholder(phrases: string[], isFieldBusy: () => unknown) {
  const placeholder = ref(phrases[0] ?? '')
  let phraseIndex = 0
  let charIndex = 0
  let pauseTicks = 0

  const { pause, resume } = useIntervalFn(() => {
    if (pauseTicks > 0) { pauseTicks--; return }
    const target = phrases[phraseIndex]!
    if (charIndex < target.length) {
      placeholder.value = target.slice(0, ++charIndex)
    } else {
      pauseTicks = 12
      phraseIndex = (phraseIndex + 1) % phrases.length
      charIndex = 0
    }
  }, 80)

  watch(isFieldBusy, (busy) => (busy ? pause() : resume()), { immediate: true })

  return { placeholder, pause }
}
