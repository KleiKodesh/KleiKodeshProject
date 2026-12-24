// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, shallowRef } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import type { FastDocViewHeaderFooterState } from '@/webview-host/notebooksApi'
import { provideRibbonContext, type FastDocViewRibbonContext } from './fastDocViewRibbon'
import HeaderFooterToolsGroup from './groups/HeaderFooterToolsGroup.vue'

const settle = async () => { for (let i = 0; i < 10; i++) { await Promise.resolve(); await nextTick() } }

/** The Header & Footer tab while a header is typed in; `asked`: what its buttons did. */
async function open(first: Partial<FastDocViewHeaderFooterState>) {
  document.body.innerHTML = '<div id="app"></div>'
  const state = shallowRef({ section: 1, sectionCount: 2, hasDifferentFirstPage: false, hasDifferentOddAndEven: false, shown: [1, 0, 0, 0, 0, 0], isLinked: [true, true, true, true, true, true], ...first })
  const asked: unknown[][] = [], version = ref(0), edited = shallowRef<{ kind: 'header' | 'footer' } | null>({ kind: 'header' })
  const told = (name: string) => (...values: unknown[]) => { asked.push([name, ...values]) }
  const context = { headers: { place: () => [7, 7], current: async () => state.value, switch: told('switch'), typed: {
    edited, version, insertField: told('field'), isLinked: (one: FastDocViewHeaderFooterState) => one.isLinked[0], toggleLink: told('link'), goToOther: told('other'), close: told('close'),
  } } } as unknown as FastDocViewRibbonContext
  const app = createApp(defineComponent({ setup() { provideRibbonContext(context); return () => h(HeaderFooterToolsGroup) } }))
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, missing: (_locale, key) => key, messages: { en: {} } }))
  app.mount('#app')
  await settle()
  const button = (name: string) => document.querySelector<HTMLInputElement>(`[data-test="ribbon-header-${name}"]`)!
  return { asked, version, state, button }
}

describe('the Header & Footer tab', () => {
  it('puts fields in the header, goes to the footer and closes', async () => {
    const { asked, button } = await open({})
    for (const name of ['pageNumber', 'pageCount', 'date', 'time', 'other', 'close']) button(name).click()
    expect(asked).toEqual([['field', 'PAGE'], ['field', 'NUMPAGES'], ['field', 'DATE'], ['field', 'TIME'], ['other'], ['close']])
  })
  it('shows the section as it is after each change', async () => {
    const { asked, version, state, button } = await open({})
    expect(button('link').classList.contains('active')).toBe(true)
    button('first').click()
    expect(asked).toEqual([['switch', 'firstPage', true, false, [7, 7]]])
    state.value = { ...state.value, hasDifferentFirstPage: true, isLinked: [false, true, true, true, true, true] }
    version.value++
    await settle()
    expect(button('first').checked).toBe(true)
    expect(button('link').classList.contains('active')).toBe(false)
  })
  it('links nothing in the first section', async () => {
    const { button } = await open({ section: 0 })
    expect(button('link').disabled).toBe(true)
  })
})
