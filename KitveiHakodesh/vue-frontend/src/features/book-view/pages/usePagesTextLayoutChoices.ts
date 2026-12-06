// The book Pages view's text layout choices (two columns, headings across, centred last line, opening word): one list of
// menu rows for the toolbar's dropdown and for the "more" menu's row of the same dropdown.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconTextAlignCenter20Regular,
  IconTextBold20Regular,
  IconTextColumnOne20Regular,
  IconTextColumnTwo20Regular,
  IconDocumentMargins20Regular,
} from '@iconify-prerendered/vue-fluent'
import type { ContextMenuLeafItem, ContextMenuSubmenuItem } from '@/components/ContextMenu.vue'
import { useSettingsStore, type PagesMargins, type PagesTextLayout } from '@/stores/settingsStore'

export function usePagesTextLayoutChoices() {
  const settingsStore = useSettingsStore()
  const { t } = useI18n()
  const layout = computed(() => settingsStore.pagesTextLayout)
  function set(change: Partial<PagesTextLayout>) {
    settingsStore.pagesTextLayout = { ...settingsStore.pagesTextLayout, ...change }
  }
  const menuTitle = computed(() => t('bookView.pagesTextLayout.title'))
  /** The toolbar button's icon: two columns or one. */
  const buttonIcon = computed(() => (layout.value.twoColumns ? IconTextColumnTwo20Regular : IconTextColumnOne20Regular))
  const items = computed<ContextMenuLeafItem[]>(() => [
    { type: 'checkbox', icon: IconTextColumnTwo20Regular, label: t('bookView.pagesTextLayout.twoColumns'), checked: layout.value.twoColumns, onChange: () => set({ twoColumns: !layout.value.twoColumns }) },
    { type: 'checkbox', icon: IconTextColumnOne20Regular, label: t('bookView.pagesTextLayout.headingsSpan'), title: t('bookView.pagesTextLayout.headingsSpanTitle'), disabled: !layout.value.twoColumns, checked: layout.value.headingsSpan, onChange: () => set({ headingsSpan: !layout.value.headingsSpan }) },
    { type: 'separator' },
    { type: 'checkbox', icon: IconTextAlignCenter20Regular, label: t('bookView.pagesTextLayout.centerLastLine'), checked: layout.value.centerLastLine, onChange: () => set({ centerLastLine: !layout.value.centerLastLine }) },
    { type: 'checkbox', icon: IconTextBold20Regular, label: t('bookView.pagesTextLayout.openingWord'), title: t('bookView.pagesTextLayout.openingWordTitle'), checked: layout.value.openingWord, onChange: () => set({ openingWord: !layout.value.openingWord }) },
    { type: 'separator' },
    { type: 'heading', label: t('bookView.pagesTextLayout.margins') },
    ...(['narrow', 'normal', 'wide'] as PagesMargins[]).map((margins): ContextMenuLeafItem => ({
      type: 'checkbox', icon: IconDocumentMargins20Regular, label: t(`bookView.pagesTextLayout.margins_${margins}`), checked: layout.value.margins === margins, onChange: () => set({ margins }),
    })),
  ])
  /** The "more" menu's row: the same rows, opened in place. */
  const moreMenuRow = computed<ContextMenuSubmenuItem>(() => ({ type: 'submenu', icon: buttonIcon.value, label: menuTitle.value, items: items.value }))
  return { menuTitle, buttonIcon, items, moreMenuRow }
}
