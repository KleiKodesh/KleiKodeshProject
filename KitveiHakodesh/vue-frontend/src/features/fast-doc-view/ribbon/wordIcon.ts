// The ribbon's own icons (IconWord.vue) as components by name, for menu rows and shared controls that take a component.
import { h, type FunctionalComponent } from 'vue'
import IconWord, { type WordIconName } from './IconWord.vue'

const made = new Map<WordIconName, FunctionalComponent>()
/** The same component for the same name every time, so a menu that is built again keeps its rows. */
export function wordIcon(name: WordIconName): FunctionalComponent {
  let icon = made.get(name)
  if (!icon) made.set(name, icon = (_props, { attrs }) => h(IconWord, { ...attrs, name }))
  return icon
}
