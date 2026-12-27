// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import type { FastDocViewColumns, FastDocViewPageSetup } from '@/webview-host/notebooksApi'
import { DEFAULT_PAGE_SETUP } from '@/webview-host/notebooksApi'
import { provideRibbonContext, type FastDocViewRibbonContext } from './fastDocViewRibbon'
import PageSetupGroup from './groups/PageSetupGroup.vue'

const settle = async () => { for (let i = 0; i < 10; i++) { await Promise.resolve(); await nextTick() } }
const columnsOf = (change: Partial<FastDocViewColumns>): FastDocViewColumns => ({ count: 1, space: 720, hasSeparator: false, widths: [], spaces: [], ...change })

/** Layout > Page Setup over an editable text, on a section with these columns; `applied`: what was asked for, and where. */
async function open(current: FastDocViewColumns, setup: Partial<FastDocViewPageSetup> = {}) {
  document.body.innerHTML = '<div id="text" tabindex="0"></div><div id="app"></div>'
  const text = document.getElementById('text')!
  const page = { ...DEFAULT_PAGE_SETUP, ...setup }, applied: { columns?: FastDocViewColumns; setup?: FastDocViewPageSetup; place: unknown }[] = []
  let selected: [number, number] | null = [7, 9]
  const context = {
    editing: { keepCaret: () => { const kept = selected; return () => { selected = kept; text.focus() } } },
    layout: {
      place: () => selected, current: async () => page, apply: (change: (now: FastDocViewPageSetup) => FastDocViewPageSetup, place: unknown) => applied.push({ setup: change(page), place }),
      columns: { current: async () => current, apply: (change: (now: FastDocViewColumns, setup: FastDocViewPageSetup) => FastDocViewColumns, place: unknown) => applied.push({ columns: change(current, page), place }) },
    },
  } as unknown as FastDocViewRibbonContext
  const app = createApp(defineComponent({ setup() { provideRibbonContext(context); return () => h(PageSetupGroup) } }))
  const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, missing: (_locale, key) => key, messages: { en: {} } })
  app.use(i18n)
  app.mount('#app')
  text.focus()
  const find = <T extends HTMLElement>(test: string) => document.querySelector<T>(`[data-test="${test}"]`)!
  const choose = async (button: string, label: string) => {
    find(button).click()
    await settle()
    const item = [...document.querySelectorAll<HTMLElement>('body *')].filter(element => element.textContent?.trim() === label).at(-1)!
    item.click()
    await settle()
  }
  const type = async (field: HTMLInputElement, value: string) => { field.value = value; field.dispatchEvent(new Event('input')); await settle() }
  return { applied, text, find, choose, type, loseCaret: () => { selected = null }, more: async () => { await choose('ribbon-columns', 'fastDocView.columnsGroup.more') } }
}

describe('Layout > Columns > More Columns', () => {
  it('takes the focus, its count selected, and gives it back however it closes', async () => {
    const at = await open(columnsOf({}))
    await at.more()
    const count = at.find<HTMLInputElement>('columns-count')
    expect(document.activeElement).toBe(count)
    at.loseCaret()                                        // the browser's one selection went with the focus
    await at.type(count, '2')
    count.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle()
    expect(at.applied).toEqual([{ columns: columnsOf({ count: 2 }), place: [7, 9] }])
    expect(document.activeElement).toBe(at.text)
    await at.more()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' }))
    await settle()
    expect(document.querySelector('[data-test="columns-count"]')).toBeNull()
    expect(document.activeElement).toBe(at.text)
    expect(at.applied).toHaveLength(1)
  })

  it('leaves the count field empty while another number is typed', async () => {
    const at = await open(columnsOf({ count: 2 }))
    await at.more()
    const count = at.find<HTMLInputElement>('columns-count')
    await at.type(count, '')
    expect(count.value).toBe('')
    await at.type(count, '3')
    expect(count.value).toBe('3')
    await at.type(count, '')
    count.dispatchEvent(new Event('blur'))
    await settle()
    expect(count.value).toBe('3')
    at.find('columns-ok').click()
    await settle()
    expect(at.applied[0]!.columns!.count).toBe(3)
  })

  it.each([
    ['equal', columnsOf({ count: 2, space: 708 })],
    ['of their own widths', columnsOf({ count: 3, space: 425, widths: [2833, 1701, 3969], spaces: [425, 709, 0] })],
    ['wider than the text', columnsOf({ count: 2, space: 425, widths: [9999, 5001], spaces: [425, 0] })],
  ])('changes nothing in columns %s when nothing was typed', async (_name, columns) => {
    const at = await open(columns)
    await at.more()
    at.find('columns-ok').click()
    await settle()
    expect(at.applied[0]!.columns).toEqual(columns)
  })

  it('keeps the twips of the fields not typed in', async () => {
    const at = await open(columnsOf({ count: 2, space: 425, widths: [2833, 6102], spaces: [425, 0] }))
    await at.more()
    await at.type(at.find<HTMLInputElement>('columns-width-0'), '2')
    at.find('columns-ok').click()
    await settle()
    expect(at.applied[0]!.columns).toEqual(columnsOf({ count: 2, space: 425, widths: [2880, 9360 - 2880 - 425], spaces: [425, 0] }))
  })

  it('makes up for a typed width or space by the neighbour, as LibreOffice (column.cxx Timeout, GapModify)', async () => {
    const three = columnsOf({ count: 3, space: 720, widths: [2640, 2640, 2640], spaces: [720, 720, 0] })
    const cases: [string, string[], number[], number[]][] = [
      ['columns-width-0', ['2'], [2880, 2400, 2640], [720, 720, 0]],
      ['columns-width-0', ['', '3', '2'], [2880, 2400, 2640], [720, 720, 0]],         // half typed numbers leave nothing behind
      ['columns-width-2', ['2'], [2400, 2640, 2880], [720, 720, 0]],
      ['columns-width-0', ['1.5'], [2160, 3120, 2640], [720, 720, 0]],
      ['columns-space-1', ['1'], [2640, 2640, 1920], [720, 1440, 0]],
      ['columns-width-0', ['9'], [2640 + 2640 - 23, 23, 2640], [720, 720, 0]],        // no column under the least width
      ['columns-space-0', ['9'], [23, 23, 2640], [720 + 2 * (2640 - 23), 720, 0]],
    ]
    for (const [field, numbers, widths, spaces] of cases) {
      const at = await open(three)
      await at.more()
      const input = at.find<HTMLInputElement>(field)
      input.focus()
      for (const number of numbers) await at.type(input, number)
      at.find('columns-ok').click()
      await settle()
      expect([field, ...numbers, at.applied[0]!.columns]).toEqual([field, ...numbers, { ...three, space: spaces[0], widths, spaces }])
    }
  })

  it('takes the first gap for equal columns, and leaves them even, as LibreOffice (column.cxx AutoWidthHdl)', async () => {
    const at = await open(columnsOf({ count: 2, space: 720, widths: [6000, 3000], spaces: [360, 0] }))
    const tick = async () => { at.find<HTMLInputElement>('columns-equal').click(); await settle() }
    await at.more()
    await tick()
    expect(at.find<HTMLInputElement>('columns-spacing').value).toBe('0.25')
    at.find('columns-ok').click()
    await settle()
    expect(at.applied.pop()!.columns).toEqual(columnsOf({ count: 2, space: 360 }))
    await at.more()
    await tick()
    await tick()
    at.find('columns-ok').click()
    await settle()
    expect(at.applied.pop()!.columns).toEqual(columnsOf({ count: 2, space: 360, widths: [4500, 4500], spaces: [360, 0] }))
  })

  it('one column: the spacing and the line are grey, the spacing stays for more columns, as LibreOffice (column.cxx UpdateCols)', async () => {
    const at = await open(columnsOf({ count: 1, space: 700 }))
    await at.more()
    expect([at.find<HTMLInputElement>('columns-spacing').disabled, at.find<HTMLInputElement>('columns-separator').disabled]).toEqual([true, true])
    await at.type(at.find<HTMLInputElement>('columns-count'), '2')
    expect(at.find<HTMLInputElement>('columns-spacing').disabled).toBe(false)
    at.find('columns-ok').click()
    await settle()
    expect(at.applied.pop()!.columns).toEqual(columnsOf({ count: 2, space: 700 }))
  })

  it('what is typed always fits: the most columns by the spacing, the most spacing by the columns, as LibreOffice (column.cxx ResetColWidth, GapModify)', async () => {
    const cases: [Partial<FastDocViewColumns>, string, string, string, Partial<FastDocViewColumns>][] = [
      [{ count: 2 }, 'columns-spacing', '99', '6.47', { count: 2, space: 9360 - 2 * 23 }],
      [{ count: 3 }, 'columns-spacing', '99', '3.23', { count: 3, space: Math.floor((9360 - 3 * 23) / 2) }],
      [{ count: 2 }, 'columns-count', '99', '12', { count: Math.floor(9360 / (720 + 23)) }],
      [{ count: 2, space: 0 }, 'columns-count', '99', '45', { count: 45, space: 0 }],
    ]
    for (const [file, field, typed, shown, asked] of cases) {
      const at = await open(columnsOf(file))
      await at.more()
      const input = at.find<HTMLInputElement>(field)
      await at.type(input, typed)
      input.dispatchEvent(new Event('blur'))
      await settle()
      expect(input.value).toBe(shown)
      expect(at.find<HTMLButtonElement>('columns-ok').disabled).toBe(false)
      at.find('columns-ok').click()
      await settle()
      expect(at.applied.pop()!.columns).toEqual(columnsOf(asked))
    }
  })

  it('gives the spacing back when it is deleted a letter at a time, or typed again as it was', async () => {
    for (const typed of [['0.4', '', '0', ''], ['0.5', '0.49']]) {
      const at = await open(columnsOf({ count: 2, space: 700 }))
      await at.more()
      for (const text of typed) await at.type(at.find<HTMLInputElement>('columns-spacing'), text)
      at.find('columns-ok').click()
      await settle()
      expect(at.applied.pop()!.columns!.space).toBe(700)
    }
  })

  it('puts another number of columns as far apart as the first two shown, as LibreOffice (column.cxx ColModify)', async () => {
    const at = await open(columnsOf({ count: 2, space: 720, widths: [6000, 3000], spaces: [360, 0] }))
    await at.more()
    await at.type(at.find<HTMLInputElement>('columns-count'), '3')
    at.find('columns-ok').click()
    await settle()
    expect(at.applied.pop()!.columns).toEqual(columnsOf({ count: 3, space: 360, widths: [2880, 2880, 2880], spaces: [360, 360, 0] }))
  })

  it.each([[4, 2400], [60, 10]])('takes a line between %i columns the file has %i twips apart, though they do not fit', async (count, space) => {
    const at = await open(columnsOf({ count, space }), { left: 2880, right: 2880 })
    await at.more()
    at.find<HTMLInputElement>('columns-separator').click()
    await settle()
    at.find('columns-ok').click()
    await settle()
    expect(at.applied.pop()?.columns).toEqual(columnsOf({ count, space, hasSeparator: true }))
  })

  it('counts a gutter at the top out of the text width', async () => {
    const columns = columnsOf({ count: 2, space: 720, widths: [4320, 4319], spaces: [720, 0] })
    const at = await open(columns, { gutter: 3000, isGutterAtTop: true })
    await at.more()
    await at.type(at.find<HTMLInputElement>('columns-width-0'), '2')
    at.find('columns-ok').click()
    await settle()
    expect(at.applied[0]!.columns!.widths).toEqual([2880, 9360 - 2880 - 720])
  })
})

describe('Layout > Size', () => {
  it('turns the paper as the section says it is, where the file has other sides', async () => {
    const sizes: [Partial<FastDocViewPageSetup>, Partial<FastDocViewPageSetup>][] = [
      [{ pageWidth: 12240, pageHeight: 15840, isLandscape: true }, { pageWidth: 16839, pageHeight: 11907, isLandscape: true }],
      [{ pageWidth: 15840, pageHeight: 12240, isLandscape: false }, { pageWidth: 11907, pageHeight: 16839, isLandscape: false }]]
    for (const [file, a4] of sizes) {
      const at = await open(columnsOf({}), file)
      await at.choose('ribbon-size', 'fastDocView.pageSetupGroup.sizes.a4')
      expect(at.applied[0]!.setup).toEqual({ ...DEFAULT_PAGE_SETUP, ...a4 })
    }
  })

  it('turns an A4 page whose sides are not as the section says', async () => {
    const at = await open(columnsOf({}), { pageWidth: 11906, pageHeight: 16838, isLandscape: true })
    await at.choose('ribbon-size', 'fastDocView.pageSetupGroup.sizes.a4')
    expect(at.applied[0]!.setup).toEqual({ ...DEFAULT_PAGE_SETUP, pageWidth: 16839, pageHeight: 11907, isLandscape: true })
  })

  it('leaves an A4 page of 11906 twips as it is', async () => {
    const at = await open(columnsOf({}), { pageWidth: 11906, pageHeight: 16838 })
    await at.choose('ribbon-size', 'fastDocView.pageSetupGroup.sizes.a4')
    expect(at.applied).toEqual([{ setup: { ...DEFAULT_PAGE_SETUP, pageWidth: 11906, pageHeight: 16838 }, place: [7, 9] }])
  })

  it('a preset keeps the line between the columns, as LibreOffice (viewtab.cxx SID_ATTR_PAGE_COLUMN)', async () => {
    for (const hasSeparator of [true, false]) for (const [id, count] of [['one', 1], ['two', 2], ['three', 3]] as const) {
      const { applied, choose } = await open(columnsOf({ count: 2, hasSeparator, widths: [3000, 5000], spaces: [400] }))
      await choose('ribbon-columns', `fastDocView.columnsGroup.${id}`)
      expect(applied.map(one => one.columns)).toEqual([columnsOf({ count, hasSeparator })])
    }
  })
})
