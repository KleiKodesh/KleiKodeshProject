// The Pages view's toolbar choices, shared by every reader that has a Pages view (FastDocView, the book view): the zoom
// fit, and one view dropdown - the reader's own flowing view (continuous column / lines), pages, two pages side by side
// (starting with a pair / a single page), as many pages per row as fit, one row sideways. Each comes as the toolbar
// dropdown's options and as a row of the toolbar's "more" menu.
import { computed, h, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconAutoFitWidth20Regular, IconPageFit20Regular, IconSave20Regular, IconScaleFit20Regular, IconTextColumnOne20Regular } from '@iconify-prerendered/vue-fluent'
import type { PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import type { IconDropdownOption } from '@/features/pdf-reader/PdfIconDropdown.vue'
import type { ContextMenuItem, ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { choiceItems } from '@/composables/useToolbarMoreMenu'
import IconPdfScrollVertical from '@/features/pdf-reader/icons/IconPdfScrollVertical.vue'
import IconPdfScrollWrapped from '@/features/pdf-reader/icons/IconPdfScrollWrapped.vue'
import IconPdfSpreadOdd from '@/features/pdf-reader/icons/IconPdfSpreadOdd.vue'
import IconPdfSpreadEven from '@/features/pdf-reader/icons/IconPdfSpreadEven.vue'
import IconPagedViewPages from './IconPagedViewPages.vue'

/** The reader's own (not paged) view, pages, a two-page spread, pages per row, or one row sideways. */
export type PagedViewChoice = 'flow' | 'paged' | 'pair-first' | 'single-first' | 'wrapped' | 'horizontal-rtl' | 'horizontal-ltr'

export interface PagedViewChoicesState {
  pagesView: () => boolean
  fit: () => PagedFit | null | undefined
  scroll: () => PagedScrollMode | undefined
  spread: () => PagedSpreadMode | undefined
  togglePagesView: () => void
  setFit: (fit: PagedFit) => void
  setScroll: (mode: PagedScrollMode) => void
  setSpread: (mode: PagedSpreadMode) => void
  /** Icons to show in place of the usual ones (the notebook ribbon's set). */
  icons?: Partial<Record<PagedViewChoice | PagedFit, Component>>
  /** The reader's own flowing view as the first choice: its name and icon. */
  flowChoice: () => { label: string; icon: Component }
  /** "Set as default" as the menu's last row; greyed out while the view shown is the default already. */
  makeDefault?: { hint: () => string; isDefault: () => boolean; set: () => void }
}

const SidewaysRtlIcon = () => h(IconPdfScrollVertical, { style: { transform: 'rotate(90deg)' } })
const SidewaysLtrIcon = () => h(IconPdfScrollVertical, { style: { transform: 'rotate(-90deg)' } })

export function usePagedViewChoices(state: PagedViewChoicesState) {
  const { t } = useI18n()

  const fitOptions = computed<IconDropdownOption<PagedFit>[]>(() => [
    { value: 'width', label: t('pdfReader.fitWidth'), icon: state.icons?.width ?? IconAutoFitWidth20Regular },
    { value: 'auto', label: t('pdfReader.fitAuto'), icon: state.icons?.auto ?? IconScaleFit20Regular },
    { value: 'page', label: t('pdfReader.fitPage'), icon: state.icons?.page ?? IconPageFit20Regular },
    { value: 'text', label: t('components.pagedView.fitText'), icon: state.icons?.text ?? IconTextColumnOne20Regular },
  ])

  const viewOptions = computed<IconDropdownOption<PagedViewChoice>[]>(() => {
    const flow = state.flowChoice()
    return [
      { value: 'flow', label: flow.label, icon: flow.icon },
      { value: 'paged', label: t('components.pagedView.pagesView').split('\n')[0]!, icon: state.icons?.paged ?? IconPagedViewPages },
      { value: 'pair-first', label: t('components.pagedView.spreadPairFirst'), icon: state.icons?.['pair-first'] ?? IconPdfSpreadOdd },
      { value: 'single-first', label: t('components.pagedView.spreadSingleFirst'), icon: state.icons?.['single-first'] ?? IconPdfSpreadEven },
      { value: 'wrapped', label: t('pdfReader.scrollWrapped'), icon: state.icons?.wrapped ?? IconPdfScrollWrapped },
      { value: 'horizontal-rtl', label: t('components.pagedView.scrollHorizontalRtl'), icon: state.icons?.['horizontal-rtl'] ?? SidewaysRtlIcon },
      { value: 'horizontal-ltr', label: t('components.pagedView.scrollHorizontalLtr'), icon: state.icons?.['horizontal-ltr'] ?? SidewaysLtrIcon },
    ]
  })
  const viewValue = computed<PagedViewChoice>(() => {
    if (!state.pagesView()) return 'flow'
    const scroll = state.scroll()
    if (scroll === 'wrapped' || scroll === 'horizontal-rtl' || scroll === 'horizontal-ltr') return scroll
    const spread = state.spread() ?? 'none'
    return spread === 'none' ? 'paged' : spread
  })
  const viewOption = computed(() => viewOptions.value.find(o => o.value === viewValue.value) ?? viewOptions.value[0]!)
  function pickView(choice: PagedViewChoice) {
    if (choice === 'flow') {
      if (state.pagesView()) state.togglePagesView()
      return
    }
    if (choice === 'wrapped' || choice === 'horizontal-rtl' || choice === 'horizontal-ltr') state.setScroll(choice)
    else {
      const scroll = state.scroll()
      if (scroll && scroll !== 'vertical') state.setScroll('vertical')
      state.setSpread(choice === 'paged' ? 'none' : choice)
    }
    if (!state.pagesView()) state.togglePagesView()
  }
  /** The view choices as menu rows (the view button's menu, and the "more" menu's submenu). */
  function viewMenuItems(hide: () => void): ContextMenuLeafItem[] {
    const views = viewOptions.value.map((o): ContextMenuLeafItem => ({ type: 'checkbox', icon: o.icon, label: o.label, checked: o.value === viewValue.value, onChange: () => { pickView(o.value); hide() } }))
    const { makeDefault } = state
    if (!makeDefault) return views
    return [...views, { type: 'separator' }, {
      label: t('bookView.copy.setDefault'), title: makeDefault.hint(), icon: IconSave20Regular,
      disabled: makeDefault.isDefault(), action: () => { makeDefault.set(); hide() },
    }]
  }
  function viewMoreMenuRow(hide: () => void): ContextMenuItem {
    return { type: 'submenu', icon: viewOption.value.icon, label: t('components.pagedView.viewMenu'), items: viewMenuItems(hide) }
  }
  function fitMoreMenuRow(hide: () => void): ContextMenuItem {
    const fit = state.fit() ?? null
    return { type: 'submenu', icon: (fitOptions.value.find(o => o.value === fit) ?? fitOptions.value[0])?.icon, label: t('pdfReader.menuFit'), items: choiceItems(fitOptions.value, fit, state.setFit, hide) }
  }

  return { fitOptions, viewOptions, viewValue, viewOption, pickView, viewMenuItems, viewMoreMenuRow, fitMoreMenuRow }
}
