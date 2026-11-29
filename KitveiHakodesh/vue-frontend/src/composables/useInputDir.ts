import { computed, toValue, type ComputedRef, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * One rule for a text box's `dir`: the app language's direction while it is empty (so the
 * placeholder and caret sit on the language's side), 'auto' once something is typed (the text
 * decides).
 */
export function useInputDir(text: Ref<string> | (() => string)): ComputedRef<'rtl' | 'ltr' | 'auto'> {
  const { locale } = useI18n()
  return computed(() => (toValue(text) ? 'auto' : locale.value.startsWith('he') ? 'rtl' : 'ltr'))
}
