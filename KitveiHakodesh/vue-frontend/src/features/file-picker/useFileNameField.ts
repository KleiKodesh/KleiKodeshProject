import { computed, ref, watch } from 'vue'
import type { PickerItems } from './usePickerItems'

export type FileNameField = ReturnType<typeof useFileNameField>

/** The file name: the chosen file's, or typed; and the names offered with it. */
export function useFileNameField(o: {
  items: PickerItems
  focus: () => void
  onEnter: () => void
  /** A message over the dialog has the keys. */
  isHeld: () => boolean
}) {
  const { chosen, shown, recentPaths, folder } = o.items
  const fileName = ref('')
  /** Typed since the last choice in the list: then Open means what is written, not what is chosen. */
  const typed = ref(false)
  watch(() => chosen.value?.path, () => {
    const item = chosen.value
    if (!item) return
    typed.value = false
    if (!item.isFolder) fileName.value = item.name
  })
  watch(folder.path, () => { if (!typed.value) fileName.value = '' })

  const suggesting = ref<'names' | 'recent' | null>(null)
  const pointed = ref(-1)
  /** As in Windows: under typing, the names here that begin so; under the arrow, the files opened last. */
  const suggestions = computed(() => {
    if (suggesting.value === 'recent') return recentPaths.value.slice(0, 10)
    const text = fileName.value.trim().toLowerCase()
    if (suggesting.value !== 'names' || !text) return []
    const found: string[] = []
    for (const item of shown.value) {
      if (item.name.toLowerCase().startsWith(text) && item.name.toLowerCase() !== text) found.push(item.name)
      if (found.length === 8) break
    }
    return found
  })
  const closeSuggestions = () => { suggesting.value = null }
  function toggleRecent() {
    suggesting.value = suggesting.value === 'recent' ? null : 'recent'
    pointed.value = -1
  }
  function onTyped() {
    typed.value = true
    pointed.value = -1
    suggesting.value = 'names'
  }
  function take(name: string) {
    fileName.value = name
    typed.value = true
    closeSuggestions()
    o.focus()
  }
  function onKeydown(event: KeyboardEvent) {
    if (o.isHeld()) return
    const count = suggestions.value.length
    if (event.code === 'Escape' && count) closeSuggestions()
    else if (count && (event.code === 'ArrowDown' || event.code === 'ArrowUp')) pointed.value = (pointed.value + (event.code === 'ArrowDown' ? 1 : -1) + count + (pointed.value < 0 && event.code === 'ArrowUp' ? 1 : 0)) % count
    else if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      if (count && pointed.value >= 0) take(suggestions.value[pointed.value]!)
      else o.onEnter()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
  return { fileName, typed, suggestions, pointed, closeSuggestions, toggleRecent, onTyped, take, onKeydown }
}
