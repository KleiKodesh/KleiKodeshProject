import { defineComponent, h, markRaw, type Component } from 'vue'
import IconExtensionLibrary from '@/components/IconExtensionLibrary.vue'
import { EXTENSION_LIBRARY_COLORS, extensionLibraryColorIndex, extensionLibrarySlot } from '@/utils/extensionLibrary'

/**
 * One ready icon component per badge colour: the book with that library's coloured plus. Lists
 * that take a component (cards, document icons, the tab strip rasterizer) use these; templates can
 * also use IconExtensionLibrary with :badge-color directly.
 */
export const EXTENSION_LIBRARY_ICONS: readonly Component[] = EXTENSION_LIBRARY_COLORS.map((color) =>
  markRaw(defineComponent({ name: 'IconExtensionLibraryColored', render: () => h(IconExtensionLibrary, { badgeColor: color }) })),
)

/** The icon of an extra-library book, by its global book id. */
export function extensionLibraryIcon(bookId: number): Component {
  return EXTENSION_LIBRARY_ICONS[extensionLibraryColorIndex(extensionLibrarySlot(bookId))]!
}
