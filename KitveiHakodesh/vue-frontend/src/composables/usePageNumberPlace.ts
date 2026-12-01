import { computed, type Component } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import {
  IconArrowDown20Regular,
  IconArrowLeft20Regular,
  IconArrowRight20Regular,
  IconArrowUp20Regular,
  IconNumberSymbol20Filled,
  IconNumberSymbol20Regular,
  IconProhibited20Regular,
} from '@iconify-prerendered/vue-fluent'
import { useSettingsStore, type PageNumberPlace } from '@/stores/settingsStore'
import type { ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import type { IconDropdownOption } from '@/features/pdf-reader/PdfIconDropdown.vue'

/** The page-number choices (shared by the PDF and the Pages view toolbars): where each page shows its number, or none. */
export function usePageNumberPlace(onSaveInDocument?: () => void) {
  const { t } = useI18n()
  const settings = useSettingsStore()
  const { pageNumberPlace, pageNumberHebrew } = storeToRefs(settings)
  const options = computed<IconDropdownOption<PageNumberPlace>[]>(() => [
    { value: 'top', label: t('fastDocView.pageNumberTop'), icon: IconArrowUp20Regular },
    { value: 'bottom', label: t('fastDocView.pageNumberBottom'), icon: IconArrowDown20Regular },
    { value: 'right', label: t('fastDocView.pageNumberRight'), icon: IconArrowRight20Regular },
    { value: 'left', label: t('fastDocView.pageNumberLeft'), icon: IconArrowLeft20Regular },
    { value: 'none', label: t('fastDocView.pageNumberNone'), icon: IconProhibited20Regular },
  ])
  /** The toolbar button's icon: filled while numbers show. */
  const buttonIcon = computed<Component>(() => (pageNumberPlace.value === 'none' ? IconNumberSymbol20Regular : IconNumberSymbol20Filled))
  /** The rows after the places: Hebrew numerals on / off. */
  const extraItems = computed<ContextMenuLeafItem[]>(() => [
    { type: 'checkbox', label: t('fastDocView.pageNumberHebrew'), checked: pageNumberHebrew.value, onChange: () => settings.setPageNumberHebrew(!pageNumberHebrew.value) },
    ...(onSaveInDocument ? [{ type: 'separator' } as ContextMenuLeafItem, { label: t('pdfReader.pageNumbersSaveInDocument'), disabled: pageNumberPlace.value === 'none', action: onSaveInDocument } as ContextMenuLeafItem] : []),
  ])
  return { extraItems, place: pageNumberPlace, options, buttonIcon, select: (place: PageNumberPlace) => settings.setPageNumberPlace(place) }
}
