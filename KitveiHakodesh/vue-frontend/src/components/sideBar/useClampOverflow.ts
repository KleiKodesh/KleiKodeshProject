import { nextTick, shallowRef } from 'vue'

/**
 * Which rows of a side bar list are cut off by their line clamp (more text than the lines show)
 * - only those get an expand button. Bind `measure(key)` as a function ref on each clamped
 * element of a row; it checks after the render and records the row when any of them overflows.
 */
export function useClampOverflow<Key>() {
  const overflowing = shallowRef(new Set<Key>())
  const elements = new Map<Key, Set<HTMLElement>>()

  function check(key: Key) {
    const cut = [...(elements.get(key) ?? [])].some((el) => el.isConnected && el.scrollHeight > el.clientHeight + 1)
    if (cut === overflowing.value.has(key)) return
    const next = new Set(overflowing.value)
    if (cut) next.add(key)
    else next.delete(key)
    overflowing.value = next
  }

  function measure(key: Key) {
    return (el: unknown) => {
      if (!el) return
      let set = elements.get(key)
      if (!set) elements.set(key, (set = new Set()))
      for (const old of set) if (!old.isConnected) set.delete(old)
      set.add(el as HTMLElement)
      void nextTick(() => check(key))
    }
  }

  return { overflowing, measure }
}
