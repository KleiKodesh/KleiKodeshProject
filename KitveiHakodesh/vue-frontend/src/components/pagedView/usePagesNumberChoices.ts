// Where the Pages views (book view, FastDocView) put the page number - its own toolbar dropdown (PagesNumberDropdown.vue)
// and the same choice as a row of a toolbar's "more" menu. Global setting (settingsStore pagesNumberPlace): the footer,
// centred, or the header - odd pages on the left, even pages on the right, as a printed book (paperSurface.css).
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconDocumentFooter20Regular, IconDocumentHeader20Regular, IconNumberSymbol20Regular } from '@iconify-prerendered/vue-fluent'
import type { IconDropdownOption } from '@/features/pdf-reader/PdfIconDropdown.vue'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { choiceItems } from '@/composables/useToolbarMoreMenu'
import { useSettingsStore, type PagesNumberPlace } from '@/stores/settingsStore'

export function usePagesNumberChoices() {
  const { t } = useI18n()
  const settings = useSettingsStore()
  const options = computed<IconDropdownOption<PagesNumberPlace>[]>(() => [
    { value: 'footer', label: t('components.pagedView.pagesNumberFooter'), icon: IconDocumentFooter20Regular },
    { value: 'header', label: t('components.pagedView.pagesNumberHeader'), icon: IconDocumentHeader20Regular },
  ])
  const value = computed(() => settings.pagesNumberPlace)
  const select = (place: PagesNumberPlace) => settings.setPagesNumberPlace(place)
  /** The choice as a "more" menu row (a submenu); `hide` closes that menu. */
  function moreMenuRow(hide: () => void): ContextMenuItem {
    return { type: 'submenu', icon: IconNumberSymbol20Regular, label: t('components.pagedView.pagesNumberPlace'), items: choiceItems(options.value, value.value, select, hide) }
  }
  return { options, value, select, moreMenuRow }
}
