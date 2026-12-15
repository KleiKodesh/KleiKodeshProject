// The paper choice of the readers' toolbars (the Pages views of the book view and FastDocView, the PDF reader): the theme's
// colours, white, or a custom colour. The dropdown's options and its custom-colour swatch row (PaperDropdown.vue), and the
// same choice as a row of a toolbar's "more" menu - whose custom row opens the window's colour picker (a submenu cannot
// hold the swatch), so it works with the dropdown itself collapsed away.
import { computed, h, onScopeDispose, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventListener } from '@vueuse/core'
import { IconColor20Regular } from '@iconify-prerendered/vue-fluent'
import type { IconDropdownOption } from '@/features/pdf-reader/PdfIconDropdown.vue'
import IconPagedViewPaper from './IconPagedViewPaper.vue'
import PaperColorPickerRow from '@/components/PaperColorPickerRow.vue'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { choiceItems } from '@/composables/useToolbarMoreMenu'
import { isPaperColor } from '@/utils/paperColor'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

const PaperThemeIcon = () => h(IconPagedViewPaper)
const PaperWhiteIcon = () => h(IconPagedViewPaper, { white: true })
/** The colour the custom row offers when no custom paper is in use: a warm page colour. */
const DEFAULT_CUSTOM_PAPER = '#f4ecd8'

/** `value`: 'theme', 'white' or a custom colour ("#rrggbb"). */
export function usePaperChoices(value: () => string, select: (paper: string) => void, buttonIcon?: Component) {
  const { t } = useI18n()
  const hostWindow = useHostWindow()

  const options = computed<IconDropdownOption<string>[]>(() => [
    { value: 'theme', label: t('components.pagedView.paperTheme'), icon: PaperThemeIcon },
    { value: 'white', label: t('components.pagedView.paperWhite'), icon: PaperWhiteIcon },
  ])
  const customColor = computed(() => (isPaperColor(value()) ? value() : DEFAULT_CUSTOM_PAPER))
  /** The dropdown's foot: a colour swatch row, live. */
  const extraItems = computed<ContextMenuItem[]>(() => [{
    type: 'component',
    component: PaperColorPickerRow,
    props: { color: customColor.value, label: t('components.pagedView.paperCustom'), active: isPaperColor(value()), onPick: select },
  }])

  /** The window's colour picker, from an input that exists only while it is open (one cancelled is removed by the next). */
  let openInput: HTMLInputElement | null = null
  // the picker opens below its input: the input sits at the top corner of the menu (panel) that was clicked,
  // so the picker takes the closed menu's place; outside a menu, at the click itself
  let lastPointer = { x: 0, y: 0 }
  useEventListener(hostWindow, 'pointerdown', (e: PointerEvent) => {
    const menu = (e.target as Element | null)?.closest?.('.context-menu')
    const rect = menu?.getBoundingClientRect()
    lastPointer = rect ? { x: rect.left, y: rect.top } : { x: e.clientX, y: e.clientY }
  }, { capture: true, passive: true })
  function pickCustomColor() {
    openInput?.remove()
    const doc = hostWindow.document
    const input = doc.createElement('input')
    openInput = input
    input.type = 'color'
    input.value = customColor.value
    input.setAttribute('aria-hidden', 'true')
    input.style.cssText = `position:fixed;left:${lastPointer.x}px;top:${lastPointer.y}px;width:1px;height:1px;opacity:0;pointer-events:none;`
    input.addEventListener('input', () => select(input.value))
    input.addEventListener('change', () => { input.remove(); if (openInput === input) openInput = null }, { once: true })
    doc.body.appendChild(input)
    input.click()
  }

  /** The paper choice as a "more" menu row (a submenu); `hide` closes that menu. */
  function moreMenuRow(hide: () => void): ContextMenuItem {
    return {
      type: 'submenu', icon: buttonIcon ?? IconColor20Regular, label: t('components.pagedView.paper'),
      items: [
        ...choiceItems(options.value, value(), select, hide),
        { type: 'separator' },
        { type: 'checkbox', icon: IconColor20Regular, label: t('components.pagedView.paperCustom'), checked: isPaperColor(value()), onChange: () => { hide(); pickCustomColor() } },
      ],
    }
  }

  onScopeDispose(() => openInput?.remove())

  return { options, extraItems, moreMenuRow }
}
