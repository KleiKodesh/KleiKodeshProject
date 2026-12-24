// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import type { FastDocViewHeaderFooterState } from '@/webview-host/notebooksApi'
import { provideRibbonContext, type FastDocViewRibbonContext } from './fastDocViewRibbon'
import HeaderFooterGroup from './groups/HeaderFooterGroup.vue'

const settle = async () => { for (let i = 0; i < 10; i++) { await Promise.resolve(); await nextTick() } }
const words = (name: string) => `fastDocView.headerFooterGroup.${name}`

/** Insert > Header & Footer over an editable text, in a section with these headers; `asked`: each change, and where. */
async function open(state: Partial<FastDocViewHeaderFooterState>) {
  document.body.innerHTML = '<div id="text" tabindex="0"></div><div id="app"></div>'
  const text = document.getElementById('text')!
  const current = { section: 0, sectionCount: 1, hasDifferentFirstPage: false, hasDifferentOddAndEven: false, shown: [0, 0, 0, 0, 0, 0], isLinked: [], ...state } as FastDocViewHeaderFooterState
  const asked: unknown[][] = []
  const context = {
    editing: { keepCaret: () => () => { text.focus() } },
    headers: { place: () => [7, 9], current: async () => current, switch: (...change: unknown[]) => { asked.push(change) } },
  } as unknown as FastDocViewRibbonContext
  const app = createApp(defineComponent({ setup() { provideRibbonContext(context); return () => h(HeaderFooterGroup) } }))
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, missing: (_locale, key) => key, messages: { en: {} } }))
  app.mount('#app')
  text.focus()
  const press = async (label: string) => {
    const item = [...document.querySelectorAll<HTMLElement>('body *')].filter(element => element.textContent?.trim() === label).at(-1)
    if (!item) throw new Error(`nothing says ${label}`)
    item.click()
    await settle()
  }
  const choose = async (part: 'header' | 'footer', name: string) => {
    document.querySelector<HTMLElement>(`[data-test="ribbon-${part}"]`)!.click()
    await settle()
    await press(words(name))
  }
  return { asked, text, choose, press }
}

describe('Insert > Header & Footer', () => {
  it('puts a header on at once, in the section of the selection', async () => {
    const at = await open({})
    await at.choose('header', 'header')
    expect(at.asked).toEqual([['header', true, false, [7, 9]]])
  })

  it('asks before it takes a footer out, and gives the text its caret back either way', async () => {
    const at = await open({ shown: [0, 0, 0, 4, 0, 0] })
    await at.choose('footer', 'footer')
    expect(at.asked).toEqual([])
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' }))
    await settle()
    expect(at.asked).toEqual([])
    expect(document.activeElement).toBe(at.text)
    await at.choose('footer', 'footer')
    await at.press(words('remove'))
    expect(at.asked).toEqual([['footer', false, false, [7, 9]]])
    expect(document.activeElement).toBe(at.text)
  })

  it('offers all sections where there are several', async () => {
    const at = await open({ sectionCount: 2 })
    await at.choose('header', 'headerSection')
    await at.choose('header', 'headerAll')
    await at.choose('header', 'headerRemoveAll')
    await at.press(words('remove'))
    expect(at.asked).toEqual([['header', true, false, [7, 9]], ['header', true, true, [7, 9]], ['header', false, true, [7, 9]]])
  })

  it('turns a different first page and odd and even pages on and off, without asking', async () => {
    const at = await open({ hasDifferentOddAndEven: true })
    await at.choose('header', 'firstPage')
    await at.choose('footer', 'oddEven')
    expect(at.asked).toEqual([['firstPage', true, false, [7, 9]], ['oddEven', false, false, [7, 9]]])
  })
})
